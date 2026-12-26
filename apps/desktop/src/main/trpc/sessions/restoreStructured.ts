import { agentSessions, getSettingsOrDefaults, projects, workspaces } from "@pi-lab/local-db"
import { getAgent } from "@pi-lab/shared"
import { and, eq, isNull, like, ne } from "drizzle-orm"
import type { AppContext } from "../context"
import { workspaceWorkingDir } from "../workspaces"
import { structuredLaunch } from "./structuredLaunch"

/** Resume in the original workspace and account. Do not fall back to a new conversation. */
export async function restoreStructured(ctx: AppContext): Promise<void> {
  const service = ctx.structured
  if (!service) return
  const rows = ctx.db
    .select()
    .from(agentSessions)
    .where(
      and(
        isNull(agentSessions.endReason),
        like(agentSessions.sessionId, "structured:%"),
        ne(agentSessions.state, "exited"),
      ),
    )
    .all()
  const outcomes = await Promise.allSettled(
    rows.map(async (row) => {
      const { agentId, sessionId, workspaceId, conversationId, projectId } = row
      if (
        !workspaceId ||
        !conversationId ||
        !(agentId === "codex" || agentId === "claude-code" || agentId === "gemini")
      )
        throw Error("Missing structured session information")
      const agent = getAgent(agentId, ctx.agentCatalog)
      const project = ctx.db.select().from(projects).where(eq(projects.id, projectId)).get()
      const workspace = ctx.db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get()
      if (!agent || !project || !workspace || workspace.projectId !== projectId)
        throw Error("Missing agent, project or workspace")
      const launch = await structuredLaunch(
        ctx,
        agent,
        projectId,
        workspaceWorkingDir(ctx.db, workspace),
        {},
        conversationId,
      )
      await ctx.activityMonitor.track({
        sessionId,
        projectId,
        workspaceId,
        agentId,
        origin: row.origin,
        workflowRunId: row.workflowRunId,
        turnArmed: row.turnArmed,
        cols: 80,
        rows: 24,
      })
      await service.open(sessionId, agentId, launch, {
        projectId,
        projectPath: project.repoPath,
        taskId: row.taskId,
        taskRelPath: row.taskRelPath,
        workingDir: launch.cwd,
        limitToolOutput: getSettingsOrDefaults(ctx.db).editor.limitChatToolOutput,
      })
    }),
  )
  const errors = outcomes.filter((r) => r.status === "rejected").map((r) => r.reason)
  if (errors.length) throw new AggregateError(errors, "Could not resume all structured chats")
}
