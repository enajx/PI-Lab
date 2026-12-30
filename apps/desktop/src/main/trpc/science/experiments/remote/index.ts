import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { join, relative } from "node:path"
import { promisify } from "node:util"
import { resolveDataDir } from "@pi-lab/local-db"
import type BetterSqlite3 from "better-sqlite3"
import { DATABASE, findRuns } from "../records/discovery"
import { type Host, homePath, hostFor, trackerProject } from "./config"
import { alias, safeFolder } from "./hosts"

export { trackerDefaults } from "./config"

type Row = { id: string; server: string; status: string }
type Remote = {
  fetchedAt?: number
  resultsDir: string | null
  status: string | null
  warning: string | null
}
type Poll = Remote & { job: string | null; next: number; running: boolean; active: boolean }

const execute = promisify(execFile)
export const sshArgs = [
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=20",
  "-o",
  "ServerAliveInterval=15",
  "-o",
  "ServerAliveCountMax=2",
]
let transfers = 0
const polls = new Map<string, Poll>()
const files = [
  "*.csv",
  "*.tsv",
  "*.dat",
  "*.npy",
  "*.db",
  "*.sqlite",
  "*.sqlite3",
  "*.db-wal",
  "*.sqlite-wal",
  "*.sqlite3-wal",
  "run.heartbeat",
  "*.status",
  "run.json",
  "*.jsonl",
  "*.ndjson",
  "config.yaml",
  "config.yml",
  "params.yaml",
  "params.yml",
  "params.json",
  "config.json",
  "summary.json",
  "pi-lab-run.json",
  "pi-lab-changes.diff",
  "*.log",
  "*.out",
  "*.err",
]
const active = new Set(["RUNNING", "QUEUED", "PENDING", "REQUEUED"])
const terminal = new Set([
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "TIMEOUT",
  "NODE_FAIL",
  "OUT_OF_MEMORY",
  "PREEMPTED",
  "BOOT_FAIL",
  "DEADLINE",
  "REVOKED",
  "SPECIAL_EXIT",
])
const pending = new Set(["PENDING", "REQUEUED", "CONFIGURING"])

/** Paths appear in rsync's remote shell command, so accept only plain names. */
function safeName(name: string): boolean {
  return /^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/.test(name)
}

/** Keep local test transports confined to the explicitly configured home. */
async function source(host: Host, path: string): Promise<string> {
  if (host.ssh) return `${host.ssh}:${path}/`
  if (!host.home) throw Error("Tracker host needs ssh or home")
  const home = await realpath(homePath(host.home))
  const folder = await realpath(join(home, path))
  if (relative(home, folder) !== path) throw Error("Unsafe tracker path")
  return `${folder}/`
}

/** Share validation between background monitoring, manual fetch and GPU sampling. */
function location(
  project: NonNullable<Awaited<ReturnType<typeof trackerProject>>>,
  resultsFolder: string,
  row: Row,
) {
  const match = hostFor(row.server, project.hosts)
  if (!match) return null
  const { host, job } = match
  const repo = host.repo ?? project.repo
  if (
    !safeName(row.id) ||
    !safeFolder(repo) ||
    !resultsFolder.split("/").every(safeName) ||
    (host.ssh && !alias.test(host.ssh))
  )
    throw Error("Unsafe tracker host or experiment path")
  return { host, job, path: [repo, resultsFolder, row.id].join("/") }
}

/** Resolve only an explicitly trusted machine for the caller's project and index row. */
export async function remoteLocation(repoPath: string, resultsFolder: string, row: Row) {
  const project = await trackerProject(repoPath)
  if (!project) return null
  const match = location(project, resultsFolder, row)
  if (!match) return null
  return { ...match, src: await source(match.host, match.path) }
}

/** Poll Slurm from the login node. No compute allocation is needed to read shared results. */
async function slurmState(host: Host, job: string | null): Promise<string | null> {
  if (!host.ssh || !job || host.scheduler !== "slurm") return null
  const { stdout } = await execute(
    "ssh",
    [...sshArgs, host.ssh, `sacct -j ${job} -X -n -P -o State`],
    { timeout: 30000 },
  )
  return stdout.trim().split(/[\s|+]/)[0] || null
}

/** Use the same rsync sender for live monitoring, preview and manual downloads. */
async function transferSource(
  host: Host,
  job: string | null,
  path: string,
  status: string | null,
  live: boolean,
) {
  if (host.scratch && live && !job)
    throw Error("Add the Slurm job ID to the server column before fetching scratch results.")
  if (host.scratch && live && !status)
    throw Error("Waiting for Slurm to report the job state before reading scratch results.")
  if (host.scratch && job && host.repo && status === "RUNNING") {
    const scratch = host.scratch.replaceAll("{job}", job) + path.slice(host.repo.length)
    return {
      src: await source(host, scratch),
      senderArgs: [`--rsync-path=srun --jobid=${job} --overlap -N1 -n1 rsync`],
    }
  }
  return { src: await source(host, path), senderArgs: [] }
}

/** Recheck Slurm on confirmation in case a job finished after preview. */
export async function fetchLocation(root: string, resultsFolder: string, row: Row) {
  const remote = await remoteLocation(root, resultsFolder, row)
  if (!remote) return null
  const { host, job, path } = remote
  if (!host.scratch) return { src: remote.src, senderArgs: [] }
  const status = await slurmState(host, job)
  if (status && pending.has(status))
    throw Error("Slurm job pending. Preview its files once it starts.")
  return transferSource(host, job, path, status, active.has(row.status.toUpperCase()))
}

/** Exclude torn copies from the published view. The reader prefers snapshots to open databases. */
async function checkRecords(staging: string, id: string): Promise<void> {
  for (const run of await findRuns(staging, "auto", [id])) {
    for (const record of run.records.filter((name) => DATABASE.test(name))) {
      const path = join(run.dir, record)
      const Database = createRequire(import.meta.url)("better-sqlite3") as typeof BetterSqlite3
      const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 200 })
      try {
        db.pragma("trusted_schema=OFF")
        if (db.pragma("quick_check(1)", { simple: true }) !== "ok")
          throw Error("Incomplete database copy")
      } finally {
        db.close()
      }
    }
  }
}

/** A completed transfer is published as one directory. Keep the previous copy on errors.
 * Never use archive mode, which also copies symlinks and special files. */
async function refresh(
  cache: string,
  poll: Poll,
  host: Host,
  job: string | null,
  path: string,
  id: string,
): Promise<void> {
  poll.status = await slurmState(host, job)
  if (poll.status && pending.has(poll.status)) return
  const { src, senderArgs } = await transferSource(host, job, path, poll.status, poll.active)
  await mkdir(cache, { recursive: true, mode: 0o700 })
  if ((await realpath(cache)) !== cache) throw Error("Unsafe experiment cache")
  const staging = await mkdtemp(join(cache, "incoming-"))
  const previous = poll.resultsDir
  const dest = join(staging, id)
  await mkdir(dest)
  try {
    await execute(
      "rsync",
      [
        "-rtzc",
        "-e",
        ["ssh", ...sshArgs].join(" "),
        ...senderArgs,
        "--include=.pilab-exit",
        "--exclude=.*",
        "--include=*/",
        ...files.map((f) => `--include=${f}`),
        "--exclude=*",
        ...(previous ? [`--link-dest=${join(previous, id)}`] : []),
        src,
        `${dest}/`,
      ],
      { timeout: 120_000 },
    )
    await checkRecords(staging, id)
    await writeFile(join(staging, "next"), relative(cache, staging), { flag: "wx" })
    await rename(join(staging, "next"), join(cache, "current"))
    poll.resultsDir = staging
    poll.fetchedAt = Date.now()
  } finally {
    if (poll.resultsDir !== staging) await rm(staging, { recursive: true, force: true })
  }
  if (previous) await rm(previous, { recursive: true, force: true })
}

/** A cache belongs to one canonical project and one remote location, even after a restart. */
async function loadPoll(cache: string): Promise<Poll> {
  const current = await readFile(join(cache, "current"), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    },
  )
  let resultsDir: string | null = null
  if (current) {
    if (!/^incoming-[a-zA-Z0-9]+$/.test(current)) throw Error("Unsafe experiment cache name")
    resultsDir = join(cache, current)
    if (!(await lstat(resultsDir)).isDirectory() || (await realpath(resultsDir)) !== resultsDir)
      throw Error("Unsafe experiment cache")
  }
  const fetchedAt = current ? (await lstat(join(cache, "current"))).mtimeMs : undefined
  return {
    job: null,
    fetchedAt,
    resultsDir,
    status: null,
    warning: null,
    next: 0,
    running: false,
    active: false,
  }
}

/** Update on panel reads. Share one request per experiment across tabs, without blocking local runs. */
export async function remoteExperiments(
  repoPath: string,
  resultsFolder: string,
  rows: Row[],
): Promise<Map<string, Remote>> {
  const results = new Map<string, Remote>()
  const project = await trackerProject(repoPath)
  if (!project) return results
  for (const row of rows) {
    const match = await Promise.resolve()
      .then(() => location(project, resultsFolder, row))
      .catch((error: Error) => {
        results.set(row.id, { resultsDir: null, status: null, warning: error.message })
        return null
      })
    if (!match) continue
    const { host, job, path } = match
    const live = active.has(row.status.toUpperCase())
    if (live && host.scratch && !job) {
      results.set(row.id, {
        resultsDir: null,
        status: null,
        warning:
          "Add the Slurm job ID to the server column to follow scratch results, for example cluster (job 123).",
      })
      continue
    }
    const key = createHash("sha256")
      .update(JSON.stringify([project.root, host, path]))
      .digest("hex")
    const cache = join(resolveDataDir(), "experiment-cache", key)
    const poll = polls.get(cache) ?? (await loadPoll(cache))
    if (!polls.has(cache)) polls.set(cache, poll)
    const shared = polls.get(cache) ?? poll
    // Only settle a job after its final records passed validation. A new job on the
    // same experiment can start immediately, even when the index still says RUNNING.
    const newJob = job !== shared.job
    const done = shared.status && terminal.has(shared.status) && !shared.warning
    if (
      transfers < 4 &&
      !shared.running &&
      (!done || newJob) &&
      (live !== shared.active ||
        (live && newJob) ||
        ((live || shared.warning) && Date.now() >= shared.next))
    ) {
      transfers++
      shared.running = true
      shared.active = live
      if (newJob) {
        shared.job = job
        shared.status = null
        shared.warning = null
      }
      void refresh(cache, shared, host, job, path, row.id)
        .then(
          () => {
            shared.warning = null
          },
          (error: Error) => {
            shared.warning = `Could not sync records: ${error.message}`
          },
        )
        .finally(() => {
          shared.next = Date.now() + project.pollMs
          transfers--
          shared.running = false
        })
    }
    results.set(row.id, {
      resultsDir: shared.resultsDir,
      fetchedAt: shared.fetchedAt,
      status: live && shared.job === job ? shared.status : null,
      warning: shared.warning,
    })
  }
  return results
}
