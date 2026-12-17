/**
 * Browser-safe choices of what Tasks shows on list rows and Kanban cards (no
 * database or Node imports, so the renderer can read the list and default).
 */

/** The fields the user can show or hide on rows and cards, in the Display panel's order. */
export const TASK_DISPLAY_FIELDS = [
  "id",
  "status",
  "priority",
  "labels",
  "subTasks",
  "pullRequest",
  "agent",
  "updated",
  "owner",
  "resources",
  "linkedTasks",
  "specCheck",
] as const

export type TaskDisplayField = (typeof TASK_DISPLAY_FIELDS)[number]

/** Names of the fields, as the Display panel and Settings > Tasks show them. */
export const TASK_DISPLAY_FIELD_LABELS: Readonly<Record<TaskDisplayField, string>> = {
  id: "ID",
  status: "Status",
  priority: "Priority",
  labels: "Labels",
  subTasks: "Sub-tasks",
  pullRequest: "Pull request",
  agent: "Agent",
  updated: "Updated",
  owner: "Owner",
  resources: "Resources",
  linkedTasks: "Linked tasks",
  specCheck: "Spec check",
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
]

/**
 * The fields shown for a project: its own choice from the Display panel, else
 * the default of Settings > Tasks, else {@link DEFAULT_TASK_DISPLAY_FIELDS}.
 * `projectId` "" (All projects) gives the default.
 */
export function shownTaskDisplayFields(
  editor: {
    taskDisplayFields?: TaskDisplayField[]
    taskDisplayFieldsByProject?: Record<string, TaskDisplayField[]>
  },
  projectId: string,
): readonly TaskDisplayField[] {
  const own = projectId ? editor.taskDisplayFieldsByProject?.[projectId] : undefined
  return own ?? editor.taskDisplayFields ?? DEFAULT_TASK_DISPLAY_FIELDS
}
