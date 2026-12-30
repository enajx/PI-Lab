import { createHash } from "node:crypto"
import { constants, lstat, open } from "node:fs/promises"
import { extname, relative, resolve, sep } from "node:path"
import { type PiLabDatabase, type Workspace, workspaces } from "@pi-lab/local-db"
import { walkWorkspace } from "@pi-lab/workspace-fs"
import { TRPCError } from "@trpc/server"
import { and, eq } from "drizzle-orm"
import { getOrCreateBranchWorkspace } from "../sessions/sessions"
import { workspaceWorkingDir } from "../workspaces/workspaces"

const imageTypes = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"],
  [".gif", "image/gif"],
  [".bmp", "image/bmp"],
  [".avif", "image/avif"],
])
const maxImageBytes = 10 * 1024 * 1024
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

/** Read a regular image from a verified workspace path, bounding even a growing file. */
export async function readArtefactImage(path: string): Promise<string> {
  const mime = imageTypes.get(extname(path).toLowerCase())
  if (!mime) throw new TRPCError({ code: "BAD_REQUEST", message: "Expected an image" })
  const file = await open(path, readFlags)
  try {
    const info = await file.stat()
    if (!info.isFile() || !info.size)
      throw new TRPCError({ code: "BAD_REQUEST", message: "Expected a non-empty image file" })
    if (info.size > maxImageBytes)
      throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "Image is over 10 MB" })
    const bytes = Buffer.alloc(info.size)
    const { bytesRead } = await file.read({ buffer: bytes })
    if (bytesRead !== info.size)
      throw new TRPCError({ code: "CONFLICT", message: "Image changed while reading" })
    return `data:${mime};base64,${bytes.toString("base64")}`
  } finally {
    await file.close()
  }
}

export interface Artefact {
  workspaceId: string
  relPath: string
  worktree: string | null
  mtimeMs: number
  size: number
}

// Keep larger files labelled by checkout instead of reading every video when polling.
const maxCompareBytes = 12 * 1024 * 1024

/** Compare contents only for matching paths of the same size across checkouts. */
async function digest(path: string, size: number): Promise<string> {
  const file = await open(path, readFlags)
  try {
    const hash = createHash("sha256")
    if (size > 0) {
      for await (const chunk of file.createReadStream({ autoClose: false, end: size - 1 }))
        hash.update(chunk)
    }
    return hash.digest("hex")
  } finally {
    await file.close()
  }
}

/** Keep the original paths for this workspace and merge recent project outputs across checkouts. */
export async function projectArtefacts(db: PiLabDatabase, current: Workspace) {
  const main = await getOrCreateBranchWorkspace(db, current.projectId)
  const trees = db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.projectId, current.projectId), eq(workspaces.kind, "worktree")))
    .all()
  const entries: Artefact[] = []
  const originals = new Map<string, { path: string; size: number; hash?: string }>()
  let paths: string[] = []
  let partial = false
  for (const workspace of [main, ...trees]) {
    const base = resolve(workspaceWorkingDir(db, workspace))
    const local: Artefact[] = []
    const result = await walkWorkspace(
      base,
      { includeHidden: false },
      async (entry): Promise<"continue"> => {
        if (
          entry.kind !== "file" ||
          (!imageTypes.has(extname(entry.name).toLowerCase()) &&
            !/\.(pdf|html?|mp4|mov|webm)$/i.test(entry.name))
        )
          return "continue"
        const info = await lstat(entry.path)
        if (!info.isFile()) return "continue"
        const relPath = relative(base, entry.path).replaceAll(sep, "/")
        const item = {
          workspaceId: workspace.id,
          relPath,
          mtimeMs: info.mtimeMs,
          size: info.size,
          worktree: workspace.kind === "worktree" ? workspace.name : null,
        }
        if (current.id === workspace.id) local.push(item)
        const original = originals.get(relPath)
        if (workspace.id === main.id) originals.set(relPath, { path: entry.path, size: info.size })
        else if (entries.length === 50 && info.mtimeMs <= (entries.at(-1)?.mtimeMs ?? 0))
          return "continue"
        else if (info.size <= maxCompareBytes && original?.size === info.size) {
          original.hash ??= await digest(original.path, info.size)
          if (original.hash === (await digest(entry.path, info.size))) return "continue"
        }
        entries.push(item)
        entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
        if (entries.length > 50) entries.pop()
        return "continue"
      },
    ).catch((error: NodeJS.ErrnoException) => {
      if (workspace.id !== current.id && ["ENOENT", "EACCES", "ENOTDIR"].includes(error.code ?? ""))
        return { partial: true }
      throw error
    })
    if (current.id === workspace.id)
      paths = local
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 50)
        .map((item) => item.relPath)
    partial ||= result.partial
  }
  return { entries, paths, partial }
}
