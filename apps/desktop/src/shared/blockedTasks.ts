import type { TaskStatus } from "../main/trpc/science/tasks/model"

/** The fields of a task that decide whether it is blocked. */
export interface BlockableTask {
  key: string
  id: string | null
  projectId: string
  relPath: string
  status: TaskStatus
  blocks: readonly string[]
  blockedBy: readonly string[]
}

/**
 * Keys of the tasks that are blocked: not done, with a blocker in the same TODO
 * file that is not done. An id that no task has does not block.
 */
export function blockedTaskKeys(tasks: readonly BlockableTask[]): Set<string> {
  const files = new Map<string, BlockableTask[]>()
  for (const task of tasks) {
    const file = `${task.projectId}\u0000${task.relPath}`
    files.set(file, [...(files.get(file) ?? []), task])
  }
  const blocked = new Set<string>()
  for (const fileTasks of files.values()) {
    const byId = new Map<string, BlockableTask>()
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
