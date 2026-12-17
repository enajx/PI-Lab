import {
  TASK_PRIORITY_LEVELS,
  type TaskPriorityFormat,
  type TaskPriorityLevel,
} from "@pi-lab/local-db/editor-settings"
import type { TaskRecord, TaskResource } from "./TasksWorkspace"

/** English names of the priority levels (translated where shown). */
export const PRIORITY_LABEL: Record<TaskPriorityLevel, string> = {
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
}

/** Colour of the priority flag of each level. */
export const PRIORITY_COLOR: Record<TaskPriorityLevel, string> = {
  urgent: "text-red-500",
  high: "text-orange-500",
  medium: "text-yellow-500",
  low: "text-muted-foreground",
}

/**
 * The prompt an agent gets for a task. `todoPath` is the full path of the TODO
 * file in the main checkout, given when the agent does not work in the main
 * checkout (null names the file by its project path).
 */
export function taskPrompt(task: TaskRecord, todoPath: string | null): string {
  const details = task.details ? `\n\nDetails:\n${task.details}` : ""
  const source = todoPath
    ? `The source of truth is the TODO file in the project's main checkout: ${todoPath}. Update that file, not a copy in your checkout, and keep that task's status current as work progresses.`
    : `The source of truth is ${task.relPath}. Keep that task's status current as work progresses.`
  return `Work on this task in ${task.projectName}:\n\n${task.title}${details}\n\n${source}`
}

/**
 * Read a `#priority/` value as one of the four levels: the value PI Lab writes
 * for a level, or one of the level's read values, ignoring case. Null when the
 * value matches no level (it is then shown as plain text) or there is none.
 */
export function taskPriorityLevel(
  value: string | null,
  format: TaskPriorityFormat,
): TaskPriorityLevel | null {
  if (value === null) return null
  const wanted = value.trim().toLowerCase()
  return (
    TASK_PRIORITY_LEVELS.find((level) =>
      [format.write[level], ...format.read[level]].some(
        (candidate) => candidate.trim().toLowerCase() === wanted,
      ),
    ) ?? null
  )
}

/** The research questions of a project, as `science.tasks.researchQuestions` returns them. */
export interface ResearchQuestionIndex {
  research: {
    relPath: string
    found: boolean
    questions: Array<{ id: string; title: string; question: string }>
  }
  experiments: {
    relPath: string
    found: boolean
    subquestions: Array<{ id: string; parentId: string; parentLabel: string; text: string }>
  }
}

/**
 * Where an `#rq/` id points: `found`, `missing` (the file has no such id),
 * `no-file` (the file does not exist), or `unclassified` for `RQ0`.
 */
export type ResearchLinkStatus = "found" | "missing" | "no-file" | "unclassified"

/** One TODO's branch of the research question tree: RQ → subquestion. */
export interface ResearchBranch {
  question: { id: string; status: ResearchLinkStatus; title: string; text: string }
  subquestion: {
    id: string
    status: Exclude<ResearchLinkStatus, "unclassified">
    text: string
  } | null
}

/**
 * Resolve an `#rq/` value (`RQn` or `RQn.x`, any case) against the project's
 * research questions. Null when the value is not such an id.
 */
export function resolveResearchBranch(
  tag: string,
  index: ResearchQuestionIndex,
): ResearchBranch | null {
  const match = tag.trim().match(/^RQ(\d+)(?:\.(\d+))?$/i)
  if (!match) return null
  const questionId = `RQ${match[1]}`
  const subquestionId = match[2] === undefined ? null : `${questionId}.${match[2]}`
  const found = index.research.questions.find((question) => question.id === questionId)
  const question: ResearchBranch["question"] =
    questionId === "RQ0"
      ? { id: questionId, status: "unclassified", title: "", text: "" }
      : found
        ? { id: questionId, status: "found", title: found.title, text: found.question }
        : {
            id: questionId,
            status: index.research.found ? "missing" : "no-file",
            title: "",
            text: "",
          }
  if (subquestionId === null) return { question, subquestion: null }
  const row = index.experiments.subquestions.find((candidate) => candidate.id === subquestionId)
  return {
    question,
    subquestion: row
      ? { id: subquestionId, status: "found", text: row.text }
      : {
          id: subquestionId,
          status: index.experiments.found ? "missing" : "no-file",
          text: "",
        },
  }
}

/** A link or file path found in a task's details. */
export interface TaskArtifact {
  kind: "link" | "document" | "image" | "file"
  label: string
  /** The link or path as written. */
  target: string
  /** Path relative to the project root for a file inside the project, else null. */
  projectPath: string | null
}

const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i
const DOCUMENT = /\.(md|markdown|qmd|pdf|tex|txt|rst|html?|docx?|odt|ipynb)$/i
const MARKDOWN_LINK = /(!?)\[([^\]]*)\]\((<[^>]*>|[^)\s]*)(?:\s+"[^"]*")?\)/g
const URL = /\bhttps?:\/\/[^\s<>()[\]`]+/g
const CODE_PATH = /`([^`\s]+\.[A-Za-z0-9]{1,8})`/g
const BARE_PATH =
  /(?<![\w/.~-])((?:\.{1,2}\/|\/|~\/)?[\w.-]+(?:\/[\w.-]+)+\.[A-Za-z0-9]{1,8})(?![\w/])/g

/**
 * Find the artifacts of a task's details, in the order they are written, each
 * target once: Markdown links and images, web links, file paths in backticks,
 * and paths with a folder and an extension. Relative paths are read from the
 * folder of the TODO file (`todoRelPath`).
 */
export function findArtifacts(details: string, todoRelPath: string): TaskArtifact[] {
  const found: Array<{ index: number; artifact: TaskArtifact }> = []
  let rest = details
  const take = (pattern: RegExp, build: (match: RegExpMatchArray) => TaskArtifact | null) => {
    for (const match of rest.matchAll(pattern)) {
      const artifact = build(match)
      if (artifact) found.push({ index: match.index ?? 0, artifact })
    }
    rest = rest.replace(pattern, (text) => " ".repeat(text.length))
  }
  take(MARKDOWN_LINK, (match) => {
    const target = (match[3] ?? "").replace(/^<|>$/g, "")
    if (!target || target.startsWith("#")) return null
    return artifact(target, match[2] || target, match[1] === "!", todoRelPath)
  })
  take(URL, (match) => {
    const target = (match[0] ?? "").replace(/[.,;:!?]+$/, "")
    return artifact(target, target, false, todoRelPath)
  })
  take(CODE_PATH, (match) => artifact(match[1] ?? "", match[1] ?? "", false, todoRelPath))
  take(BARE_PATH, (match) => artifact(match[1] ?? "", match[1] ?? "", false, todoRelPath))
  const seen = new Set<string>()
  return found
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.artifact)
    .filter((entry) => {
      if (seen.has(entry.target)) return false
      seen.add(entry.target)
      return true
    })
}

function artifact(
  target: string,
  label: string,
  embedded: boolean,
  todoRelPath: string,
): TaskArtifact {
  const web = /^[a-z][a-z0-9+.-]*:/i.test(target)
  const path = target.split(/[?#]/, 1)[0] ?? target
  const kind: TaskArtifact["kind"] =
    embedded || IMAGE.test(path)
      ? "image"
      : DOCUMENT.test(path)
        ? "document"
        : web
          ? "link"
          : "file"
  return {
    kind,
    label,
    target,
    projectPath: web ? null : projectRelative(todoRelPath, target),
  }
}

/** A path written in the TODO file, as a path from the project root; null outside the project. */
function projectRelative(todoRelPath: string, target: string): string | null {
  if (target.startsWith("/") || target.startsWith("~")) return null
  const parts = todoRelPath.split("/").slice(0, -1)
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") {
      if (parts.length === 0) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.join("/")
}

/** A task named by a link tag: found in the same TODO file, or null when no task has the id. */
export interface LinkedTask {
  id: string
  task: TaskRecord | null
}

/** A task's links to other tasks of its TODO file, from its own tags and theirs. */
export interface TaskLinks {
  blocks: LinkedTask[]
  blockedBy: LinkedTask[]
  related: LinkedTask[]
}

/**
 * The links of `task` among `tasks`. Links are read in both directions: a task
 * with `#blocks/<id>` blocks that task, which is then blocked by it even without
 * its own `#blocked-by/` tag; `#related/` links both ways. Ids are looked up in
 * the task's own TODO file.
 */
export function taskLinks(task: TaskRecord, tasks: TaskRecord[]): TaskLinks {
  const sameFile = tasks.filter(
    (other) => other.projectId === task.projectId && other.relPath === task.relPath,
  )
  const byId = (id: string) => sameFile.find((other) => other.id === id) ?? null
  const pointingHere = (tags: (other: TaskRecord) => string[]) =>
    task.id === null
      ? []
      : sameFile.filter((other) => other.key !== task.key && tags(other).includes(task.id ?? ""))
  const collect = (own: string[], inverse: TaskRecord[]): LinkedTask[] => {
    const links: LinkedTask[] = []
    for (const id of own) {
      if (!links.some((link) => link.id === id)) links.push({ id, task: byId(id) })
    }
    for (const other of inverse) {
      const id = other.id ?? other.key
      if (!links.some((link) => link.id === id)) links.push({ id, task: other })
    }
    return links
  }
  return {
    blocks: collect(
      task.blocks,
      pointingHere((other) => other.blockedBy),
    ),
    blockedBy: collect(
      task.blockedBy,
      pointingHere((other) => other.blocks),
    ),
    related: collect(
      task.related,
      pointingHere((other) => other.related),
    ),
  }
}

/**
 * Keys of the tasks that are blocked: not done, with a blocker in the same TODO
 * file that is not done. An id that no task has does not block.
 */
export function blockedTaskKeys(tasks: TaskRecord[]): Set<string> {
  const files = new Map<string, TaskRecord[]>()
  for (const task of tasks) {
    const file = `${task.projectId}\u0000${task.relPath}`
    files.set(file, [...(files.get(file) ?? []), task])
  }
  const blocked = new Set<string>()
  for (const fileTasks of files.values()) {
    const byId = new Map<string, TaskRecord>()
    for (const task of fileTasks) if (task.id && !byId.has(task.id)) byId.set(task.id, task)
    const open = (id: string) => {
      const blocker = byId.get(id)
      return blocker !== undefined && blocker.status !== "done"
    }
    for (const task of fileTasks) {
      if (task.blockedBy.some(open)) blocked.add(task.key)
      if (task.status !== "done") {
        for (const id of task.blocks) {
          const target = byId.get(id)
          if (target && target.status !== "done") blocked.add(target.key)
        }
      }
    }
    for (const task of fileTasks) if (task.status === "done") blocked.delete(task.key)
  }
  return blocked
}

/** A task resource as a chip: a Zotero item without a label is named by its item key. */
export function resourceArtifact(resource: TaskResource, todoRelPath: string): TaskArtifact {
  const zotero = resource.target.match(/^zotero:\/\/select\/.*\/items\/([A-Za-z0-9]+)$/)
  const label =
    zotero && resource.label === resource.target ? `Zotero item ${zotero[1]}` : resource.label
  return artifact(resource.target, label, false, todoRelPath)
}

/** The connected library, as `science.library.getStatus` returns it. */
export interface LibraryStatusInfo {
  connected: boolean
  kind?: "zotero" | "folder"
  libraryType?: "user" | "group"
  libraryId?: string
  folderPath?: string
}

/**
 * What a task links for a library item: a `zotero://select/...` link that opens
 * the item in Zotero, or the full path of a folder library's file.
 */
export function libraryItemTarget(status: LibraryStatusInfo, itemId: string): string {
  if (status.kind === "folder") {
    if (!status.folderPath) throw new Error("The folder library has no folder path")
    return `${status.folderPath.replace(/\/+$/, "")}/${itemId}`
  }
  if (status.libraryType === "group") {
    return `zotero://select/groups/${status.libraryId}/items/${itemId}`
  }
  return `zotero://select/library/items/${itemId}`
}
