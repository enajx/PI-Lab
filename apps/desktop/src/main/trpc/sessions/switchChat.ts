import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import {
  type AgentSession,
  agentSessions,
  getSettingsOrDefaults,
  projects,
  workspaces,
} from "@pi-lab/local-db"
import { DaemonError } from "@pi-lab/pty-daemon"
import { buildLaunchArgv, getAgent, isPiAgent } from "@pi-lab/shared"
import { and, eq, ne } from "drizzle-orm"
import { spawnWithChatSearch } from "../../../server/agentChatSearch"
import { isStructuredSession } from "../../activity/monitor"
import { recordLaunch } from "../../agents/conversations"
import { isStructuredAgent } from "../../chat/structured/open"
import type { Controls } from "../../chat/structured/protocol"
import { isGitRepo } from "../../git"
import { applyAuthEnvironment } from "../../setup/apiKeyEnvironment"
import { withAgentLaunchGuard } from "../agentLaunchGuard"
import type { AppContext } from "../context"
import { workspaceWorkingDir } from "../workspaces"
import { agentLaunchSetup, paperExtraDirs, restoredChoices } from "./launchSetup"
import { structuredControls, structuredLaunch } from "./structuredLaunch"

/** Carry explicit permissions across the switch. Do not inherit the catalog's bypass flags. */
function terminalChoices(
  row: AgentSession,
  current: Controls,
): NonNullable<AgentSession["launchChoices"]> {
  const model = current.model ?? row.launchChoices?.model
  const common = {
    model,
    effort: (isPiAgent(row.agentId) ? current.mode : undefined) ?? row.launchChoices?.effort,
    explicitFullAccess: current.permission === "full" || current.permission === "bypassPermissions",
  }
  if (row.agentId === "gemini") return { ...common, permissionMode: current.mode ?? "default" }
  if (row.agentId === "claude-code")
    return {
      ...common,
      permissionMode:
        current.mode === "plan"
          ? "plan"
          : current.permission === "bypassPermissions"
            ? "full"
            : current.permission === "default"
              ? "manual"
              : (current.permission ?? "default"),
    }
  return { ...common, permissionMode: current.permission ?? "default" }
}

/** Translate terminal launch options into the provider's controls on resume. */
function chatControls(row: AgentSession): Controls {
  if (isPiAgent(row.agentId)) return structuredControls(row.agentId, restoredChoices(row) ?? {})
  const { model, permissionMode: mode, sandbox } = restoredChoices(row) ?? {}
  if (row.agentId === "gemini" && (mode === "sandbox" || mode === "full"))
    throw Error("This permission mode cannot be resumed in structured chat")
  if (row.agentId === "gemini") return { model, mode }
  if (row.agentId === "claude-code") {
    if (mode === "plan") return { model, mode: "plan" }
    if (mode && !["default", "full", "acceptEdits", "auto", "manual"].includes(mode))
      throw Error("This permission mode cannot be resumed in structured chat")
    return {
      model,
      permission: mode === "full" ? "bypassPermissions" : mode === "manual" ? "default" : mode,
    }
  }
  if (sandbox === "danger-full-access" || row.launchChoices?.approvalPolicy === "never")
    throw Error("This permission mode cannot be resumed in structured chat")
  return { model, permission: sandbox ?? mode }
}

/** Recheck the conversation immediately before closing its only live owner. */
function checkOwner(ctx: AppContext, source: AgentSession): AgentSession {
  const { agentId, conversationId, sessionId } = source
  const row = lookup(ctx, sessionId)
  if (
    !conversationId ||
    row.conversationId !== conversationId ||
    row.agentId !== agentId ||
    row.workspaceId !== source.workspaceId ||
    row.projectId !== source.projectId
  )
    throw Error("The active conversation changed while switching")
  const conflict = ctx.db
    .select()
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.agentId, agentId),
        eq(agentSessions.conversationId, conversationId),
        ne(agentSessions.sessionId, sessionId),
        ne(agentSessions.state, "exited"),
      ),
    )
    .get()
  if (conflict) throw Error("The conversation is already open in another session")

  return row
}

/** A daemon kill acknowledges the signal, so wait for confirmed exit before resuming elsewhere. */
async function stopTerminal(ctx: AppContext, source: AgentSession): Promise<void> {
  const id = source.sessionId
  const client = await ctx.getDaemonClient()
  if ((await ctx.sessionState(id)) !== "alive")
    throw Error("Terminal session is no longer available")
  const row = checkOwner(ctx, source)
  if (
    row.state !== "waiting" ||
    row.turnArmed ||
    (row.waitingReason !== "turn-complete" && row.waitingReason !== "initial-prompt")
  )
    throw Error("Switch when the agent is idle and has no pending questions")
  // The terminal may have exited since the live check. Confirm that below
  // before starting another owner, even if the daemon already removed it.
  await client.kill(id).catch((error: unknown) => {
    if (!(error instanceof DaemonError) || error.code !== "unknown-session") throw error
  })
  const until = Date.now() + 5000
  while ((await ctx.sessionState(id)) !== "gone") {
    if (Date.now() >= until)
      throw Error("Could not confirm terminal exit. No second agent was started.")
    await delay(50)
  }
}

/** Resolve again inside the project guard so two clients cannot both switch one live session. */
function lookup(ctx: AppContext, id: string): AgentSession {
  const row = ctx.db.select().from(agentSessions).where(eq(agentSessions.sessionId, id)).get()
  if (!row || row.state === "exited" || row.endReason || row.restoredSessionId)
    throw Error("The agent session is no longer running")
  const current = ctx.chat?.currentConversation(id)
  return current ? { ...row, conversationId: current } : row
}

/** Stop one idle owner, then resume the same provider conversation in the same workspace. */
export async function switchChatMode(
  ctx: AppContext,
  sessionId: string,
): Promise<{ sessionId: string }> {
  const row = lookup(ctx, sessionId)
  const project = ctx.db.select().from(projects).where(eq(projects.id, row.projectId)).get()
  if (!project) throw Error("Project no longer exists")
  return withAgentLaunchGuard({
    projectId: project.id,
    gitAvailable: await isGitRepo(project.repoPath),
    liveAgentCount: () =>
      ctx.activityMonitor.liveAgents(project.id).filter((s) => s.sessionId !== sessionId).length,
    launch: async () => {
      const source = lookup(ctx, sessionId)
      const { agentId, conversationId, workspaceId, origin, workflowRunId } = source
      const service = ctx.structured
      const fromChat = isStructuredSession(sessionId)
      const editor = getSettingsOrDefaults(ctx.db).editor
      if (!service || (!fromChat && !editor.saveAgentChats))
        throw Error("Structured chat requires chat saving on this machine")
      if (!conversationId || conversationId.startsWith("-") || !conversationId.trim())
        throw Error("No resumable conversation id")
      if (!isStructuredAgent(agentId)) throw Error("This agent cannot switch modes")
      const agent = getAgent(agentId, ctx.agentCatalog)
      if (!agent) throw Error("Unknown agent")
      const workspace = workspaceId
        ? ctx.db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get()
        : null
      if (
        source.projectId !== project.id ||
        !workspace ||
        workspace.projectId !== project.id ||
        workspace.kind === "paper"
      )
        throw Error("The original project workspace is unavailable")
      const cwd = workspaceWorkingDir(ctx.db, workspace)
      let choices = restoredChoices(source)
      let id: string
      let hooks: ReturnType<NonNullable<AppContext["chat"]>["prepareLaunch"]> = null
      if (fromChat) {
        const state = service.read(sessionId, null)
        if (state.goal?.status === "active") throw Error("Pause the active goal before switching")
        choices = terminalChoices(source, state.controls.current)
        const { agentSettings, command, auth } = await agentLaunchSetup(ctx, agent, choices.model)
        const env = applyAuthEnvironment(
          { ...(await ctx.getAgentLaunchEnvironment()), ...agent.env },
          auth,
        )
        const [, ...args] = buildLaunchArgv(agent, {
          ...agentSettings.launchDefaults[agentId],
          ...choices,
          workingDir: cwd,
          extraDirs: await paperExtraDirs(project, origin, cwd),
          conversation: { id: conversationId, resume: true },
        })
        const client = await ctx.getDaemonClient()
        checkOwner(ctx, source)
        await service.finish(sessionId, true)
        ctx.activityMonitor.structuredState(sessionId, { state: "exited" })
        hooks = ctx.chat?.prepareLaunch(agentId) ?? null
        const spawned = await spawnWithChatSearch(ctx, client, agent.id, project.id, {
          command,
          args: [...(auth.args ?? []), ...(hooks?.args ?? []), ...args],
          cwd,
          env: { ...env, ...hooks?.env },
          unsetEnv: auth.unset,
          cols: 80,
          rows: 24,
        })
        id = spawned.id
      } else {
        const launch = await structuredLaunch(
          ctx,
          agent,
          project.id,
          cwd,
          chatControls(source),
          conversationId,
        )
        ctx.chat?.assertCanStructure(sessionId, agentId, conversationId)
        await stopTerminal(ctx, source)
        await ctx.chat?.flushTerminal(sessionId, agentId, conversationId)
        id = `structured:${randomUUID()}`
        const resumed = await service.open(id, agentId, launch, {
          projectId: project.id,
          projectPath: project.repoPath,
          taskId: source.taskId,
          taskRelPath: source.taskRelPath,
          workingDir: cwd,
          limitToolOutput: editor.limitChatToolOutput,
        })
        if (resumed !== conversationId) {
          await service.finish(id, false)
          throw Error("Agent resumed a different conversation")
        }
      }
      let registered = false
      try {
        await ctx.activityMonitor.track({
          sessionId: id,
          projectId: project.id,
          workspaceId,
          agentId,
          workflowRunId,
          origin,
          turnArmed: false,
          cols: 80,
          rows: 24,
        })
        recordLaunch(ctx.db, id, {
          launchChoices: choices,
          conversationId,
          bootId: ctx.bootId,
          daemonInstance: fromChat ? ctx.daemonInstanceOf(id) : null,
        })
        if (hooks) ctx.chat?.launched(hooks.key, id, cwd)
        if (!fromChat) ctx.activityMonitor.structuredState(id, { state: "done" })
        ctx.db.transaction((tx) => {
          tx.update(agentSessions)
            .set({
              taskId: source.taskId,
              taskRelPath: source.taskRelPath,
              taskBaseCommit: source.taskBaseCommit,
            })
            .where(eq(agentSessions.sessionId, id))
            .run()
          tx.update(agentSessions)
            .set({
              state: "exited",
              endReason: "restarted",
              restoreOutcome: "resumed",
              restoredSessionId: id,
            })
            .where(eq(agentSessions.sessionId, sessionId))
            .run()
        })
        registered = true
        return { sessionId: id }
      } finally {
        if (!registered) {
          if (fromChat) await (await ctx.getDaemonClient()).kill(id)
          else await service.finish(id, false)
        }
      }
    },
  })
}
