/** Searchable reference to a local project symlink on the agent's machine. */
export interface ProjectZoteroFile {
  title: string
  authors: string[]
  year?: number
  filename: string
  collection: string
  path: string
}

/** Local state available even when Zotero is closed. */
export interface ProjectZotero {
  collections: { key: string; name: string }[]
  files: ProjectZoteroFile[]
  missing: number
  indexPath: string | null
}

/** The collection key at the end of the generated directory survives duplicate display names. */
export function projectZoteroCollectionKey(path: string): string | undefined {
  return /--Z-([a-z0-9]+)[\\/][^\\/]+$/i.exec(path)?.[1]
}

/** Stable ID for one linked attachment. Keep local paths out of navigation and tab storage. */
export function projectZoteroItemId(projectId: string, path: string): string {
  const collection = projectZoteroCollectionKey(path)
  const key = /--([a-z0-9]+)(?:\.[a-z0-9]+)?$/i.exec(path)?.[1]
  if (!collection || !key) throw Error("Invalid project Zotero link.")
  return `project:${projectId}:${collection}:${key}`
}
