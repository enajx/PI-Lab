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
