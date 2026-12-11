import { readFile, stat } from "node:fs/promises"
import { extname } from "node:path"
import { TRPCError } from "@trpc/server"
import { resolveInsideDir } from "../../files/files"

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
}

/** Largest image returned as a thumbnail. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024

/**
 * Read an image inside the project's main checkout as a data URL, for the
 * thumbnails of the TODO view's artifacts. A missing file is null; a path
 * outside the project, a type that is not an image, or a file over 10 MB is an
 * error.
 */
export async function readProjectImage(repoPath: string, relPath: string): Promise<string | null> {
  const path = resolveInsideDir(repoPath, relPath)
  const type = IMAGE_TYPES[extname(path).toLowerCase()]
  if (!type) throw new TRPCError({ code: "BAD_REQUEST", message: `Not an image: ${relPath}` })
  const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (info === null) return null
  if (info.size > MAX_IMAGE_BYTES) {
    throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: `Image is over 10 MB: ${relPath}` })
  }
  const bytes = await readFile(path)
  return `data:${type};base64,${bytes.toString("base64")}`
}
