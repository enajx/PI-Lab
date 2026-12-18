import {
  agentSessions,
  automationRuns,
  automations,
  type PiLabDatabase,
  projects,
  projectWorkflowRuns,
} from "@pi-lab/local-db"
import { eq, max, sql } from "drizzle-orm"

/** A project with the time of its last activity. */
export interface ProjectLastActivity {
  id: string
  name: string
  /** The latest of: last opened, its agents' last change, its workflows' and routines' last runs (ms). */
  lastActivityAt: number
}

/**
 * The last activity of every project (the tray's recent projects, Action needed's
 * stale projects): when it was last opened, when one of its agents last changed,
 * and when a project workflow or routine of it last ran.
 */
export function projectLastActivity(db: PiLabDatabase): ProjectLastActivity[] {
  const recentAgents = db
    .select({
      projectId: agentSessions.projectId,
      at: max(agentSessions.updatedAt).as("agent_at"),
    })
    .from(agentSessions)
    .groupBy(agentSessions.projectId)
    .as("recent_agents")
  const recentWorkflows = db
    .select({
      projectId: projectWorkflowRuns.projectId,
      at: max(projectWorkflowRuns.lastCheckedAt).as("workflow_at"),
    })
    .from(projectWorkflowRuns)
    .groupBy(projectWorkflowRuns.projectId)
    .as("recent_workflows")
  const recentRoutines = db
    .select({
      projectId: automations.projectId,
      at: sql<
        number | null
      >`max(coalesce(${automationRuns.completedAt}, ${automationRuns.launchedAt}))`.as(
        "routine_at",
      ),
    })
    .from(automationRuns)
    .innerJoin(automations, eq(automationRuns.automationId, automations.id))
    .groupBy(automations.projectId)
    .as("recent_routines")
  return db
    .select({
      id: projects.id,
      name: projects.name,
      opened: projects.lastOpenedAt,
      agent: recentAgents.at,
      workflow: recentWorkflows.at,
      routine: recentRoutines.at,
    })
    .from(projects)
    .leftJoin(recentAgents, eq(projects.id, recentAgents.projectId))
    .leftJoin(recentWorkflows, eq(projects.id, recentWorkflows.projectId))
    .leftJoin(recentRoutines, eq(projects.id, recentRoutines.projectId))
    .all()
    .map((row) => ({
      id: row.id,
      name: row.name,
      lastActivityAt: Math.max(row.opened, row.agent ?? 0, row.workflow ?? 0, row.routine ?? 0),
    }))
}
