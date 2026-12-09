import { type AgentSession, agentSessions, projects, workspaces } from "@pi-lab/local-db"
import type { DaemonClient } from "@pi-lab/pty-daemon"
import { buildLaunchArgv, getAgent, launchesWithConversationId } from "@pi-lab/shared"
import { eq } from "drizzle-orm"
import type { z } from "zod"
import type { resumeSessionResultSchema } from "../../../shared/clientApi"
import { recordConversation } from "../../agents/conversations"
import { isGitRepo } from "../../git"
import { applyAuthEnvironment } from "../../setup/apiKeyEnvironment"
import { withAgentLaunchGuard } from "../agentLaunchGuard"
import type { AppContext } from "../context"
import { workspaceWorkingDir } from "../workspaces"
import { agentLaunchSetup, paperExtraDirs } from "./launchSetup"

export type ResumeSessionResult = z.infer<typeof resumeSessionResultSchema>

/** How long a resumed agent must keep running before its resume counts as done. */
const RESUME_CHECK_MS = 3_000
const RESUME_POLL_MS = 100

/** Resumes in progress, by conversation id: a second request gets the first one's result. */
const resuming = new Map<string, Promise<ResumeSessionResult>>()

/**
 * Start an agent tab's conversation again after its PTY session `sessionId` is
 * gone (daemon gone, crash, reboot, PI Lab's own Quit): `claude --resume <id>`
 * in the session's workspace folder, from the same view. Nothing is resumed
 * (`none`) when the user closed the session, the agent exited by itself, or
 * PI Lab never knew its conversation id (Codex, Gemini). When any session of
 * the conversation still runs in a daemon the server knows (`isSessionAlive`),
 * that session is returned (`running`) and nothing starts, so a conversation
 * never has two processes. A resumed agent that stops within
 * {@link RESUME_CHECK_MS} is `failed`, with what it printed.
 */
export async function resumeAgentSession(
  ctx: AppContext,
  input: { sessionId: string; cols: number; rows: number },
): Promise<ResumeSessionResult> {
  const previous = ctx.db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.sessionId, input.sessionId))
    .get()
  const conversationId = previous?.conversationId
  if (!previous || !conversationId) return { outcome: "none" }
  if (previous.endReason === "closed" || previous.endReason === "exited") return { outcome: "none" }
  const pending = resuming.get(conversationId)
  if (pending) return pending
  const started = resumeConversation(ctx, previous, conversationId, input).finally(() => {
    resuming.delete(conversationId)
  })
  resuming.set(conversationId, started)
  return started
}

async function resumeConversation(
  ctx: AppContext,
  previous: AgentSession,
  conversationId: string,
  size: { cols: number; rows: number },
): Promise<ResumeSessionResult> {
  const sessions = ctx.db
    .select({ sessionId: agentSessions.sessionId })
    .from(agentSessions)
    .where(eq(agentSessions.conversationId, conversationId))
    .all()
  // The original, or a session that resumed it earlier.
  for (const { sessionId } of sessions) {
    if (await ctx.isSessionAlive(sessionId)) return { outcome: "running", sessionId }
  }

  const agent = getAgent(previous.agentId, ctx.agentCatalog)
  const project = ctx.db.select().from(projects).where(eq(projects.id, previous.projectId)).get()
  const workspace = previous.workspaceId
    ? ctx.db.select().from(workspaces).where(eq(workspaces.id, previous.workspaceId)).get()
    : undefined
  if (!agent || !launchesWithConversationId(agent.id) || !project || !workspace) {
    return { outcome: "none" }
  }
  const kind = workspace.kind
  if (kind === "paper") return { outcome: "none" }
  const { agentSettings, command, auth } = await agentLaunchSetup(ctx, agent)

  // Launches of one project run one after another, so the guard covers only the
  // spawn; the wait for an early stop runs outside it, side by side for many tabs.
  const spawned = await withAgentLaunchGuard({
    projectId: project.id,
    gitAvailable: await isGitRepo(project.repoPath),
    liveAgentCount: () => ctx.activityMonitor.liveAgentCount(project.id),
    launch: async (): Promise<{ client: DaemonClient; sessionId: string }> => {
      const dir = workspaceWorkingDir(ctx.db, workspace)
      const extraDirs = await paperExtraDirs(project, previous.origin, dir)
      const [, ...args] = buildLaunchArgv(agent, {
        ...agentSettings.launchDefaults[agent.id],
        workingDir: dir,
        extraDirs,
        conversation: { id: conversationId, resume: true },
      })
      const client = await ctx.getDaemonClient()
      const launchEnvironment = await ctx.getAgentLaunchEnvironment()
      const session = await client.spawn({
        command,
        args,
        cwd: dir,
        env: applyAuthEnvironment({ ...launchEnvironment, ...agent.env }, auth),
        unsetEnv: auth.unset,
        cols: size.cols,
        rows: size.rows,
      })
      await ctx.activityMonitor.track({
        sessionId: session.id,
        projectId: project.id,
        workspaceId: workspace.id,
        agentId: agent.id,
        workflowRunId: null,
        origin: previous.origin,
        turnArmed: false,
        cols: size.cols,
        rows: size.rows,
      })
      recordConversation(ctx.db, session.id, conversationId)
      ctx.db
        .update(workspaces)
        .set({ lastActiveAt: Date.now() })
        .where(eq(workspaces.id, workspace.id))
        .run()
      return { client, sessionId: session.id }
    },
  })

  const output = await outputIfStoppedEarly(spawned.client, spawned.sessionId)
  if (output !== null) return { outcome: "failed", output }
  return { outcome: "resumed", sessionId: spawned.sessionId, workspaceId: workspace.id, kind }
}

/**
 * Wait {@link RESUME_CHECK_MS} for the resumed agent: null while it runs, or
 * its screen text when it stopped (the daemon keeps an exited session's screen
 * for a few seconds).
 */
async function outputIfStoppedEarly(
  client: DaemonClient,
  sessionId: string,
): Promise<string | null> {
  const deadline = Date.now() + RESUME_CHECK_MS
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, RESUME_POLL_MS))
    const session = (await client.list()).find((entry) => entry.id === sessionId)
    if (!session) return ""
    if (!session.alive) return (await client.screenText(sessionId)).text.trim()
  }
  return null
}
