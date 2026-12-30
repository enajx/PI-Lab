import { lstat, opendir } from "node:fs/promises"
import { join } from "node:path"
import { type ExperimentsStructure, requireStructure } from "../../analysis/structure"

export type FoundRun = {
  experiment: string
  run: string
  dir: string
  records: string[]
  mtime: number
  /** Last remote sync in Unix milliseconds. Local records are read live. */
  observedAt?: number
}

const SKIP = new Set([
  "logs",
  "plots",
  "figures",
  "animations",
  "checkpoints",
  "videos",
  "media",
  "assets",
  "frames",
  "report-data",
  "__pycache__",
  "node_modules",
])
export const DATABASE = /\.(db|sqlite|sqlite3)$/i
const RECORD = /\.(csv|tsv|dat|npy)$|^(?:pi-lab-run|run|summary)\.json$|^run\.heartbeat$/i
const CONFIG = /^(?:config\.json|\.pilab-exit)$/
const MAX_DEPTH = 8

/** Match explicit folder patterns first. In auto mode, prefer a known id at any level. */
function place(
  parts: string[],
  structure: ExperimentsStructure,
  ids: Set<string>,
): Pick<FoundRun, "experiment" | "run"> | null {
  let index = Math.max(
    0,
    parts.findIndex((part) => ids.has(part)),
  )
  let start = index + 1
  if (structure.kind === "pattern") {
    const { segments } = structure
    for (const [i, segment] of segments.entries()) {
      if (!parts[i] || (!["*", "{experiment}", "{run}"].includes(segment) && parts[i] !== segment))
        return null
    }
    const e = segments.indexOf("{experiment}")
    const r = segments.indexOf("{run}")
    index = e < 0 ? r : e
    start = r > index ? r : index + 1
  }
  const experiment = parts[index]
  if (!experiment) return null
  const run =
    parts
      .slice(start)
      .filter((x) => x !== "runs" && x !== "pysr")
      .join("/") || "main"
  return { experiment, run }
}

/** Scan directory entries only, excluding symbolic links, generated outputs and hidden folders. */
export async function findRuns(
  resultsDir: string,
  structure: string,
  experimentIds: string[],
): Promise<FoundRun[]> {
  const pattern = requireStructure(structure, "Experiments structure")
  const ids = new Set(experimentIds)
  const runs: FoundRun[] = []
  let remaining = 100_000
  async function walk(dir: string, parts: string[]): Promise<void> {
    const folders: string[] = []
    let records: string[] = []
    let mtime = 0
    for await (const entry of await opendir(dir)) {
      if (--remaining < 0)
        throw new Error("Too many results files. Choose a smaller results folder.")
      const file = entry.name
      if (file.startsWith(".") && file !== ".pilab-exit") continue
      if (entry.isDirectory() && !SKIP.has(file.toLowerCase())) folders.push(file)
      if (
        !entry.isFile() ||
        !(DATABASE.test(file) || RECORD.test(file) || CONFIG.test(file) || file.endsWith("-wal"))
      )
        continue
      const stat = await lstat(join(dir, file))
      if (!stat.isFile()) continue
      mtime = Math.max(mtime, stat.mtimeMs)
      if (!file.endsWith("-wal")) records.push(file)
    }
    if (records.some((file) => !CONFIG.test(file))) {
      const location = place(parts, pattern, ids)
      if (location) {
        if (records.includes("run.snapshot.db") && records.includes("run.db")) {
          const skip = records.includes("run.heartbeat") ? "run.db" : "run.snapshot.db"
          records = records.filter((f) => f !== skip)
        }
        runs.push({ ...location, dir, records: records.sort(), mtime })
      }
    }
    if (parts.length < MAX_DEPTH)
      for (const folder of folders) await walk(join(dir, folder), [...parts, folder])
  }
  const info = await lstat(resultsDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (info?.isDirectory()) await walk(resultsDir, [])
  return runs
}
