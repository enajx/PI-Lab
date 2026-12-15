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
 * place, or created it. Uncommitted changes are not shown.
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
    `--max-count=${MAX_COMMITS}`,
    "--format=%H%x1f%aI%x1f%an",
    "--",
    relPath,
  ])
  const entries: TaskActivityEntry[] = []
  // The task's title in the newest version read so far, to find it in versions
  // from before PI Lab tagged it with its id.
  let title: string | null = null
  for (const line of log.stdout.split("\n")) {
    if (line.trim() === "") continue
    const [commit = "", date = "", author = ""] = line.split("\x1f")
    const after = await versionAt(project, relPath, commit)
    const before = await versionAt(project, relPath, `${commit}^`)
    const now = findTask(after, id, title)
    if (!now) continue
    const then = findTask(before, id, now.title)
    title = then?.title ?? now.title
    const changes = compare(before, then, after, now)
    if (changes.length > 0) entries.push({ commit, date, author, changes })
  }
  return { state: "ready", entries }
}

/** The TODO file parsed at a revision; empty when the file or revision does not exist. */
async function versionAt(
  project: Project,
  relPath: string,
  revision: string,
): Promise<ParsedTaskDocument> {
  // A root commit has no parent and a commit may delete the file: both read as empty.
  const shown = await runGit(project.repoPath, ["show", `${revision}:./${relPath}`], {
    allowFailure: true,
  })
  return parseTaskDocument(shown.stdout, project, relPath)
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

/** Where a task sits: its parent task's title, or its heading path. */
function placeOf(document: ParsedTaskDocument, task: ParsedTask): string {
  const parent = task.parentKey
    ? document.tasks.find((candidate) => candidate.key === task.parentKey)
    : undefined
  if (parent) return parent.title
  return task.heading ? task.heading.path.join(" / ") : ""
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
  const from = placeOf(before, then)
  const to = placeOf(after, now)
  if (from !== to) changes.push({ kind: "moved", from, to })
  const otherEdit =
    then.details !== now.details ||
    then.rq !== now.rq ||
    then.labels.join(" ") !== now.labels.join(" ") ||
    (changes.length === 0 && then.block.trim() !== now.block.trim())
  if (otherEdit) changes.push({ kind: "edited" })
  return changes
}
