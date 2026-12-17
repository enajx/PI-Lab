/**
 * The task stages presented by PI Lab. `review`: an agent's work waits for the
 * user's review (`#status/review`, checkbox `[~]`).
 */
export type TaskStatus = "backlog" | "planned" | "wip" | "review" | "done"

/** A Markdown heading that owns a task in the source document. */
export interface TaskHeading {
  /** Revision-local key used when moving a task to this heading. */
  key: string
  label: string
  /** Ancestor labels from the document root through this heading. */
  path: string[]
}

/**
 * A resource of a task: a web link, a document or a file path (relative to the
 * TODO file's folder, or absolute), written as a `#resource/<target>` tag on the
 * task line (`tag`) or as an item of a "Resources:" list in its details (`list`).
 */
export interface TaskResource {
  target: string
  label: string
  style: TaskResourceStyle
}

/** How a task's resources are written in the TODO Markdown. */
export type TaskResourceStyle = "list" | "tag"

/** Exact location of a task block in the source Markdown. */
export interface TaskSourceRange {
  /** UTF-16 string offset, suitable for JavaScript string slicing. */
  start: number
  /** Exclusive UTF-16 string offset. */
  end: number
  /** One-based source line. */
  line: number
}

/** One task projected from a project's selected task Markdown file. */
export interface ScienceTask {
  /** Stable when an id exists; revision-local until the first mutation otherwise. */
  key: string
  id: string | null
  projectId: string
  projectName: string
  relPath: string
  revision: string
  title: string
  details: string
  status: TaskStatus
  priority: string | null
  labels: string[]
  owner: string | null
  /** Research question or subquestion id from `#rq/`, e.g. `RQ1` or `RQ1.2`. */
  rq: string | null
  /** Outcome of the last review from `#review/`: `approved`, `changes` (sent back), or another value. */
  review: string | null
  /** Ids of the tasks this task blocks (`#blocks/<id>`). */
  blocks: string[]
  /** Ids of the tasks that block this task (`#blocked-by/<id>`). */
  blockedBy: string[]
  /** Ids of related tasks (`#related/<id>`). */
  related: string[]
  /** Number of the linked GitHub issue (`#issue/<number>`), or null. */
  issue: number | null
  /** Documents, web links and files attached to the task, in the order they are written. */
  resources: TaskResource[]
  heading: TaskHeading | null
  /** Selected board column containing this task, or null when outside that depth. */
  boardHeadingKey: string | null
  /** Key of the task this one is a sub-task of, or null for a top-level task. */
  parentKey: string | null
  source: TaskSourceRange
}

/** Discovery result for one project's task Markdown source. */
export interface TaskSource {
  projectId: string
  projectName: string
  state: "ready" | "missing" | "ambiguous" | "error"
  relPath: string | null
  /** Full path of the task file in the project's main checkout, or null when none is selected. */
  path: string | null
  candidates: string[]
  revision: string | null
  /** Every document heading, including sections that currently contain no tasks. */
  headings: TaskHeading[]
  /** Headings at the single deterministic depth used for the heading board. */
  boardHeadings: TaskHeading[]
  error?: string
}

/** Aggregate response for the Tasks screen. */
export interface TaskListing {
  sources: TaskSource[]
  tasks: ScienceTask[]
}

/** Public selector accepted by task mutations. */
export type TaskSelector =
  | { id: string }
  | { key: string }
  | {
      /** Revision-local source offset for a task that does not yet have an id. */
      sourceStart: number
    }
