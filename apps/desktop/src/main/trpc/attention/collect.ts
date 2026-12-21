import { readFile } from "node:fs/promises"
import {
  agentSessions,
  automationRuns,
  automations,
  type PiLabDatabase,
  type Project,
  projectWorkflowRuns,
} from "@pi-lab/local-db"
import type { TerminalAgent } from "@pi-lab/shared"
import { desc, eq } from "drizzle-orm"
import {
  type AttentionItem,
  DEADLINE_WARNING_DAYS,
  STALE_AFTER_DAYS,
} from "../../../shared/attention"
import { blockedTaskKeys } from "../../../shared/blockedTasks"
import { projectLastActivity } from "../../background/projectActivity"
import { resolveInsideDir } from "../files/files"
import { countExperimentStatuses } from "../science/experiments/experiments"
import { issueSyncInfo } from "../science/tasks/issues"
import type { ScienceTask } from "../science/tasks/model"
import { cachedCheck } from "../science/tasks/specCheck"
import { listProjectTasks } from "../science/tasks/store"

const DAY_MS = 86_400_000

/** An item before its triage is looked up. */
export type UntriagedItem = Omit<AttentionItem, "triage">

/** What the collectors read besides the database. */
export interface CollectOptions {
  /** The experiments file of every project (Settings > Remote experiments), project-relative. */
  experimentsRelPath: string
  now: number
}

/** A task's identity for item keys: its `#id/`, or its title when it has none. */
function taskIdentity(task: ScienceTask): string {
  return task.id ?? `title:${task.title}`
}

function taskItem(
  task: ScienceTask,
  kind: "task-review" | "task-input" | "task-blocked" | "issue-sync",
  detail: string | null,
  fingerprint: string,
): UntriagedItem {
  return {
    key: `${kind}:${task.projectId}:${task.relPath}:${taskIdentity(task)}`,
    projectId: task.projectId,
    projectName: task.projectName,
    kind,
    title: task.title,
    detail,
    priority: task.priority,
    since: null,
    link: { to: "task", relPath: task.relPath, taskKey: task.key },
    fingerprint,
  }
}

/** TODO items waiting on the user: in review, asking questions, blocked, or with a broken issue sync. */
async function taskItems(db: PiLabDatabase, rows: Project[]): Promise<UntriagedItem[]> {
  const listing = await listProjectTasks(rows)
  const blocked = blockedTaskKeys(listing.tasks)
  const items: UntriagedItem[] = []
  for (const task of listing.tasks) {
    if (task.status === "done") continue
    if (task.status === "review") items.push(taskItem(task, "task-review", null, task.title))
    const check = cachedCheck(db, task.projectId, task)
    if (check?.state === "needs-input") {
      items.push(taskItem(task, "task-input", check.questions.join("\n"), String(check.checkedAt)))
    }
    if (blocked.has(task.key)) {
      items.push(taskItem(task, "task-blocked", task.blockedBy.join(", ") || null, task.title))
    }
    if (task.issue !== null) {
      const sync = issueSyncInfo(task.projectId, task.relPath, task.issue)
      const problem = sync.error ?? (sync.conflict ? `#${task.issue}` : null)
      if (problem !== null) {
        items.push(taskItem(task, "issue-sync", problem, `${task.issue}:${problem}`))
      }
    }
  }
  return items
}

/** Agents waiting for a permission, an answer or the user's next turn. */
function agentItems(
  db: PiLabDatabase,
  names: Map<string, string>,
  catalog: readonly TerminalAgent[],
): UntriagedItem[] {
  return db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.state, "waiting"))
    .all()
    .flatMap((session) => {
      const projectName = names.get(session.projectId)
      const reason = session.waitingReason
      if (projectName === undefined) return []
      if (reason !== "permission" && reason !== "question" && reason !== "turn-complete") return []
      return [
        {
          key: `agent-waiting:${session.sessionId}`,
          projectId: session.projectId,
          projectName,
          kind: "agent-waiting" as const,
          title: catalog.find((agent) => agent.id === session.agentId)?.label ?? session.agentId,
          detail: reason,
          priority: null,
          since: session.waitingSince,
          link: {
            to: "agent" as const,
            sessionId: session.sessionId,
            workspaceId: session.workspaceId,
            agentId: session.agentId,
            origin: session.origin,
          },
          fingerprint: `${reason}:${session.waitingSince ?? ""}`,
        },
      ]
    })
}

/** Routines whose latest run failed (a later run that did not fail clears it). */
function routineItems(db: PiLabDatabase, names: Map<string, string>): UntriagedItem[] {
  const runs = db
    .select({ run: automationRuns, automation: automations })
    .from(automationRuns)
    .innerJoin(automations, eq(automationRuns.automationId, automations.id))
    .orderBy(desc(automationRuns.scheduledFor))
    .all()
  const latest = new Map<string, (typeof runs)[number]>()
  for (const row of runs) if (!latest.has(row.automation.id)) latest.set(row.automation.id, row)
  return [...latest.values()].flatMap(({ run, automation }) => {
    const projectName = automation.projectId ? names.get(automation.projectId) : undefined
    if (run.state !== "failed" || !automation.projectId || projectName === undefined) return []
    return [
      {
        key: `routine-failed:${automation.id}`,
        projectId: automation.projectId,
        projectName,
        kind: "routine-failed" as const,
        title: automation.name,
        detail: run.error,
        priority: null,
        since: run.completedAt ?? run.createdAt,
        link: { to: "routine" as const, automationId: automation.id },
        fingerprint: run.id,
      },
    ]
  })
}

/** Project workflows (summary, fetch experiments, …) whose last run failed. */
function workflowItems(db: PiLabDatabase, names: Map<string, string>): UntriagedItem[] {
  return db
    .select()
    .from(projectWorkflowRuns)
    .all()
    .flatMap((row) => {
      const projectName = names.get(row.projectId)
      if (row.errorMessage === null || projectName === undefined) return []
      return [
        {
          key: `workflow-failed:${row.projectId}:${row.task}`,
          projectId: row.projectId,
          projectName,
          kind: "workflow-failed" as const,
          title: row.task,
          detail: row.errorMessage,
          priority: null,
          since: row.lastCheckedAt,
          link: { to: "project" as const },
          fingerprint: String(row.lastCheckedAt),
        },
      ]
    })
}

/** Projects whose experiments file lists failed runs. A missing file gives nothing. */
async function experimentItems(rows: Project[], relPath: string): Promise<UntriagedItem[]> {
  const items: UntriagedItem[] = []
  for (const project of rows) {
    const content = await readFile(resolveInsideDir(project.repoPath, relPath), "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null
        throw error
      },
    )
    if (content === null) continue
    const { failed } = countExperimentStatuses(content)
    if (failed === 0) continue
    items.push({
      key: `experiments-failed:${project.id}`,
      projectId: project.id,
      projectName: project.name,
      kind: "experiments-failed",
      title: relPath,
      detail: String(failed),
      priority: null,
      since: null,
      link: { to: "project" },
      fingerprint: String(failed),
    })
  }
  return items
}

/** Projects whose deadline (`YYYY-MM-DD`) is past or within {@link DEADLINE_WARNING_DAYS} days. */
function deadlineItems(rows: Project[], now: number): UntriagedItem[] {
  return rows.flatMap((project) => {
    const deadline = project.metadata?.deadline
    if (!deadline || !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return []
    const at = Date.parse(`${deadline}T23:59:59`)
    if (Number.isNaN(at) || at - now > DEADLINE_WARNING_DAYS * DAY_MS) return []
    return [
      {
        key: `deadline:${project.id}`,
        projectId: project.id,
        projectName: project.name,
        kind: "deadline" as const,
        title: project.name,
        detail: deadline,
        priority: null,
        since: null,
        link: { to: "project" as const },
        fingerprint: deadline,
      },
    ]
  })
}

/** Projects with no activity for {@link STALE_AFTER_DAYS} days (see {@link projectLastActivity}). */
function staleItems(db: PiLabDatabase, rows: Project[], now: number): UntriagedItem[] {
  const active = new Set(rows.map((project) => project.id))
  return projectLastActivity(db).flatMap((project) => {
    if (!active.has(project.id) || now - project.lastActivityAt < STALE_AFTER_DAYS * DAY_MS) {
      return []
    }
    return [
      {
        key: `stale:${project.id}`,
        projectId: project.id,
        projectName: project.name,
        kind: "stale" as const,
        title: project.name,
        detail: null,
        priority: null,
        since: project.lastActivityAt,
        link: { to: "project" as const },
        fingerprint: String(project.lastActivityAt),
      },
    ]
  })
}

/**
 * Everything in the given (non-archived) projects that waits on the user, in no
 * particular order. Plain code over the database and the projects' files.
 */
export async function collectAttention(
  db: PiLabDatabase,
  rows: Project[],
  catalog: readonly TerminalAgent[],
  options: CollectOptions,
): Promise<UntriagedItem[]> {
  const names = new Map(rows.map((project) => [project.id, project.name]))
  return [
    ...(await taskItems(db, rows)),
    ...agentItems(db, names, catalog),
    ...routineItems(db, names),
    ...workflowItems(db, names),
    ...(await experimentItems(rows, options.experimentsRelPath)),
    ...deadlineItems(rows, options.now),
    ...staleItems(db, rows, options.now),
  ]
}
