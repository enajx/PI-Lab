import { lstat, opendir, stat } from "node:fs/promises"
import { basename, join, relative, sep } from "node:path"
import { type ExperimentsStructure, requireStructure } from "../../analysis/structure"

export type FoundRun = {
  experiment: string
  run: string
  dir: string
  /** For synced records, the corresponding local directory when available. */
  localDir?: string
  localRecords?: string[]
  /** Check run status and timing without returning metric series. */
  summaryOnly?: boolean
  /** Includes WAL changes, even when a newer file masks them in mtime. */
  revision?: string
  records: string[]
  mtime: number
  /** Last remote sync in Unix milliseconds. Local records are read live. */
  observedAt?: number
}

/** Folders with generated outputs. They hold no run records or reports. */
export const SKIP = new Set([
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
const RECORD =
  /\.(csv|tsv|dat|npy|jsonl|ndjson)$|^(?:pi-lab-run|run|summary)\.json$|^run\.heartbeat$/i
export const CONFIG_FILES = [
  "config.yaml",
  "config.yml",
  "params.yaml",
  "params.yml",
  "params.json",
  "config.json",
]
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

/**
 * Scan directory entries only, excluding symbolic links, generated outputs and hidden folders.
 * The caller checks where `resultsDir` itself leads, since it can be a link.
 */
export async function findRuns(
  resultsDir: string,
  structure: string,
  experimentIds: string[],
): Promise<FoundRun[]> {
  const pattern = requireStructure(structure, "Experiments structure")
  const ids = new Set(experimentIds)
  const runs: FoundRun[] = []
  let remaining = 100_000
  async function walk(
    dir: string,
    parts: string[],
    databaseRun: FoundRun | undefined,
  ): Promise<void> {
    const folders: string[] = []
    let records: string[] = []
    let mtime = 0
    const revisions: string[] = []
    for await (const entry of await opendir(dir)) {
      if (--remaining < 0)
        throw new Error("Too many results files. Choose a smaller results folder.")
      const file = entry.name
      if (file.startsWith(".") && file !== ".pilab-exit") continue
      if (entry.isDirectory() && !SKIP.has(file.toLowerCase())) folders.push(file)
      if (
        !entry.isFile() ||
        !(
          DATABASE.test(file) ||
          RECORD.test(file) ||
          CONFIG_FILES.includes(file) ||
          file === ".pilab-exit" ||
          file.endsWith("-wal")
        )
      )
        continue
      const entryInfo = await lstat(join(dir, file)).catch((error: NodeJS.ErrnoException) => {
        // A writer can replace snapshots or remove its WAL between readdir and lstat.
        if (error.code === "ENOENT") return null
        throw error
      })
      if (!entryInfo?.isFile()) continue
      const { ino, ctimeMs, mtimeMs, size } = entryInfo
      mtime = Math.max(mtime, mtimeMs)
      revisions.push(JSON.stringify([file, ino, ctimeMs, mtimeMs, size]))
      if (!file.endsWith("-wal")) records.push(file)
    }
    let current: FoundRun | undefined
    if (records.some((file) => !CONFIG_FILES.includes(file) && file !== ".pilab-exit")) {
      const location =
        !parts.length && pattern.kind !== "pattern"
          ? { experiment: basename(resultsDir), run: "main" }
          : place(parts, pattern, ids)
      if (location) {
        if (records.includes("run.snapshot.db") && records.includes("run.db")) {
          const skip = records.includes("run.heartbeat") ? "run.db" : "run.snapshot.db"
          records = records.filter((f) => f !== skip)
        }
        // Some recorders write live curves in a direct subfolder before adding them to the database on exit.
        if (
          databaseRun &&
          records.every((file) => /\.(csv|tsv|dat|npy|jsonl|ndjson)$/i.test(file))
        ) {
          for (const file of records.sort()) databaseRun.records.push(`${parts.at(-1)}/${file}`)
          databaseRun.mtime = Math.max(databaseRun.mtime, mtime)
        } else {
          const found = {
            ...location,
            dir,
            records: records.sort(),
            mtime,
            revision: records.some((file) => DATABASE.test(file))
              ? revisions.sort().join(",")
              : undefined,
          }
          runs.push(found)
          if (records.some((file) => DATABASE.test(file))) current = found
        }
      }
    }
    if (parts.length < MAX_DEPTH)
      for (const folder of folders) await walk(join(dir, folder), [...parts, folder], current)
  }
  const info = await stat(resultsDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (info?.isDirectory()) await walk(resultsDir, [], undefined)
  // A structure can omit a group name. Disambiguate repeated run names before joining.
  const keys = new Set<string>()
  const repeated = new Set<string>()
  for (const found of runs) {
    const key = JSON.stringify([found.experiment, found.run])
    if (keys.has(key)) repeated.add(key)
    keys.add(key)
  }
  for (const found of runs) {
    if (repeated.has(JSON.stringify([found.experiment, found.run])))
      found.run = relative(resultsDir, found.dir).split(sep).join("/") || "main"
  }
  return runs
}
