import { execFile } from "node:child_process"
import { constants } from "node:fs"
import { open, readdir } from "node:fs/promises"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import {
  getSettingsOrDefaults,
  type PiLabDatabase,
  type Project,
  worktrees,
} from "@pi-lab/local-db"
import { eq, sql } from "drizzle-orm"
import { z } from "zod"
import type { EventDetails } from "../../shared/triggers"
import { readExperimentFile } from "../trpc/science/experiments/indexFile"
import { type Launch, transcriptHistory } from "./experimentTranscripts"

const registration = z.object({
  id: z.string().min(1),
  machine: z.string().regex(/^[\w][\w.@-]*$/),
  job: z
    .string()
    .regex(/^(slurm|pid):[1-9]\d{0,9}$/)
    .refine((job) => Number(job.split(":")[1]) <= 2147483647),
  results: z.string().max(4096),
  cwd: z.string().optional(),
})
function optional(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null
  throw error
}

type Warning = (message: string, jobKey?: string) => void

/** Never block on a named pipe or consume an unbounded results file. */
async function smallFile(path: string, limit: number): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > limit) throw Error("Expected a small regular file.")
    const buffer = Buffer.alloc(limit + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > limit) throw Error("File too large.")
    return buffer.toString("utf8", 0, bytesRead)
  } finally {
    await file.close()
  }
}

async function registered(root: string, warn: Warning): Promise<Launch[]> {
  const dir = join(root, ".pi-lab", "runs")
  const files = await readdir(dir, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT")
        warn(`Cannot read experiment registrations in ${dir} (${error.code}).`)
      return []
    },
  )
  const jobs: Launch[] = []
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith(".json")) continue
    try {
      const data = registration.parse(JSON.parse(await smallFile(join(dir, file.name), 16384)))
      jobs.push({ ...data, cwd: root })
    } catch {
      warn(`Cannot read experiment registration ${file.name}. Check the job id and file contents.`)
    }
  }
  return jobs
}

function pidOutcome(exit: string | null) {
  if (exit === null) return "finished"
  if (!/^\d{1,3}$/.test(exit.trim()) || Number(exit) > 255) throw Error("Invalid exit code.")
  return Number(exit) === 0 ? "finished" : "failed"
}
/** Only issue fixed commands with validated numeric ids. No logged command is replayed. */
async function probe(root: string, launch: Launch, env: NodeJS.ProcessEnv): Promise<string | null> {
  const { machine, job, results } = launch
  const id = job.slice(job.indexOf(":") + 1)
  const slurm = job.startsWith("slurm:")
  const local = machine === "local"
  const run = promisify(execFile)
  const options = { cwd: root, timeout: 15000, maxBuffer: 65536, env }
  if (local && !slurm) {
    try {
      process.kill(Number(id), 0)
      return null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
    }
    const exit = results
      ? await smallFile(resolve(launch.cwd ?? root, results, ".pilab-exit"), 16).catch(optional)
      : null
    return pidOutcome(exit)
  }
  const statusFile =
    results.startsWith("/") && /^\/[\w./-]+$/.test(results) ? join(results, ".pilab-exit") : null
  const status = statusFile
    ? `if test -f ${statusFile}; then head -c 16 ${statusFile}; else echo 0; fi`
    : "echo 0"
  const args = ["-n", "-X", "-P", "-j", id, "--format=State"]
  const cmd = slurm
    ? `sacct ${args.join(" ")}`
    : `if kill -0 ${id} 2>/dev/null; then echo RUNNING; else ${status}; fi`
  const { stdout } = local
    ? await run("sacct", args, options)
    : await run("ssh", ["-oBatchMode=yes", "-oConnectTimeout=8", "--", machine, cmd], options)
  const state = stdout.trim().split(/[\s|+]/)[0]
  if (!slurm) return state === "RUNNING" ? null : pidOutcome(stdout)
  if (!state) throw Error("Slurm returned no job status.")
  if (state === "COMPLETED") return "finished"
  return /^(FAILED|CANCELLED|TIMEOUT|NODE_FAIL|PREEMPTED|OUT_OF_MEMORY|BOOT_FAIL|DEADLINE|REVOKED)$/.test(
    state,
  )
    ? "failed"
    : null
}

/** Reuse the status vocabulary of the experiment summary and identify each row by its run column. */
function tableEvents(content: string, path: string): Record<string, EventDetails> {
  const events: Record<string, EventDetails> = {}
  let column = -1,
    titleColumn = 0
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) {
      column = -1
      continue
    }
    const cells = line
      .trim()
      .slice(1)
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim())
    if (column === -1) {
      column = cells.findIndex((cell) => /^status$/i.test(cell))
      titleColumn = cells.findIndex((cell) => /^(run|id|experiment|name)$/i.test(cell))
      if (titleColumn < 0) titleColumn = column === 0 ? 1 : 0
      continue
    }
    const word = cells[column]?.split(/[\s:(]/)[0]?.toUpperCase()
    if (word !== "FAILED" && word !== "COMPLETED") continue
    const title = cells[titleColumn] ?? "Experiment"
    const status = word === "FAILED" ? "failed" : "finished"
    let n = 0
    while (events[`experiment:${title}:${n}:${status}`]) n++
    events[`experiment:${title}:${n}:${status}`] = {
      title,
      status,
      path,
      row: line,
    }
  }
  return events
}

/** Remember inferred jobs independently of transcript retention and stop polling terminal jobs. */
export async function experimentEvents(
  db: PiLabDatabase,
  project: Project,
  watch: string,
  pattern: string,
  env: NodeJS.ProcessEnv,
  onWarning?: Warning,
) {
  const warn = onWarning ?? console.warn
  const root = project.repoPath
  const path =
    project.metadata?.experimentRunsFile ?? getSettingsOrDefaults(db).editor.experimentRunsFile
  const events = tableEvents((await readExperimentFile(root, path)) ?? "", path)
  const roots = [
    root,
    ...db
      .select()
      .from(worktrees)
      .where(eq(worktrees.projectId, project.id))
      .all()
      .map((t) => t.path),
  ]
  const allowed = new Set(["local", ...watch.split(",").map((host) => host.trim())])
  const explicit = (await Promise.all(roots.map((dir) => registered(dir, warn)))).flat()
  const known = new Set(explicit.map((item) => `${item.machine}:${item.job}`))
  const inferred = (
    await transcriptHistory.launches(roots, env).catch(() => {
      warn("Could not read experiment transcripts. Will retry.")
      return []
    })
  ).filter((item) => !known.has(item.id))
  for (const launch of [...explicit, ...inferred]) {
    if (!allowed.has(launch.machine)) continue
    if (!registration.safeParse(launch).success) {
      warn("Invalid job id in experiment transcript.")
      continue
    }
    db.run(
      sql`INSERT OR IGNORE INTO routine_jobs (project_id,job_key,data) VALUES (${project.id},${launch.id},${JSON.stringify(launch)})`,
    )
  }
  const rows = db.all<{ job_key: string; data: string; outcome: string | null }>(
    sql`SELECT * FROM routine_jobs WHERE project_id=${project.id}`,
  )
  for (const row of rows) {
    let launch: Launch
    try {
      launch = registration.parse(JSON.parse(row.data))
    } catch {
      warn(`Invalid saved experiment ${row.job_key}.`)
      continue
    }
    if (!allowed.has(launch.machine) || known.has(launch.id)) continue
    const status =
      row.outcome ??
      (await probe(root, launch, env).catch((error: NodeJS.ErrnoException) => {
        warn(
          `Could not check ${launch.machine} ${launch.job} (${error.code ?? "invalid status"}). Will retry.`,
          `job:${launch.id}`,
        )
        return null
      }))
    if (!status) continue
    if (!row.outcome)
      db.run(
        sql`UPDATE routine_jobs SET outcome=${status} WHERE project_id=${project.id} AND job_key=${row.job_key}`,
      )
    events[`job:${launch.id}`] = {
      machine: launch.machine,
      job: launch.job,
      id: launch.id,
      results: launch.results,
      title: launch.results || launch.job,
      status,
    }
  }
  return Object.fromEntries(
    Object.entries(events).filter(([, item]) => !pattern || item.status === pattern),
  )
}
