import {
  sessionOfTask,
  type TaskRecord,
  type TaskSessionInfo,
} from "../../../../../science/components/ScienceTasks/TasksWorkspace"

/** Where a task stands in the grouped TODOs view. */
export type TodoRowStatus = "waiting" | "working" | "review" | "todo" | "done"

/** The status groups, in the order they are shown, with their English names. */
export const STATUS_GROUPS: Array<{ status: TodoRowStatus; label: string }> = [
  { status: "waiting", label: "Waiting for input" },
  { status: "working", label: "Working" },
  { status: "review", label: "In review" },
  { status: "todo", label: "To do" },
  { status: "done", label: "Done" },
]

/** The workspace fields the worktree groups need (`workspaces.list`). */
export interface TodoWorkspace {
  id: string
  kind: string
  branch: string
}

/** One row: a task, the newest agent session started for it, and its status. */
export interface TodoRow {
  task: TaskRecord
  session: TaskSessionInfo | null
  status: TodoRowStatus
  /** The agent waits for the user, or the task waits for review. */
  attention: boolean
}

/** A worktree group: the session's workspace, or the tasks with no agent session. */
export interface WorktreeGroup {
  key: string
  /** Null for the tasks with no agent session. */
  workspace: TodoWorkspace | null
  /** A session's workspace that no longer exists. */
  removed: boolean
  current: boolean
  rows: TodoRow[]
}

/**
 * The status of a task in the grouped view: done and in review come from the
 * task; otherwise a live session waiting for the user is "waiting", a live
 * working session or a `[~]` task is "working", and the rest is "todo".
 */
export function todoRowStatus(task: TaskRecord, session: TaskSessionInfo | null): TodoRowStatus {
  if (task.status === "done") return "done"
  if (task.status === "review") return "review"
  if (session?.live && session.state === "waiting") return "waiting"
  if ((session?.live && session.state === "working") || task.status === "wip") return "working"
  return "todo"
}

/** The rows of `tasks`, in file order, each with its newest session and status. */
export function todoRows(tasks: TaskRecord[], sessions: TaskSessionInfo[]): TodoRow[] {
  return tasks.map((task) => {
    const session = sessionOfTask(sessions, task)
    const status = todoRowStatus(task, session)
    return { task, session, status, attention: status === "waiting" || status === "review" }
  })
}

/**
 * Group rows by the workspace of their newest session: the current workspace
 * first, then the others in `workspaces` order, then removed workspaces, then
 * the tasks with no agent session. Groups without rows are left out.
 */
export function worktreeGroups(
  rows: TodoRow[],
  workspaces: TodoWorkspace[],
  currentWorkspaceId: string,
): WorktreeGroup[] {
  const ordered = [
    ...workspaces.filter((workspace) => workspace.id === currentWorkspaceId),
    ...workspaces.filter((workspace) => workspace.id !== currentWorkspaceId),
  ]
  const groups: WorktreeGroup[] = ordered.map((workspace) => ({
    key: workspace.id,
    workspace,
    removed: false,
    current: workspace.id === currentWorkspaceId,
    rows: rows.filter((row) => row.session?.workspaceId === workspace.id),
  }))
  const known = new Set(workspaces.map((workspace) => workspace.id))
  groups.push({
    key: "removed",
    workspace: null,
    removed: true,
    current: false,
    rows: rows.filter((row) => row.session && !known.has(row.session.workspaceId ?? "")),
  })
  groups.push({
    key: "none",
    workspace: null,
    removed: false,
    current: false,
    rows: rows.filter((row) => !row.session),
  })
  return groups.filter((group) => group.rows.length > 0)
}
