import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { Project } from "@pi-lab/local-db"
import { isGitRepo, runGit } from "../../../git"
import { type ParsedTask, type ParsedTaskDocument, parseTaskDocument } from "./markdown"
import type { TaskStatus } from "./model"

/** One change a commit made to a task. */
export type TaskChange =
  | { kind: "created" }
  | { kind: "status"; from: TaskStatus; to: TaskStatus }
  | { kind: "title" | "priority" | "owner"; from: string | null; to: string | null }
  /** The heading path, or the parent task's title for a sub-task. */
  | { kind: "moved"; from: string; to: string }
  /** Details, labels, research question or other text of the task's block. */
  | { kind: "edited" }

/** A commit that changed the task. */
export interface TaskActivityEntry {
  commit: string
  /** Author date, ISO 8601. */
  date: string
  author: string
  changes: TaskChange[]
}

/** A task's activity, newest first; `not-git` when the project has no git history. */
export interface TaskActivity {
  state: "ready" | "not-git"
  entries: TaskActivityEntry[]
}

/** How many of the TODO file's latest commits are read. */
const MAX_COMMITS = 50

/**
 * What happened to the task with `id`, from the git history of the TODO file in
 * the project's main checkout: each commit that changed the task's block, its
 * place, or created it, back to the commit that created it. Merge commits are
 * left out (their branch's commits show the change). Uncommitted changes are not
 * shown.
 */
export async function readTaskActivity(
  project: Project,
  relPath: string,
  id: string,
): Promise<TaskActivity> {
  const repo = project.repoPath
  if (!(await isGitRepo(repo))) return { state: "not-git", entries: [] }
  const hasCommits = await runGit(repo, ["rev-parse", "--verify", "--quiet", "HEAD"], {
    allowFailure: true,
  })
  if (hasCommits.stdout.trim() === "") return { state: "ready", entries: [] }
  const log = await runGit(repo, [
    "log",
    "--no-merges",
    `--max-count=${MAX_COMMITS}`,
    "--format=%H%x1f%P%x1f%aI%x1f%an",
    "--",
    relPath,
  ])
  const versions = new Map<string, ParsedTaskDocument>()
  const versionAt = async (commit: string): Promise<ParsedTaskDocument> => {
    const known = versions.get(commit)
    if (known) return known
    const parsed = parseTaskDocument(await fileAt(repo, relPath, commit), project, relPath)
    versions.set(commit, parsed)
    return parsed
  }
  // The task's title in the newest version read so far (first the working file),
  // to find it in versions from before PI Lab tagged it with its id.
  const working = parseTaskDocument(await readFile(join(repo, relPath), "utf8"), project, relPath)
  let title: string | null = working.tasks.find((task) => task.id === id)?.title ?? null
  const entries: TaskActivityEntry[] = []
  for (const line of log.stdout.split("\n")) {
    if (line.trim() === "") continue
    const [commit = "", parents = "", date = "", author = ""] = line.split("\x1f")
    const after = await versionAt(commit)
    const now = findTask(after, id, title)
    if (!now) continue
    const before = await versionAt(parents.split(" ")[0] ?? "")
    const then = findTask(before, id, now.title)
    title = then?.title ?? now.title
    const changes = compare(before, then, after, now)
    if (changes.length > 0) entries.push({ commit, date, author, changes })
    // Older commits are about an older task that had the same title.
    if (!then) break
  }
  return { state: "ready", entries }
}

/** The TODO file's text at a commit; empty for no commit (a root's parent) or no file. */
async function fileAt(repo: string, relPath: string, commit: string): Promise<string> {
  if (commit === "") return ""
  const listed = await runGit(repo, ["ls-tree", "--name-only", commit, "--", relPath])
  if (listed.stdout.trim() === "") return ""
  return (await runGit(repo, ["show", `${commit}:./${relPath}`])).stdout
}

/**
 * The task in a version: by id, else (before PI Lab tagged it) the one untagged
 * task with the same title.
 */
function findTask(
  document: ParsedTaskDocument,
  id: string,
  title: string | null,
): ParsedTask | null {
  const tagged = document.tasks.find((task) => task.id === id)
  if (tagged) return tagged
  if (title === null) return null
  const untagged = document.tasks.filter((task) => task.id === null && task.title === title)
  return untagged.length === 1 ? (untagged[0] ?? null) : null
}

/**
 * Where a task sits: under a parent task (named by its id, else its title) or
 * under a heading path. `label` is what the activity shows.
 */
function placeOf(document: ParsedTaskDocument, task: ParsedTask): { key: string; label: string } {
  const parent = task.parentKey
    ? document.tasks.find((candidate) => candidate.key === task.parentKey)
    : undefined
  if (parent) return { key: `task:${parent.id ?? parent.title}`, label: parent.title }
  const path = task.heading ? task.heading.path.join(" / ") : ""
  return { key: `heading:${path}`, label: path }
}

/** Whether a place still exists in a version (a renamed heading or parent does not). */
function placeExists(document: ParsedTaskDocument, key: string): boolean {
  if (key === "heading:") return true
  return (
    document.headings.some((heading) => `heading:${heading.path.join(" / ")}` === key) ||
    document.tasks.some((task) => `task:${task.id ?? task.title}` === key)
  )
}

/** What changed from the task in `before` (null: not there yet) to the task in `after`. */
function compare(
  before: ParsedTaskDocument,
  then: ParsedTask | null,
  after: ParsedTaskDocument,
  now: ParsedTask,
): TaskChange[] {
  if (!then) return [{ kind: "created" }]
  const changes: TaskChange[] = []
  if (then.status !== now.status)
    changes.push({ kind: "status", from: then.status, to: now.status })
  if (then.title !== now.title) changes.push({ kind: "title", from: then.title, to: now.title })
  if (then.priority !== now.priority) {
    changes.push({ kind: "priority", from: then.priority, to: now.priority })
  }
  if (then.owner !== now.owner) changes.push({ kind: "owner", from: then.owner, to: now.owner })
  // A heading or parent that was renamed is not a move.
  const from = placeOf(before, then)
  const to = placeOf(after, now)
  if (from.key !== to.key && placeExists(after, from.key)) {
    changes.push({ kind: "moved", from: from.label, to: to.label })
  }
  const otherEdit =
    then.details !== now.details ||
    then.rq !== now.rq ||
    then.labels.join(" ") !== now.labels.join(" ") ||
    (changes.length === 0 && then.block.trim() !== now.block.trim())
  if (otherEdit) changes.push({ kind: "edited" })
  return changes
}
