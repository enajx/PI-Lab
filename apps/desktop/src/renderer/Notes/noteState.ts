/** The note in the Notes editor. */
export interface NoteState {
  /** Changes whenever the editor must load `draft` again (a note opened or reloaded). */
  key: number
  /** Watch applies to this open note only. */
  watching?: boolean
  /** Full path of the opened note, or null for a new note not saved yet. */
  path: string | null
  /** The title field of a new note, or the file name of an opened one. */
  title: string
  /** The text in the editor. */
  draft: string
  /** The text as last read or saved; differs from `draft` while there are unsaved changes. */
  saved: string
  /** The file's mtime + size when read or saved, or null for a new note. */
  baseline: { mtimeMs: number; size: number } | null
  /** Render (editable rendered Markdown) or Source. */
  mode: "render" | "source"
}

/** An empty new note. */
export function newNote(): NoteState {
  return {
    key: Date.now(),
    path: null,
    title: "",
    draft: "",
    saved: "",
    baseline: null,
    mode: "render",
  }
}

/** The note being written per machine, kept while the app runs (Notes left and opened again). */
const drafts = new Map<string, NoteState>()

export function readDraft(machineKey: string): NoteState {
  const draft = drafts.get(machineKey) ?? newNote()
  drafts.set(machineKey, draft)
  return draft
}

export function writeDraft(machineKey: string, note: NoteState): void {
  drafts.set(machineKey, note)
}

/** A note's title from its path: the file name without its extension. */
export function noteFileTitle(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path
  return name.replace(/\.(md|markdown|qmd)$/i, "")
}

/**
 * The file name a new note gets from its title: characters that cannot be in a
 * file name become `-`, and an empty title is "Untitled". Always ends in `.md`.
 */
export function noteFileName(title: string): string {
  const cleaned = title
    .trim()
    .replace(/[/\\:*?"<>|]/g, "-")
    .replace(/^\.+/, "")
    .trim()
  const base = cleaned === "" ? "Untitled" : cleaned
  return /\.(md|markdown|qmd)$/i.test(base) ? base : `${base}.md`
}

/** `dir` and `name` joined with one `/`. */
export function joinPath(dir: string, name: string): string {
  return `${dir.replace(/[\\/]+$/, "")}/${name.replace(/^[\\/]+/, "")}`
}

/**
 * Search params that open Notes and ask it for `action`, on the machine Notes
 * shows now when the user is on the Notes page (else this Mac).
 */
export function notesActionSearch(
  pathname: string,
  search: unknown,
  action: "new" | "open-vault",
): { machineId?: string; action: "new" | "open-vault" } {
  const machineId =
    pathname === "/notes" && typeof search === "object" && search !== null && "machineId" in search
      ? search.machineId
      : undefined
  return typeof machineId === "string" && machineId ? { machineId, action } : { action }
}
