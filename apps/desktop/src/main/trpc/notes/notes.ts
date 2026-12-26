import { open, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path"
import { getSettingsOrDefaults } from "@pi-lab/local-db"
import { splitFrontMatter } from "@pi-lab/shared/markdown/front-matter"
import {
  DEFAULT_IGNORED_DIRS,
  type FileStat,
  listDir,
  readTextSnapshot,
  statFile,
  type TextSnapshot,
  verifyWrittenText,
  walkWorkspace,
  writeTextFile,
} from "@pi-lab/workspace-fs"
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { fileStatSchema } from "../../../shared/clientApi"
import { publicProcedure, router } from "../trpc"

/**
 * Notes router: Markdown notes outside projects (Notes mode). A note is a
 * Markdown file anywhere on the server's machine: in the default notes folder
 * (editor setting `notesFolder`), in an opened folder ("vault"), or in a
 * project. Paths are absolute, or start with `~` for the home folder. The
 * server already runs the user's shells and agents, so reading and writing
 * any folder of the user's gives no new access; only Markdown files are
 * listed and written.
 *
 * - `defaultFolder`: the default notes folder, with `~` expanded.
 * - `tree`: the folders and Markdown files directly in one folder.
 * - `list`: every Markdown file under a folder, with title, author and dates
 *   for the Notes list view. The author is the front matter `author:` (an
 *   agent can write its name there), or null for a note the user wrote.
 * - `read` / `write`: one note's text, with the editor's mtime + size check.
 */

/** File extensions Notes mode shows and writes. */
const NOTE_EXTENSIONS = new Set([".md", ".markdown", ".qmd"])

/** Most notes `list` returns; a bigger folder is cut and marked `truncated`. */
export const NOTES_LIST_LIMIT = 2000

/** `path` with a leading `~` replaced by the home folder; must then be absolute. */
export function expandNotePath(path: string): string {
  const expanded =
    path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path
  if (!isAbsolute(expanded))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${path} is not a full path. Use a path that starts with / or ~.`,
    })
  return resolve(expanded)
}

/** Whether a file name is a note (a Markdown file Notes mode shows). */
export function isNoteFile(name: string): boolean {
  return NOTE_EXTENSIONS.has(extname(name).toLowerCase())
}

/** One entry of a folder in the Notes files view. */
export interface NoteTreeEntry {
  name: string
  /** Absolute path. */
  path: string
  kind: "file" | "dir"
}

/** A note in the Notes list view. */
export interface NoteSummary {
  /** Absolute path. */
  path: string
  /** Path relative to the listed folder, with `/` separators. */
  relPath: string
  /** Front matter `title:`, otherwise the file name without its extension. */
  title: string
  /** Front matter `author:`, or null when the note has none (written by the user). */
  author: string | null
  /** Front matter `created:` or `date:` when it is a date, otherwise the file's creation time. */
  createdMs: number
  /** The file's last change. */
  updatedMs: number
}

/** The scalar value of `key:` in a YAML front matter, without quotes, or null. */
export function frontMatterValue(frontMatter: string, key: string): string | null {
  const line = frontMatter.split(/\r?\n/).find((candidate) => candidate.startsWith(`${key}:`))
  if (!line) return null
  const value = line
    .slice(key.length + 1)
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2")
  return value === "" ? null : value
}

/** Title, author and date fields a note's front matter gives. */
export function noteFields(content: string): {
  title: string | null
  author: string | null
  createdMs: number | null
} {
  const { frontMatter } = splitFrontMatter(content)
  if (frontMatter === null) return { title: null, author: null, createdMs: null }
  const created = frontMatterValue(frontMatter, "created") ?? frontMatterValue(frontMatter, "date")
  const createdMs = created === null ? Number.NaN : parseNoteDate(created)
  return {
    title: frontMatterValue(frontMatter, "title"),
    author: frontMatterValue(frontMatter, "author"),
    createdMs: Number.isNaN(createdMs) ? null : createdMs,
  }
}

/** A front matter date; a date with no time (`2026-12-01`) is that day in local time, not UTC. */
function parseNoteDate(value: string): number {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime()
  return Date.parse(value)
}

/** Bytes read from the start of a note for its front matter. */
const NOTE_HEAD_BYTES = 16 * 1024

/**
 * A found note for the list, from its file times and the front matter in its
 * first {@link NOTE_HEAD_BYTES}; null when the file went away since the walk.
 */
async function summarizeNote({
  path,
  relPath,
}: {
  path: string
  relPath: string
}): Promise<NoteSummary | null> {
  const handle = await open(path, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (handle === null) return null
  try {
    const info = await handle.stat()
    const head = Buffer.alloc(Math.min(NOTE_HEAD_BYTES, info.size))
    await handle.read(head, 0, head.length, 0)
    const fields = noteFields(head.toString("utf8"))
    return {
      path,
      relPath: relPath.split("\\").join("/"),
      title: fields.title ?? basename(path, extname(path)),
      author: fields.author,
      createdMs: fields.createdMs ?? info.birthtimeMs,
      updatedMs: info.mtimeMs,
    }
  } finally {
    await handle.close()
  }
}

/** Refuse a path that is not a note file. */
function requireNotePath(path: string): string {
  const absolute = expandNotePath(path)
  if (!isNoteFile(absolute))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${basename(absolute)} is not a Markdown file (.md, .markdown or .qmd).`,
    })
  return absolute
}

/** Whether `dir` is an existing folder; a file there is an error. */
async function folderExists(dir: string): Promise<boolean> {
  const info = await stat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (info === null) return false
  if (!info.isDirectory())
    throw new TRPCError({ code: "BAD_REQUEST", message: `${dir} is not a folder.` })
  return true
}

const folderInput = z.object({ dir: z.string().trim().min(1).max(4096) })
const noteInput = z.object({ path: z.string().trim().min(1).max(4096) })
const fileStat = z.object({ mtimeMs: z.number(), size: z.number() })

/** What `write` answers: saved (with the written file checked) or a conflict, and the full path. */
const noteWriteResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("saved"),
    path: z.string(),
    bytes: z.number().int(),
    baseline: fileStatSchema,
    matchesWrittenContent: z.boolean(),
  }),
  z.strictObject({ status: z.literal("conflict"), path: z.string(), baseline: fileStatSchema }),
])

export const notesRouter = router({
  /** The default notes folder from Settings, with `~` expanded. */
  defaultFolder: publicProcedure.query(({ ctx }): { path: string; setting: string } => {
    const setting = getSettingsOrDefaults(ctx.db).editor.notesFolder
    return { path: expandNotePath(setting), setting }
  }),

  /**
   * The folders and notes directly in `dir`, folders first. Hidden entries are
   * left out. A missing folder is a normal answer (`exists: false`): the default
   * notes folder is made by the first save.
   */
  tree: publicProcedure
    .input(folderInput)
    .query(
      async ({ input }): Promise<{ dir: string; exists: boolean; entries: NoteTreeEntry[] }> => {
        const dir = expandNotePath(input.dir)
        if (!(await folderExists(dir))) return { dir, exists: false, entries: [] }
        const entries = (await listDir(dir))
          .filter((entry) => !entry.name.startsWith("."))
          .filter((entry) => entry.kind === "dir" || isNoteFile(entry.name))
          .filter((entry) => entry.kind === "file" || !DEFAULT_IGNORED_DIRS.includes(entry.name))
          .map(({ name, path, kind }) => ({ name, path, kind }))
        return { dir, exists: true, entries }
      },
    ),

  /**
   * Every note under `dir` (hidden and ignored folders left out), newest change
   * first, at most {@link NOTES_LIST_LIMIT}.
   */
  list: publicProcedure
    .input(folderInput)
    .query(
      async ({
        input,
      }): Promise<{ dir: string; notes: NoteSummary[]; truncated: boolean; skipped: number }> => {
        const dir = expandNotePath(input.dir)
        if (!(await folderExists(dir))) return { dir, notes: [], truncated: false, skipped: 0 }
        const found: { path: string; relPath: string }[] = []
        let truncated = false
        const walked = await walkWorkspace(
          dir,
          { ignore: DEFAULT_IGNORED_DIRS, includeHidden: false },
          (entry) => {
            if (entry.kind !== "file" || !isNoteFile(entry.path)) return "continue"
            if (found.length >= NOTES_LIST_LIMIT) {
              truncated = true
              return "stop"
            }
            found.push({ path: entry.path, relPath: relative(dir, entry.path) })
            return "continue"
          },
        )
        const notes: NoteSummary[] = []
        // A few files at a time, so a big vault does not open thousands of files at once.
        for (let start = 0; start < found.length; start += 32) {
          const batch = await Promise.all(found.slice(start, start + 32).map(summarizeNote))
          for (const note of batch) if (note) notes.push(note)
        }
        notes.sort((a, b) => b.updatedMs - a.updatedMs)
        // Folders that could not be read (e.g. no permission) are left out, and counted.
        return { dir, notes, truncated, skipped: walked.skipped.length }
      },
    ),

  /** Watch a note on this machine without transferring the text on each check. */
  stat: publicProcedure
    .input(noteInput)
    .output(fileStatSchema)
    .query(({ input }) => statFile(requireNotePath(input.path))),

  /** One note's text. A missing file is a normal answer (`exists: false`). */
  read: publicProcedure
    .input(noteInput)
    .query(({ input }): Promise<TextSnapshot> => readTextSnapshot(requireNotePath(input.path))),

  /**
   * Write a note, making its folders as needed. `expected` is the version the
   * editor opened; `null` writes only a new file. When the file on disk differs
   * (or exists, for a new note) nothing is written and the result is a
   * `conflict` with the version on disk, so the editor keeps its text and asks.
   * `path` is the note's full path (`~` expanded).
   */
  write: publicProcedure
    .input(noteInput.extend({ content: z.string(), expected: fileStat.nullable() }))
    .output(noteWriteResultSchema)
    .mutation(async ({ input }) => {
      const target = requireNotePath(input.path)
      const actual: FileStat = await statFile(target)
      const expected = input.expected ?? { mtimeMs: 0, size: 0 }
      if (
        (input.expected === null && actual.exists) ||
        actual.mtimeMs !== expected.mtimeMs ||
        actual.size !== expected.size
      )
        return { status: "conflict" as const, path: target, baseline: actual }
      await writeTextFile(target, input.content)
      const verified = await verifyWrittenText(target, input.content)
      return {
        status: "saved" as const,
        path: target,
        bytes: Buffer.byteLength(input.content, "utf8"),
        ...verified,
      }
    }),
})
