import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"

const MAX_BYTES = 2 * 1024 * 1024

/** Absence is expected before the first user edit. Other failures must be shown. */
function missing(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null
  throw error
}

/** Use the verified project results directory, never a redirected .pi-lab directory. */
async function trackingDir(resultsDir: string, create: boolean): Promise<string | null> {
  let root = await realpath(resultsDir).catch(missing)
  if (!root && !create) return null
  // A remote-only experiment may have no results folder yet. Only create its
  // leaf at the user's first save, and only under an existing, unlinked parent.
  if (!root && (await realpath(dirname(resultsDir))) === dirname(resultsDir)) {
    await mkdir(resultsDir, { recursive: true })
    root = await realpath(resultsDir)
  }
  // The results folder can be linked from the project's private repo.
  const linked = join(`${dirname(resultsDir)}-private`, basename(resultsDir))
  if (!root || (root !== resultsDir && root !== linked))
    throw new Error("Choose an existing project results folder before saving.")
  const dir = join(root, ".pi-lab")
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 })
  const actual = await realpath(dir).catch(missing)
  if (actual === null && !create) return null
  if (actual !== dir) throw new Error("The experiment tracking folder cannot be a link.")
  return dir
}

/** Refuse links and special files, even for writes and deletes. */
async function trackingPath(dir: string, name: string): Promise<string> {
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(name)) throw new Error("Invalid tracking record name.")
  const path = join(dir, `${name}.json`)
  const info = await lstat(path).catch(missing)
  if (info && !info.isFile()) throw new Error("Expected a regular tracking file.")
  return path
}

/** Read only ordinary files, with a size limit for manifests supplied by the project. */
export async function readReportText(path: string, limit: number): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > limit)
      throw new Error("Expected a regular file within the import size limit.")
    return await file.readFile("utf8")
  } finally {
    await file.close()
  }
}

/** List saved reports without exposing other files to the renderer. */
export async function reportNames(resultsDir: string): Promise<string[]> {
  const dir = await trackingDir(resultsDir, false)
  if (!dir) return []
  const files = await readdir(dir)
  return files
    .filter((file) => /^report-[\w-]+\.json$/.test(file))
    .sort()
    .map((file) => file.slice(0, -5))
}

/** Return null for a missing record. The caller validates the schema. */
export async function readTrackingJson(resultsDir: string, name: string): Promise<unknown | null> {
  const dir = await trackingDir(resultsDir, false)
  if (!dir) return null
  const file = await trackingPath(dir, name)
  const data = await readReportText(file, MAX_BYTES).catch(missing)
  return data === null ? null : JSON.parse(data)
}

/** Replace one report or annotation file atomically, including during a live refresh. */
export async function writeTrackingJson(
  resultsDir: string,
  name: string,
  value: unknown,
): Promise<void> {
  const json = `${JSON.stringify(value, null, 2)}\n`
  if (Buffer.byteLength(json) > MAX_BYTES) throw new Error("Tracking record exceeds 2 MiB.")
  const dir = await trackingDir(resultsDir, true)
  if (!dir) throw new Error("Missing tracking folder.")
  const file = await trackingPath(dir, name)
  const temp = join(dir, `.${randomUUID()}`)
  await writeFile(temp, json, { flag: "wx", mode: 0o600 })
  await rename(temp, file).catch(async (error: unknown) => {
    await unlink(temp)
    throw error
  })
}

/** Delete just the named record. A missing record may already have been deleted. */
export async function removeTrackingJson(resultsDir: string, name: string): Promise<void> {
  const dir = await trackingDir(resultsDir, false)
  if (dir) await unlink(await trackingPath(dir, name)).catch(missing)
}
