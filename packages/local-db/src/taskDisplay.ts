/**
 * Browser-safe choices of what Tasks shows on list rows and Kanban cards (no
 * database or Node imports, so the renderer can read the list and default).
 */

/** The fields the user can show or hide on rows and cards, in the Display panel's order. */
export const TASK_CARD_FIELDS = [
  "id",
  "status",
  "priority",
  "labels",
  "subTasks",
  "pullRequest",
  "agent",
  "updated",
  "issue",
  "owner",
  "resources",
  "linkedTasks",
  "specCheck",
] as const

/** The columns of the Kanban board by status, in board order; each can be hidden in Display. */
export const TASK_BOARD_COLUMNS = [
  "columnTodo",
  "columnInProgress",
  "columnReview",
  "columnDone",
] as const

export type TaskBoardColumn = (typeof TASK_BOARD_COLUMNS)[number]

/**
 * Everything the Display panel shows or hides, saved as one list: the row and
 * card fields, then the board columns.
 */
export const TASK_DISPLAY_FIELDS = [...TASK_CARD_FIELDS, ...TASK_BOARD_COLUMNS] as const

export type TaskDisplayField = (typeof TASK_DISPLAY_FIELDS)[number]

/** A board column, not a row or card field. */
export function isTaskBoardColumn(field: TaskDisplayField): field is TaskBoardColumn {
  return (TASK_BOARD_COLUMNS as readonly string[]).includes(field)
}

/** Names of the fields and columns, as the Display panel and Settings > Tasks show them. */
export const TASK_DISPLAY_FIELD_LABELS: Readonly<Record<TaskDisplayField, string>> = {
  id: "ID",
  status: "Status",
  priority: "Priority",
  labels: "Labels",
  subTasks: "Sub-tasks",
  pullRequest: "Pull request",
  agent: "Agent",
  updated: "Updated",
  issue: "Git issue",
  owner: "Owner",
  resources: "Resources",
  linkedTasks: "Linked tasks",
  specCheck: "Spec check",
  columnTodo: "Todo",
  columnInProgress: "In Progress",
  columnReview: "Review",
  columnDone: "Done",
}

/** Shown fields for an install that never changed the setting (`taskDisplayFields` absent). */
export const DEFAULT_TASK_DISPLAY_FIELDS: readonly TaskDisplayField[] = [
  "id",
  "status",
  "priority",
  "labels",
  "subTasks",
  "pullRequest",
  "agent",
  "updated",
  "issue",
  ...TASK_BOARD_COLUMNS,
]

/**
 * The fields shown for a project: its own choice from the Display panel, else
 * the default of Settings > Tasks, else {@link DEFAULT_TASK_DISPLAY_FIELDS}.
 * `projectId` "" (All projects) gives the default. A saved list always keeps at
 * least one board column, so a list with none was saved before the columns and
 * the Git issue field existed: it gets both, shown.
 */
export function shownTaskDisplayFields(
  editor: {
    taskDisplayFields?: TaskDisplayField[]
    taskDisplayFieldsByProject?: Record<string, TaskDisplayField[]>
  },
  projectId: string,
): readonly TaskDisplayField[] {
  const own = projectId ? editor.taskDisplayFieldsByProject?.[projectId] : undefined
  const saved = own ?? editor.taskDisplayFields ?? DEFAULT_TASK_DISPLAY_FIELDS
  if (saved.some(isTaskBoardColumn)) return saved
  return [...saved, "issue", ...TASK_BOARD_COLUMNS]
}
