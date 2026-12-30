import { lstat, stat } from "node:fs/promises"
import { basename, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import type { ZoteroSource } from "@pi-lab/local-db"
import { z } from "zod"
import type { ProjectZotero, ProjectZoteroFile } from "../../../../shared/projectZotero"
import { zoteroFolder } from "../../../setup/zotero"
import type { AppContext, HttpFetch } from "../../context"
import { libraryBase, readSource, zoteroGet, zoteroReadTarget } from "./library"
import { parseZoteroItems } from "./parse"
import {
  parseZoteroAttachments,
  resolveAttachmentPath,
  type ZoteroAttachment,
} from "./zoteroAttachments"

type SourceFile = ProjectZoteroFile & { key: string; collectionKey: string }
type ProjectSource = Pick<ProjectZotero, "collections" | "missing"> & { files: SourceFile[] }

const nonEmpty = z.string().trim().min(1)
const collectionInfo = z.object({ key: nonEmpty, data: z.object({ name: nonEmpty }) })
const collectionItem = z.object({
  key: nonEmpty,
  data: z.looseObject({
    itemType: nonEmpty,
    parentItem: nonEmpty.optional(),
    collections: z.array(nonEmpty).optional(),
  }),
})

const KEY = /^[a-z0-9]+$/i

/** Missing files are normal. Surface other errors before replacing a project's links. */
function missingFile(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null
  throw error
}

/** Accept a regular local file. Web metadata cannot select a symlink outside storage. */
export async function existingZoteroFile(path: string, source: ZoteroSource): Promise<boolean> {
  if (source.mode === "web") {
    if (!(await lstat(dirname(path)).catch(missingFile))?.isDirectory()) return false
    return (await lstat(path).catch(missingFile))?.isFile() === true
  }
  return (await stat(path).catch(missingFile))?.isFile() === true
}

/** Ask desktop Zotero for the local location of a file in custom storage. */
async function attachmentPath(
  httpFetch: HttpFetch,
  source: ZoteroSource,
  attachment: ZoteroAttachment,
): Promise<string | null> {
  if (!KEY.test(attachment.key)) return null
  if (attachment.linkMode === "linked_file") {
    if (source.mode === "web" || attachment.path?.split(/[\\/:]/).includes("..")) return null
  } else if (
    attachment.filename &&
    (/[\\/\0]/.test(attachment.filename) || [".", ".."].includes(attachment.filename))
  )
    return null

  const path = resolveAttachmentPath(attachment, await zoteroFolder())
  if (path && (await existingZoteroFile(path, source))) return path
  if (source.mode === "web") return null

  const { base, headers } = zoteroReadTarget(source)
  const url = `${base}${libraryBase(source)}/items/${attachment.key}/file/view/url`
  const response = await httpFetch(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  }).catch((error: Error) => {
    if (error.name === "TimeoutError") throw error
    return null
  })
  // Without an answer (Zotero closed, or its API turned off) there is no other place to look.
  if (!response || response.status === 403 || response.status === 404) return null
  if (!response.ok) throw Error(`Zotero API ${response.status} ${response.statusText}`)
  const text = (await response.text()).trim()
  if (!text.startsWith("file:///") || decodeURIComponent(text).split(/[\\/]/).includes(".."))
    return null
  const local = fileURLToPath(text)
  return (await existingZoteroFile(local, source)) ? local : null
}

/** Read the direct items and their attachments. A parent may arrive on a later page. */
async function collectionItems(
  httpFetch: HttpFetch,
  source: ZoteroSource,
  path: string,
): Promise<Map<string, z.infer<typeof collectionItem>>> {
  const items = new Map<string, z.infer<typeof collectionItem>>()
  for (let start = 0; ; start += 100) {
    const page = await zoteroGet(httpFetch, source, `${path}/items?limit=100&start=${start}`)
    if (!page.ok) throw Error(page.message)
    if (!Array.isArray(page.data)) throw Error("Expected a Zotero item list.")
    for (const row of page.data) {
      const item = collectionItem.safeParse(row)
      if (!item.success) throw Error("Invalid Zotero collection item.")
      if (items.has(item.data.key))
        throw Error("Zotero repeated an item while loading the collection. Try again.")
      items.set(item.data.key, item.data)
    }
    if (page.data.length < 100) return items
  }
}

/** Read selected Zotero collections and resolve the original files on this machine. */
export async function loadProjectZotero(ctx: AppContext, keys: string[]): Promise<ProjectSource> {
  const result: ProjectSource = { collections: [], files: [], missing: 0 }
  if (!keys.length) return result
  const source = readSource(ctx.db)
  if (source?.kind !== "zotero") throw Error("Connect Zotero in Library first.")
  for (const key of new Set(keys)) {
    if (!KEY.test(key)) throw Error("Choose a Zotero collection key.")
    const path = `${libraryBase(source)}/collections/${key}`
    const response = await zoteroGet(ctx.httpFetch, source, path)
    if (!response.ok) throw Error(response.message)
    const collection = collectionInfo.safeParse(response.data)
    if (!collection.success || collection.data.key !== key)
      throw Error("Expected the selected Zotero collection.")
    const { name } = collection.data.data
    result.collections.push({ key, name })

    const items = await collectionItems(ctx.httpFetch, source, path)
    for (const row of items.values()) {
      if (row.data.itemType !== "attachment") continue
      const [attachment] = parseZoteroAttachments([row])
      if (!attachment) throw Error("Zotero returned an incomplete attachment.")
      if (attachment.linkMode === "linked_url") continue
      const parent = row.data.parentItem ? items.get(row.data.parentItem) : undefined
      const membership = (parent ?? row).data.collections
      if (membership && !membership.includes(key)) continue
      const original = await attachmentPath(ctx.httpFetch, source, attachment)
      if (!original) {
        result.missing++
        continue
      }
      const paper = parent ? parseZoteroItems([parent])[0] : undefined
      const filename = basename(original)
      result.files.push({
        key: attachment.key,
        collectionKey: key,
        collection: name,
        title: paper?.title ?? attachment.title ?? filename,
        authors: paper?.authors ?? [],
        year: paper?.year,
        path: original,
        filename,
      })
    }
  }
  return result
}
