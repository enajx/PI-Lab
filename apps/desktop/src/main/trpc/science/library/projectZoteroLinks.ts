import { createHash, randomUUID } from "node:crypto"
import {
  lstat,
  mkdir,
  readFile,
  readlink,
  rename,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises"
import { basename, dirname, extname, join } from "node:path"
import { projects } from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import {
  type ProjectZotero,
  type ProjectZoteroFile,
  projectZoteroItemId,
} from "../../../../shared/projectZotero"
import type { AppContext } from "../../context"
import { libraryBase, readSource } from "./library"
import { loadProjectZotero } from "./projectZoteroSource"

interface Connection extends ProjectZotero {
  projectId: string
  directories: string[]
  createdIgnore: boolean
  source: string
  targets: Record<string, string>
  indexPath: string
}
const empty: ProjectZotero = { collections: [], files: [], missing: 0, indexPath: null }
const ignore = "/.gitignore\n/index.json\n/*--Z-*/\n"
type Store = Pick<AppContext, "userDataDir" | "db">

/** Keep ownership records outside the checkout. Never use the agent's index as authority to remove files. */
function record(ctx: Store, root: string): string {
  return join(
    ctx.userDataDir,
    "project-zotero",
    `${createHash("sha256").update(root).digest("hex")}.json`,
  )
}

/** Only a missing file is a clean first connection. */
function absent(error: NodeJS.ErrnoException): undefined {
  if (error.code !== "ENOENT") throw error
  return undefined
}

async function lookup(path: string): Promise<Connection | undefined> {
  const data = await readFile(path, "utf8").catch(absent)
  return data === undefined ? undefined : JSON.parse(data)
}

/** A launch only points to the saved index from this project. */
export async function projectZoteroIndex(ctx: Store, projectId: string): Promise<string | null> {
  const root = findRoot(ctx, projectId)
  if (!root) return null
  const connection = await lookup(record(ctx, root))
  if (
    !connection ||
    connection.projectId !== projectId ||
    !(await lstat(root).catch(absent))?.isDirectory()
  )
    return null
  return (await unchanged(connection.indexPath, indexText(connection.files)))
    ? connection.indexPath
    : null
}

/** Sanitize metadata into a single bounded filename component. */
function label(text: string): string {
  return (
    [
      ...text
        .normalize("NFC")
        .replace(/[^\p{L}\p{N}. _-]+/gu, " ")
        .replace(/\s+/g, " ")
        .replace(/^[. ]+|[. ]+$/g, ""),
    ]
      .slice(0, 45)
      .join("") || "Attachment"
  )
}

/** Keep both Zotero keys so identically named papers and collections never collide. */
function linkPath(
  root: string,
  file: Awaited<ReturnType<typeof loadProjectZotero>>["files"][number],
): string {
  const ext = extname(file.filename)
  const suffix = /^\.[a-z0-9]{1,12}$/i.test(ext) ? ext : ""
  return join(
    root,
    `${label(file.collection)}--Z-${file.collectionKey}`,
    `${label(basename(file.filename, suffix))}--${file.key}${suffix}`,
  )
}

/** Verify each parent without following symlinks or creating missing project roots. */
async function checkDirectory(path: string): Promise<boolean> {
  const info = await lstat(path).catch(absent)
  if (info && !info.isDirectory()) throw Error(`Expected a regular Zotero folder at ${path}`)
  return !!info
}

async function owns(path: string, target: string): Promise<boolean> {
  return (
    (await lstat(path).catch(absent))?.isSymbolicLink() === true &&
    (await readlink(path)) === target
  )
}

function indexText(files: ProjectZoteroFile[]): string {
  return `${JSON.stringify(files, null, 2)}\n`
}

async function unchanged(path: string, text: string): Promise<boolean> {
  const info = await lstat(path).catch(absent)
  return (
    !!info?.isFile() &&
    info.size === Buffer.byteLength(text) &&
    (await readFile(path, "utf8")) === text
  )
}

/** Leave user files in place, including edits that replaced a link. */
async function removeEmpty(path: string): Promise<void> {
  await rmdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") absent(error)
  })
}

/** Merge ownership evidence from an interrupted refresh. Only trust links we still own. */
async function recover(
  path: string,
  root: string,
  before: Connection | undefined,
): Promise<Connection | undefined> {
  const pending = await lookup(`${path}.pending`)
  if (!pending) return before
  if (!(await checkDirectory(root))) return before
  const targets = { ...before?.targets }
  for (const [link, target] of Object.entries(pending.targets)) {
    if ((await checkDirectory(dirname(link))) && (await owns(link, target))) targets[link] = target
  }
  const written = await unchanged(pending.indexPath, indexText(pending.files))
  return {
    ...pending,
    targets,
    files: written ? pending.files : (before?.files ?? []),
    directories: [...new Set([...pending.directories, ...(before?.directories ?? [])])],
  }
}

/** Reject user files before changes. Case-only renames can refer to the same inode on macOS. */
async function checkLinks(
  old: Record<string, string>,
  targets: Record<string, string>,
): Promise<void> {
  const byName = new Map(Object.keys(old).map((path) => [path.toLowerCase(), path]))
  for (const path of Object.keys(targets)) {
    const current = await lstat(path).catch(absent)
    if (!current) continue
    const previous = old[path] ? path : byName.get(path.toLowerCase())
    const priorTarget = previous && old[previous]
    if (
      !previous ||
      !priorTarget ||
      !(await owns(previous, priorTarget)) ||
      (previous !== path && (await lstat(previous)).ino !== current.ino)
    )
      throw Error(`A file already exists at ${path}`)
  }
}

/** Keep the previous record and a private list of planned links until the whole refresh succeeds. */
async function reconcile(
  path: string,
  root: string,
  before: Connection | undefined,
  next: Connection | undefined,
): Promise<void> {
  const old = before?.targets ?? {}
  const targets = next?.targets ?? {}
  const folders = new Set(Object.keys(targets).map(dirname))
  const index = join(root, "index.json")
  const ignorePath = join(root, ".gitignore")
  const exists = await checkDirectory(root)
  if (!exists && !next) return
  const managed = new Set(before?.directories ?? [])
  for (const folder of new Set([...Object.keys(old).map(dirname), ...folders])) {
    if (dirname(folder) !== root) throw Error("The project's Zotero folder changed.")
    if (!(await checkDirectory(folder))) managed.add(folder)
  }
  const ownedIndex = before && (await unchanged(index, indexText(before.files)))
  const managedIgnore = await unchanged(ignorePath, ignore)
  if (next) {
    if (!ownedIndex && (await lstat(index).catch(absent)))
      throw Error("Move the existing zotero/index.json before linking.")
    if (!managedIgnore && (await lstat(ignorePath).catch(absent)))
      throw Error(
        "The existing zotero/.gitignore prevents PI Lab from hiding local references from Git.",
      )
    await checkLinks(old, targets)
    if (!exists) managed.add(root)
    next.directories = [...managed].filter((folder) => folder === root || folders.has(folder))
    next.createdIgnore = !managedIgnore || !!before?.createdIgnore
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    const temp = `${path}.${randomUUID()}`
    await writeFile(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 })
    await rename(temp, `${path}.pending`)
    if (!exists) await mkdir(root)
    if (!managedIgnore) await writeFile(ignorePath, ignore, { flag: "wx" })
    for (const folder of folders) {
      if (!(await checkDirectory(folder))) await mkdir(folder)
    }
  }
  for (const [link, target] of Object.entries(old)) {
    if (targets[link] !== target && (await owns(link, target))) await unlink(link)
  }
  for (const [link, target] of Object.entries(targets)) {
    if (old[link] !== target || !(await owns(link, target))) await symlink(target, link)
  }
  if (next) {
    const text = indexText(next.files)
    if (!ownedIndex || !before || text !== indexText(before.files)) {
      if (ownedIndex) await unlink(index)
      await writeFile(index, text, { flag: "wx", mode: 0o600 })
    }
  } else {
    if (ownedIndex) await unlink(index)
    if (before?.createdIgnore && managedIgnore) await unlink(ignorePath)
  }
  for (const folder of managed)
    if (folder !== root && !folders.has(folder)) await removeEmpty(folder)
  if (!next && managed.has(root)) await removeEmpty(root)
}

function findRoot(ctx: Store, projectId: string): string | undefined {
  const project = ctx.db
    .select({ repoPath: projects.repoPath })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get()
  return project ? join(project.repoPath, "zotero") : undefined
}

function projectRoot(ctx: Store, projectId: string): string {
  const root = findRoot(ctx, projectId)
  if (!root) throw Error("Project not found.")
  return root
}

function libraryId(ctx: AppContext): string {
  const source = readSource(ctx.db)
  if (source?.kind !== "zotero") throw Error("Connect Zotero in Library first.")
  return source.mode + libraryBase(source)
}

/** Return only the public index. Original paths and ownership records stay on this machine. */
export async function projectZotero(ctx: AppContext, projectId: string): Promise<ProjectZotero> {
  const root = projectRoot(ctx, projectId)
  const data = await lookup(record(ctx, root))
  if (!data || data.projectId !== projectId || dirname(data.indexPath) !== root) return empty
  const { collections, files, missing, indexPath } = data
  return { collections, files, missing, indexPath }
}

/** Match only an owned attachment from this project and the current Zotero source.
 * The client supplies an ID, never the file to grant or a path to follow. */
export async function projectZoteroTarget(ctx: AppContext, itemId: string): Promise<string | null> {
  const projectId = itemId.split(":")[1]
  if (!projectId) return null
  const root = findRoot(ctx, projectId)
  if (!root) return null
  const data = await lookup(record(ctx, root))
  if (!data || data.projectId !== projectId || data.source !== libraryId(ctx)) return null
  const file = data.files.find((entry) => projectZoteroItemId(projectId, entry.path) === itemId)
  if (!file) return null
  const target = data.targets[file.path]
  if (!target || !(await owns(file.path, target))) return null
  return target
}

const updates = new Map<string, Promise<ProjectZotero>>()

/** Serialize connection changes and refreshes for this project, including two clients opening it. */
export function updateProjectZotero(
  ctx: AppContext,
  projectId: string,
  keys?: string[],
): Promise<ProjectZotero> {
  const path = record(ctx, projectRoot(ctx, projectId))
  const update = (updates.get(path) ?? Promise.resolve())
    .then(
      () => sync(ctx, projectId, keys),
      () => sync(ctx, projectId, keys),
    )
    .finally(() => {
      if (updates.get(path) === update) updates.delete(path)
    })
  updates.set(path, update)
  return update
}

/** Fetch the complete selection before touching disk. A disconnected library can still be unlinked. */
async function sync(
  ctx: AppContext,
  projectId: string,
  keys: string[] | undefined,
): Promise<ProjectZotero> {
  const root = projectRoot(ctx, projectId)
  const path = record(ctx, root)
  const saved = await lookup(path)
  if (!keys && (!saved || saved.projectId !== projectId)) return empty
  const before = await recover(path, root, saved)
  if (before && dirname(before.indexPath) !== root)
    throw Error("The project's Zotero folder changed.")
  const selection = keys ?? saved?.collections.map((c) => c.key) ?? []
  if (!selection.length) {
    if (before) {
      await reconcile(path, root, before, undefined)
      await unlink(path).catch(absent)
      await unlink(`${path}.pending`).catch(absent)
    }
    return empty
  }
  const source = libraryId(ctx)
  if (!keys && saved?.source !== source)
    throw Error("The Zotero library changed. Select collections again.")
  const result = await loadProjectZotero(ctx, selection)
  if (source !== libraryId(ctx) || projectRoot(ctx, projectId) !== root)
    throw Error("Project or Zotero library changed. Try again.")
  const targets: Record<string, string> = {}
  const files = result.files.map((item) => {
    const path = linkPath(root, item)
    targets[path] = item.path
    const { title, filename, authors, year, collection } = item
    return { title, filename, authors, year, collection, path }
  })
  const next: Connection = {
    projectId,
    directories: [],
    createdIgnore: false,
    source,
    collections: result.collections,
    missing: result.missing,
    files,
    targets,
    indexPath: join(root, "index.json"),
  }
  await reconcile(path, root, before, next)
  await rename(`${path}.pending`, path)
  return projectZotero(ctx, projectId)
}
