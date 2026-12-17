import type { TaskRecord, TaskSessionInfo, TaskStatus } from "./TasksWorkspace"

/** A running agent session of a project, from the live status stream (`sessions.onStatus`). */
export interface RunningAgent {
  sessionId: string
  projectId: string
  agentId: string
  state: "working" | "waiting"
}

/** The running agent linked to a task, and whether it works or waits. */
export interface TaskRunningAgent {
  sessionId: string
  agentId: string
  state: "working" | "waiting"
  /** The newest task session (`sessions.taskSessions`) when the link is the session's own, else null. */
  session: TaskSessionInfo | null
}

/**
 * Tasks seen [~] while an agent of their project ran. `statuses` holds the
 * last seen status of each task (by {@link taskIdentity} and by title), so the
 * next listing can tell which tasks just turned [~].
 */
export interface AutoLinkState {
  statuses: Map<string, TaskStatus>
  /** Task identity (and title identity) → id of the running session it is linked to. */
  links: Map<string, string>
}

/** A task's name across listings: its id when it has one, else its title, in its TODO file. */
export function taskIdentity(task: Pick<TaskRecord, "projectId" | "relPath" | "id" | "title">) {
  return `${task.projectId}\u0000${task.relPath}\u0000${task.id ? `id:${task.id}` : `title:${task.title}`}`
}

function titleIdentity(task: Pick<TaskRecord, "projectId" | "relPath" | "title">): string {
  return `${task.projectId}\u0000${task.relPath}\u0000title:${task.title}`
}

/** Whether the task's checkbox is `[~]` (WIP or waiting for review). */
export function inProgress(status: TaskStatus): boolean {
  return status === "wip" || status === "review"
}

/**
 * The next auto links from a new listing: a task that turns [~] while an agent
 * of its project works is linked to that agent; the link holds (also while the
 * agent waits) until the task leaves [~] or that agent stops. A task already [~] when
 * first seen is not linked. `previous` is null for the first listing.
 */
export function nextAutoLinks(
  previous: AutoLinkState | null,
  tasks: TaskRecord[],
  running: RunningAgent[],
): AutoLinkState {
  const statuses = new Map<string, TaskStatus>()
  const links = new Map<string, string>()
  for (const task of tasks) {
    const identity = taskIdentity(task)
    statuses.set(identity, task.status)
    statuses.set(titleIdentity(task), task.status)
    if (!inProgress(task.status)) continue
    // Also by title: an untagged [~] task may get its id while it stays [~].
    const linked = previous?.links.get(identity) ?? previous?.links.get(titleIdentity(task))
    if (linked && running.some((agent) => agent.sessionId === linked)) {
      links.set(identity, linked)
      links.set(titleIdentity(task), linked)
      continue
    }
    const before =
      previous?.statuses.get(identity) ?? previous?.statuses.get(titleIdentity(task)) ?? null
    if (before === null || inProgress(before)) continue
    const agent = running.find(
      (candidate) => candidate.projectId === task.projectId && candidate.state === "working",
    )
    if (agent) {
      links.set(identity, agent.sessionId)
      links.set(titleIdentity(task), agent.sessionId)
    }
  }
  return { statuses, links }
}

/**
 * The running agent of a task: its newest task session while it runs, else the
 * running agent it was linked to when it turned [~] (`autoLinks`), or null.
 */
export function runningAgentOf(
  task: TaskRecord,
  session: TaskSessionInfo | null,
  running: RunningAgent[],
  autoLinks: ReadonlyMap<string, string>,
): TaskRunningAgent | null {
  if (session?.live) {
    return {
      sessionId: session.sessionId,
      agentId: session.agentId,
      state: session.state === "working" ? "working" : "waiting",
      session,
    }
  }
  const linked = autoLinks.get(taskIdentity(task))
  const agent = linked ? running.find((candidate) => candidate.sessionId === linked) : undefined
  return agent ? { ...agent, session: null } : null
}

/** The auto links kept across visits of the Tasks view, while the app runs. */
let kept: AutoLinkState | null = null

/** Read the next auto links from a listing and keep them for the next one. */
export function updateAutoLinks(tasks: TaskRecord[], running: RunningAgent[]): AutoLinkState {
  kept = nextAutoLinks(kept, tasks, running)
  return kept
}

/** Forget the kept auto links (tests). */
export function resetAutoLinksForTest(): void {
  kept = null
}
