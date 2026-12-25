import { constants } from "node:fs"
import { lstat, open, opendir, realpath } from "node:fs/promises"
import { basename, extname, join } from "node:path"
import type { ThumbnailImageProcessor } from "./thumbnailImage"

const MAX_ENTRIES = 1200
const MAX_DEPTH = 4
const MAX_TILES = 4
const MAX_PREVIEW_BYTES = 1_000_000
const IGNORE = new Set(["node_modules", "venv", "__pycache__", "vendor"])
const IMAGES = new Set([".png", ".jpeg", ".jpg", ".gif", ".webp"])
const VIDEOS = new Map([
  [".webm", "video/webm"],
  [".mp4", "video/mp4"],
  [".mov", "video/quicktime"],
])
const OTHER = new Set([".svg", ".pdf", ".csv", ".tsv", ".parquet", ".ipynb", ".html", ".xlsx"])

interface Candidate {
  path: string
  extension: string
  modifiedAt: number
}

export interface ArtefactTile {
  name: string
  format: string
  image: string | null
  video: { mime: string; base64: string } | null
}

/** Inspect one regular file without following symlinks or reading beyond the preview limit. */
async function readPreview(path: string): Promise<Buffer | null> {
  if ((await realpath(path)) !== path) return null
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size < 1 || info.size > MAX_PREVIEW_BYTES) return null
    const bytes = Buffer.alloc(info.size)
    const result = await file.read({ buffer: bytes })
    return result.bytesRead === bytes.length ? bytes : null
  } finally {
    await file.close()
  }
}

/** Find the most recent recognised outputs within a bounded, visible part of the project. */
async function findRecentArtefacts(root: string): Promise<Candidate[]> {
  const candidates: Candidate[] = []
  const folders = [{ path: root, depth: 0 }]
  let visited = 0
  for (const folder of folders) {
    if (visited >= MAX_ENTRIES) break
    const entries = await opendir(folder.path).catch(() => null)
    if (!entries) continue
    for await (const entry of entries) {
      visited += 1
      if (visited > MAX_ENTRIES) break
      if (entry.name.startsWith(".") || IGNORE.has(entry.name)) continue
      const path = join(folder.path, entry.name)
      if (entry.isDirectory() && folder.depth < MAX_DEPTH) {
        if ((await realpath(path).catch(() => null)) === path) {
          folders.push({ path, depth: folder.depth + 1 })
        }
      }
      if (!entry.isFile()) continue
      const extension = extname(entry.name).toLowerCase()
      if (!IMAGES.has(extension) && !VIDEOS.has(extension) && !OTHER.has(extension)) continue
      const info = await lstat(path).catch(() => null)
      if (info?.isFile()) candidates.push({ path, extension, modifiedAt: info.mtimeMs })
    }
  }
  return candidates
    .sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path))
    .slice(0, MAX_TILES)
}

/** Build bounded preview payloads. Unsupported or oversized files get a labelled tile. */
export async function recentArtefactTiles(
  repoPath: string,
  processor: ThumbnailImageProcessor,
): Promise<ArtefactTile[]> {
  const candidates = await findRecentArtefacts(await realpath(repoPath))
  const tiles: ArtefactTile[] = []
  for (const { path, extension } of candidates) {
    const tile: ArtefactTile = {
      name: basename(path),
      format: extension.slice(1).toUpperCase(),
      image: null,
      video: null,
    }
    const videoMime = VIDEOS.get(extension)
    if (IMAGES.has(extension) || videoMime) {
      const bytes = await readPreview(path).catch(() => null)
      if (bytes && videoMime) {
        tile.video = { mime: videoMime, base64: bytes.toString("base64") }
      } else if (bytes) {
        const image =
          extension === ".webp" ? await processor.inspectWebP(bytes) : processor.inspect(bytes)
        tile.image = image?.badgeDataUrl ?? null
      }
    }
    tiles.push(tile)
  }
  return tiles
}
