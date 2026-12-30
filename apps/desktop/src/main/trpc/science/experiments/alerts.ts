import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import {
  type AlertRule,
  alertSettings,
  type ExperimentAlerts,
} from "../../../../shared/experimentAlerts"
import type { ExperimentItem, ExperimentRun } from "../../../../shared/experimentPanel"
import type { AppContext } from "../../context"
import { publicProcedure } from "../../trpc"
import { requireExperimentProject } from "./setup"

/** Slurm cancellation is distinct from work that failed. Keep the specific failure in the alert body. */
const jobFailures = new Set([
  "FAILED",
  "TIMEOUT",
  "OUT_OF_MEMORY",
  "NODE_FAIL",
  "BOOT_FAIL",
  "DEADLINE",
  "PREEMPTED",
  "REVOKED",
  "SPECIAL_EXIT",
])

const projectInput = z.object({ projectId: z.string().min(1) })
const defaults: ExperimentAlerts = { completed: false, failed: false, stalled: false, rules: [] }
const config = z.object({ settings: alertSettings, since: z.number() })
const history = z.record(
  z.string(),
  z.object({ mtime: z.number(), status: z.string(), seen: z.array(z.string()) }),
)

/** Alert preferences and the record of delivered notifications belong to this PI Lab server. */
function root(ctx: AppContext, projectId: string): string {
  return join(
    ctx.userDataDir,
    "experiment-alerts",
    createHash("sha256").update(projectId).digest("hex"),
  )
}

async function read(folder: string, name: string): Promise<unknown> {
  const raw = await readFile(join(folder, name), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  return raw === null ? null : JSON.parse(raw)
}

/** Readers either see the whole previous poll or the whole current one. */
async function write(folder: string, name: string, data: unknown): Promise<void> {
  await mkdir(folder, { recursive: true })
  const path = join(folder, randomUUID())
  await writeFile(path, JSON.stringify(data), { mode: 0o600, flag: "wx" })
  await rename(path, join(folder, name))
}

export const alertsProcedures = {
  alerts: publicProcedure.input(projectInput).query(async ({ ctx, input }) => {
    requireExperimentProject(ctx, input.projectId)
    const raw = await read(root(ctx, input.projectId), "settings.json")
    return raw === null ? defaults : config.parse(raw).settings
  }),
  saveAlerts: publicProcedure
    .input(projectInput.extend({ settings: alertSettings }))
    .mutation(async ({ ctx, input }) => {
      requireExperimentProject(ctx, input.projectId)
      await write(root(ctx, input.projectId), "settings.json", {
        settings: input.settings,
        since: Date.now(),
      })
      return input.settings
    }),
}

/** Alert only on the latest measurement. A missing value is never treated as zero. */
function threshold(run: ExperimentRun, rule: AlertRule): string | null {
  const metric = run.metrics.find((m) => m.name === rule.metric)
  if (!metric) return null
  if (metric.hasNaN) return rule.op === "nan" ? `${rule.metric} is NaN` : null
  const value = metric.values.at(-1)
  if (rule.op === "nan" || value === undefined || !Number.isFinite(value)) return null
  const hit = rule.op === "above" ? value > rule.value : value < rule.value
  return hit ? `${rule.metric} ${value} ${rule.op} ${rule.value}` : null
}

/** Only run records and scheduler observations are evidence of a change.
 * Markdown is agent-maintained and may lag behind or describe other runs. */
export async function notifyExperimentAlerts(
  ctx: AppContext,
  projectId: string,
  experiments: ExperimentItem[],
  details: (id: string) => Promise<ExperimentItem | undefined>,
): Promise<void> {
  const folder = root(ctx, projectId)
  const raw = await read(folder, "settings.json")
  if (raw === null) return
  const { settings, since } = config.parse(raw)
  if (!settings.completed && !settings.failed && !settings.stalled && !settings.rules.length) return
  const saved = history.parse((await read(folder, "seen.json")) ?? {})
  const notices: string[] = []
  let dirty = false
  for (const experiment of experiments) {
    // A Slurm job may finish or fail before its first run directory can be copied.
    // Prefer one scheduler event to a cascade of matching events from its runs.
    const job = experiment.observedSource === "Scheduler" ? experiment.observedStatus : undefined
    const jobKey = JSON.stringify([experiment.id, experiment.server])
    const outcome =
      job === "COMPLETED" ? "completed" : job && jobFailures.has(job) ? "failed" : null
    if (job) {
      const last = saved[jobKey]
      if (last?.status !== job) {
        const state = { mtime: 0, status: job, seen: last?.seen ?? [] }
        if (outcome && settings[outcome] && last && !state.seen.includes(outcome)) {
          state.seen.push(outcome)
          notices.push(`${experiment.id} / ${experiment.server} · ${job.toLowerCase()}`)
        }
        saved[jobKey] = state
        dirty = true
      }
    }
    const identity = (run: ExperimentRun) =>
      JSON.stringify([experiment.id, run.name, run.startedAt])
    const changed = experiment.runs.filter((run) => {
      const last = saved[identity(run)]
      return !last || last.mtime !== run.mtime || last.status !== run.status
    })
    if (!changed.length) continue
    const needsMetrics =
      settings.rules.length && changed.some((run) => run.mtime >= since || run.status === "RUNNING")
    const measurements = needsMetrics ? await details(experiment.id) : undefined
    for (const run of changed) {
      const name = identity(run)
      const last = saved[name]
      const state = { mtime: run.mtime, status: run.status, seen: last?.seen ?? [] }
      const emit = (key: string, message: string) => {
        if (state.seen.includes(key)) return
        state.seen.push(key)
        if (!last && run.mtime < since) return
        // Whichever arrives first (job state or copied run) covers the other.
        if (job && (key === "completed" || key === "failed")) {
          const jobState = saved[jobKey]
          if (jobState && !jobState.seen.includes(key)) {
            jobState.seen.push(key)
            if (outcome === key)
              notices.push(`${experiment.id} / ${experiment.server} · ${job.toLowerCase()}`)
          }
          if (outcome === key) return
        }
        notices.push(`${experiment.id} / ${run.name} · ${message}`)
      }
      if (settings.completed && run.status === "COMPLETED") emit("completed", "completed")
      if (settings.failed && run.status === "FAILED") emit("failed", "failed")
      if (settings.stalled && run.status === "STALLED") emit("stalled", "stalled")
      const record = measurements?.runs.find((r) => r.name === run.name)
      if (record)
        for (const rule of settings.rules) {
          const message = threshold(record, rule)
          if (message) emit(JSON.stringify(rule), message)
        }
      saved[name] = state
      dirty = true
    }
  }
  if (!dirty) return
  await write(folder, "seen.json", saved)
  if (!notices.length) return
  const project = requireExperimentProject(ctx, projectId)
  ctx.notificationService.notify({
    eventType: "experiment",
    title: `${project.name} · Experiments`,
    body: notices.slice(0, 3).join("\n") + (notices.length > 3 ? `\n+${notices.length - 3}` : ""),
    target: { type: "experiment", projectId },
  })
}
