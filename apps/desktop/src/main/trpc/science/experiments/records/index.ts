import { constants } from "node:fs"
import { lstat, open } from "node:fs/promises"
import { dirname, join, parse } from "node:path"
import type { ExperimentMetric, ExperimentRun } from "../../../../../shared/experimentPanel"
import { fileReader } from "../../analysis/npy"
import { addConfig, configDocument, progressValue } from "./config"
import { CONFIG_FILES, DATABASE, type FoundRun } from "./discovery"
import { measures, numpyMetrics, ROW_LIMIT, type Row, SERIES_LIMIT, textMetrics } from "./metrics"
import { sqliteMetrics } from "./sqlite"

export { type FoundRun, findRuns } from "./discovery"

export type RunSample = ExperimentRun & { warnings?: string[] }
const MAX_BYTES = 1024 * 1024
const SUMMARY_FILES = [
  "summary.json",
  "run.heartbeat",
  "run.json",
  "pi-lab-run.json",
  ".pilab-exit",
]

/** Accept ISO dates and Unix seconds or milliseconds. */
function timestamp(raw: unknown): number | null {
  if (raw == null || raw === "") return null
  const n = Number(raw)
  if (Number.isFinite(n)) return n < 1e11 ? n * 1000 : n
  const parsed = Date.parse(String(raw))
  return Number.isFinite(parsed) ? parsed : null
}

/** Preserve the header and latest complete text rows when a live file grows. */
async function bytes(path: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error("Expected a regular file")
    const read = fileReader(file)
    if (stat.size <= MAX_BYTES) return read(0, stat.size)
    if (path.endsWith(".npy") && stat.size <= 16 * MAX_BYTES) return read(0, stat.size)
    if (!/\.(csv|tsv|dat|ndjson|jsonl)$/i.test(path))
      throw new Error("Record exceeds the preview limit")
    const head = await read(0, 16384)
    const tail = await read(stat.size - MAX_BYTES, MAX_BYTES)
    if (/\.(ndjson|jsonl)$/i.test(path) && tail.indexOf(10) >= 0)
      return tail.subarray(tail.indexOf(10) + 1)
    if (head.indexOf(10) < 0 || tail.indexOf(10) < 0)
      throw new Error("Record line exceeds the preview limit")
    return Buffer.concat([
      head.subarray(0, head.indexOf(10) + 1),
      tail.subarray(tail.indexOf(10) + 1),
    ])
  } finally {
    await file.close()
  }
}

/** Read one record into the run's metadata or metric list. */
async function record(
  path: string,
  meta: Row,
  config: Record<string, string>,
  summaryOnly: boolean,
  warnings: string[],
): Promise<ExperimentMetric[]> {
  if (DATABASE.test(path)) {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const info = await lstat(path + suffix).catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT" && suffix) return null
        throw e
      })
      if (info && !info.isFile()) throw new Error("Expected a regular database file")
    }
    return sqliteMetrics(path, meta, config, summaryOnly, warnings)
  }
  const data = await bytes(path)
  const { name, base, ext } = parse(path)
  if (CONFIG_FILES.includes(base)) {
    const dataConfig = configDocument(data.toString())
    addConfig(config, dataConfig)
    for (const key of [
      "server",
      "host",
      "machine",
      "branch",
      "commit",
      "git_commit",
      "command",
      "code",
    ])
      meta[key] ??= dataConfig[key]
  } else if (ext === ".json") {
    const contents = JSON.parse(data.toString())
    Object.assign(meta, contents)
    addConfig(config, contents?.config ?? contents?.params)
  } else if (/^\.(jsonl|ndjson)$/i.test(ext)) {
    const rows: Row[] = []
    let skipped = 0
    for (const line of data.toString().split(/\r?\n/).slice(-ROW_LIMIT)) {
      if (!line.trim()) continue
      try {
        const obj = JSON.parse(line)
        if (obj && typeof obj === "object" && !Array.isArray(obj)) rows.push(obj)
        else skipped++
      } catch {
        skipped++
      }
    }
    if (skipped) warnings.push(`${base}: skipped ${skipped} incomplete or invalid JSON records.`)
    return measures(rows, name)
  } else if (base === "run.heartbeat") meta.beat = JSON.parse(data.toString())
  else if (base === ".pilab-exit") meta.exit = data.toString().trim()
  else if (ext.toLowerCase() === ".npy") return numpyMetrics(data, name)
  else return textMetrics(data.toString(), name)
  return []
}

/** Keep explicit exit states and stale heartbeats separate from missing status. */
function statusOf(meta: Row, observedAt: number): string {
  if (meta.status === "ABORTED" && meta.signal) return "ABORTED"
  if (meta.exit !== undefined && meta.exit !== "") return meta.exit === "0" ? "COMPLETED" : "FAILED"
  const raw = String(meta.status ?? "")
    .toUpperCase()
    .replaceAll('"', "")
  if (["COMPLETE", "SUCCEEDED", "SUCCESS", "FINISHED", "DONE"].includes(raw)) return "COMPLETED"
  if (["FAILURE", "ERROR", "CRASHED"].includes(raw)) return "FAILED"
  if (["CANCELLED", "CANCELED", "KILLED", "INTERRUPTED", "STOPPED"].includes(raw)) return "ABORTED"
  const status = ["STARTED", "IN_PROGRESS"].includes(raw) ? "RUNNING" : raw
  if (status && status !== "RUNNING") return status
  const exit = meta.exit_code ?? meta.exitCode
  if (!status && /^-?\d+$/.test(String(exit))) return Number(exit) === 0 ? "COMPLETED" : "FAILED"
  const beat = meta.heartbeat == null ? (meta.beat as Row | undefined) : undefined
  const last = timestamp(meta.heartbeat ?? beat?.t)
  if (last != null && !beat?.stopped) {
    const ttl = beat ? 3000 * Number(beat.interval) : 120000
    return observedAt - last > ttl ? "STALLED" : "RUNNING"
  }
  return status
}

/** Read the run from disk each refresh. A broken record leaves other metrics visible. */
export async function readRun(run: FoundRun): Promise<RunSample> {
  const warnings: string[] = []
  const meta: Row = Object.create(null)
  const config: Record<string, string> = Object.create(null)
  const metrics: ExperimentMetric[] = []
  const metadata = [...CONFIG_FILES, ...SUMMARY_FILES]
  const files = run.records.filter(
    (file) => !metadata.includes(file) && (!run.summaryOnly || DATABASE.test(file)),
  )
  const priority = (file: string) =>
    file === "pi-lab-metrics.csv" ? 0 : DATABASE.test(file) ? 1 : 2
  files.sort((a, b) => priority(a) - priority(b))
  if (files.length > 64) warnings.push("Showing the first 64 records")
  const selected = [...files.slice(0, 64), ...metadata.filter((file) => run.records.includes(file))]
  let truncated = false
  for (const file of selected) {
    if (metrics.length === SERIES_LIMIT && !metadata.includes(file) && !DATABASE.test(file)) {
      truncated = true
      continue
    }
    if (file.includes("/") && !(await lstat(dirname(join(run.dir, file)))).isDirectory()) {
      warnings.push(`${file}: expected a real directory.`)
      continue
    }
    const series = await record(
      join(run.dir, file),
      meta,
      config,
      !!run.summaryOnly,
      warnings,
    ).catch((e: Error) => {
      warnings.push(
        `${file}: ${CONFIG_FILES.includes(file) ? "Could not read configuration." : e.message}`,
      )
      return []
    })
    for (const metric of series) {
      if (metrics.length === SERIES_LIMIT) {
        truncated = true
        break
      }
      if (metrics.some((m) => m.name === metric.name)) metric.name = `${file}/${metric.name}`
      metrics.push(metric)
    }
  }
  if (truncated) warnings.push(`Showing the first ${SERIES_LIMIT} metric series`)
  const startedAt = timestamp(meta.startedAt ?? meta.started_at ?? meta.created_at)
  const finishedAt = timestamp(meta.finishedAt ?? meta.finished_at ?? meta.ended_at)
  const status = statusOf(meta, run.observedAt ?? Date.now())
  const end = finishedAt ?? (status === "RUNNING" ? Date.now() : null)
  const duration =
    startedAt !== null && end !== null
      ? Math.max(0, (end - startedAt) / 1000)
      : typeof meta.duration === "number"
        ? meta.duration
        : null
  const headline = metrics.find((m) => m.hasNaN || m.values.length)
  const result = headline
    ? `${headline.name} ${headline.hasNaN ? "NaN" : headline.values.at(-1)}`
    : ""
  const totalSteps = progressValue(
    meta.totalSteps,
    meta.total_steps,
    meta.max_steps,
    meta.num_iterations,
    meta.num_epochs,
    meta.epochs,
    config.total_steps,
    config.max_steps,
    config.num_iterations,
    config.num_epochs,
    config.epochs,
    config.iterations,
  )
  const measured = Math.max(...metrics.map((metric) => metric.steps.at(-1) ?? -1))
  const step = progressValue(
    meta.step,
    meta.last_step,
    meta.global_step,
    meta.epoch,
    meta.lastStep,
    measured,
  )
  return {
    name: run.run,
    mtime: run.mtime,
    config,
    step,
    totalSteps,
    metrics,
    startedAt,
    finishedAt,
    duration,
    status,
    phases: Array.isArray(meta.phases) ? meta.phases.map(String) : [],
    server: String(meta.server ?? meta.host ?? meta.machine ?? ""),
    branch: String(meta.branch ?? ""),
    commit: String(meta.commit ?? meta.git_commit ?? ""),
    command: String(meta.command ?? ""),
    code: String(meta.code ?? ""),
    result: String(meta.result ?? result),
    warnings,
  }
}

/** Check a list row without opening its databases or metric records. */
export async function readRunSummary(
  found: FoundRun,
): Promise<
  Pick<
    RunSample,
    "startedAt" | "status" | "warnings" | "server" | "duration" | "step" | "totalSteps"
  >
> {
  const records = found.records.filter((file) => SUMMARY_FILES.includes(file))
  const { startedAt, status, warnings, server, duration, step, totalSteps } = await readRun({
    ...found,
    records,
  })
  return { startedAt, status, warnings, server, duration, step, totalSteps }
}
