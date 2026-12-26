import { homedir } from "node:os"
import { join } from "node:path"
import {
  type AgentRestoreOutcome,
  type AgentSession,
  agentSessions,
  type PiLabDatabase,
  projects,
  workspaces,
} from "@pi-lab/local-db"
import type { DaemonApi } from "@pi-lab/pty-daemon"
import {
  buildLaunchArgv,
  getAgent,
  isPiAgent,
  launchesWithConversationId,
  newConversationId,
} from "@pi-lab/shared"
import { and, eq, isNull, notLike, or } from "drizzle-orm"
import type { z } from "zod"
import { spawnWithChatSearch } from "../../../server/agentChatSearch"
import type { restoredSessionSchema } from "../../../shared/clientApi"
import { isStructuredSession } from "../../activity/monitor"
import {
  claudeConversationExists,
  recordLaunch,
  withConversation,
} from "../../agents/conversations"
import { opencodeDatabasePath, opencodeSessionExists } from "../../chat/opencodeTranscript"
import { isGitRepo } from "../../git"
import { applyAuthEnvironment } from "../../setup/apiKeyEnvironment"
import { withAgentLaunchGuard } from "../agentLaunchGuard"
import type { AppContext } from "../context"
import { workspaceWorkingDir } from "../workspaces"
import { agentLaunchSetup, paperExtraDirs, restoredChoices } from "./launchSetup"
import { recordSessionTask } from "./taskSessions"

export type RestoredSession = z.infer<typeof restoredSessionSchema>

/** How long a restarted agent must keep running before its restart counts as done. */
const RESTART_CHECK_MS = 3_000
const RESTART_POLL_MS = 100

/**
 * Agents started again at server start, after their process went away with a
 * restart. Which ones: every agent session (not a workflow's) whose restart is
 * not recorded yet, and that
 * - was running right before this start and is not in the daemon any more
 *   (`gone`: daemon gone, crash, or a reboot while the server ran), or
 * - ended by a signal in an earlier boot (no end reason, another boot id): the
 *   system stopped it at a Mac restart or shutdown.
 * Never: one the user closed, that exited by itself, that the user's Quit
 * stopped, or that a signal ended in this boot (recorded `killed` here).
 * Claude Code resumes its conversation (`claude --resume <id>`) when Claude
 * saved it, else starts fresh with the same id; agents without a known id
 * (Codex, Gemini) start fresh. Same folder and view. Each is restarted once;
 * a tab finds the result with {@link AgentRestarts.outcome}.
 */
export class AgentRestarts {
  readonly #pending = new Map<string, Promise<void>>()

  /** The server start pass, after reconcile. Finds its candidates before it first waits. */
  restartAll(ctx: AppContext): Promise<void> {
    const bootId = ctx.bootId
    ctx.db
      .update(agentSessions)
      .set({ endReason: "killed" })
      .where(
        and(
          notLike(agentSessions.sessionId, "structured:%"),
          isNull(agentSessions.endReason),
          eq(agentSessions.state, "exited"),
          bootId === null
            ? undefined
            : or(isNull(agentSessions.bootId), eq(agentSessions.bootId, bootId)),
        ),
      )
      .run()
    const candidates = ctx.db
      .select()
      .from(agentSessions)
      .where(
        and(
          notLike(agentSessions.sessionId, "structured:%"),
          isNull(agentSessions.restoreOutcome),
          isNull(agentSessions.workflowRunId),
          or(
            eq(agentSessions.endReason, "gone"),
            and(isNull(agentSessions.endReason), eq(agentSessions.state, "exited")),
          ),
        ),
      )
      .all()
      .filter((row) => !this.#pending.has(row.sessionId))
    const restarts = candidates.map((row) => {
      const restart = restartAgentRecorded(ctx, row).finally(() =>
        this.#pending.delete(row.sessionId),
      )
      this.#pending.set(row.sessionId, restart)
      return restart
    })
    return Promise.all(restarts).then(() => undefined)
  }

  /**
   * What became of a tab's agent session `sessionId` (waits for its restart
   * when one runs): still `running`, restarted (`resumed` or `fresh`, with the
   * session now running it), `failed` with why, `pending` (it will be
   * restarted, or a daemon does not answer yet: ask again), or `none` (it is
   * not running and is not restarted: the tab is not started again).
   */
  async outcome(ctx: AppContext, sessionId: string): Promise<RestoredSession> {
    await this.#pending.get(sessionId)
    const state = await sessionState(ctx, sessionId)
    if (state === "alive") return { outcome: "running", sessionId }
    if (state === "unknown") return { outcome: "pending" }
    const row = sessionRow(ctx.db, sessionId)
    if (!row) return { outcome: "none" }
    if (row.restoreOutcome === "failed") {
      return { outcome: "failed", reason: row.restoreOutput ?? "" }
    }
    if (row.restoreOutcome && row.restoredSessionId) {
      const next = await this.outcome(ctx, row.restoredSessionId)
      if (next.outcome !== "running") return next
      return {
        outcome: row.restoreOutcome,
        sessionId: next.sessionId,
        kind: kindOf(ctx.db, next.sessionId),
      }
    }
    if (isStructuredSession(sessionId)) return { outcome: "none" }
    // The conversation may still run in another session (an older daemon).
    for (const other of conversationSessions(ctx.db, row)) {
      const otherState = await sessionState(ctx, other)
      if (otherState === "alive") return { outcome: "running", sessionId: other }
      if (otherState === "unknown") return { outcome: "pending" }
    }
    // Still running as far as the server knows (no reconcile since its daemon
    // went away), or found gone and not restarted yet: the restart follows.
    if (
      row.restoreOutcome === null &&
      row.workflowRunId === null &&
      (row.endReason === "gone" || (row.endReason === null && row.state !== "exited"))
    ) {
      return { outcome: "pending" }
    }
    return { outcome: "none" }
  }
}

/** The server process's restarts (one per server lifetime). */
export const agentRestarts = new AgentRestarts()

/**
 * Start the agent of session `row` again (see {@link AgentRestarts}) and save
 * the result on its row; a launch error is saved as `failed`, never thrown.
 * Nothing starts while a session of its conversation may still run.
 */
export function restartAgentRecorded(ctx: AppContext, row: AgentSession): Promise<void> {
  if (isStructuredSession(row.sessionId)) return Promise.resolve()
  const restart = () => restartAgent(ctx, row)
  const result = row.conversationId
    ? withConversation(row.agentId, row.conversationId, restart)
    : restart()
  return result.catch((error: unknown) => {
    // The tab shows why; the server log keeps it too.
    console.warn(`[pi-lab] agent ${row.sessionId} could not be restarted: ${String(error)}`)
    recordOutcome(ctx.db, row.sessionId, {
      outcome: "failed",
      sessionId: null,
      output: error instanceof Error ? error.message : String(error),
    })
  })
}

/**
 * True when the agent saved conversation `id`: Claude Code's conversation file
 * (`<id>.jsonl` in a folder under `<CLAUDE_CONFIG_DIR or ~/.claude>/projects`), or the session
 * in OpenCode's database, or a Pi or Oh My Pi JSONL file. OpenCode's `--session` is the same flag either way;
 * this only tells resumed from fresh.
 */
async function conversationSaved(
  ctx: AppContext,
  agentId: string,
  id: string,
  command: string,
  environment: Record<string, string>,
): Promise<boolean> {
  if (isPiAgent(agentId)) return Boolean(await ctx.chat?.locate("", agentId, id))
  if (agentId === "opencode") {
    return opencodeSessionExists(await opencodeDatabasePath(command, environment), id)
  }
  return claudeConversationExists(environment.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), id)
}

async function restartAgent(ctx: AppContext, row: AgentSession): Promise<void> {
  // Never a second process: this session, or another of its conversation, may
  // still run in a daemon the reconcile did not see (an older one).
  // A daemon that does not answer may still run it: leave the outcome unset,
  // so the next reconcile tries again.
  for (const sessionId of [row.sessionId, ...conversationSessions(ctx.db, row)]) {
    if ((await sessionState(ctx, sessionId)) !== "gone") return
  }
  const agent = getAgent(row.agentId, ctx.agentCatalog)
  if (!agent) throw new Error(`PI Lab no longer has the agent "${row.agentId}".`)
  const project = ctx.db.select().from(projects).where(eq(projects.id, row.projectId)).get()
  const workspace = row.workspaceId
    ? ctx.db.select().from(workspaces).where(eq(workspaces.id, row.workspaceId)).get()
    : undefined
  if (!project || !workspace || workspace.kind === "paper") {
    throw new Error(`The folder ${agent.label} ran in is no longer part of PI Lab.`)
  }
  const choices = restoredChoices(row)
  const { agentSettings, command, auth } = await agentLaunchSetup(
    ctx,
    agent,
    choices?.model ?? choices?.taskDefaults?.model,
  )
  const launchEnvironment = await ctx.getAgentLaunchEnvironment()
  const conversation = launchesWithConversationId(agent.id)
    ? row.conversationId &&
      (await conversationSaved(ctx, agent.id, row.conversationId, command, launchEnvironment))
      ? { id: row.conversationId, resume: true }
      : // Nothing was saved (nothing typed): a fresh start keeps the same id.
        { id: row.conversationId ?? newConversationId(agent.id), resume: false }
    : null

  // Launches of one project run one after another, so the guard covers only the
  // spawn; the wait for an early stop runs outside it, side by side.
  const spawned = await withAgentLaunchGuard({
    projectId: project.id,
    gitAvailable: await isGitRepo(project.repoPath),
    liveAgentCount: () => ctx.activityMonitor.liveAgentCount(project.id),
    launch: async (): Promise<{ client: DaemonApi; sessionId: string }> => {
      const dir = workspaceWorkingDir(ctx.db, workspace)
      const extraDirs = await paperExtraDirs(project, row.origin, dir)
      const [, ...args] = buildLaunchArgv(agent, {
        ...agentSettings.launchDefaults[agent.id],
        ...choices?.taskDefaults,
        ...choices,
        workingDir: dir,
        extraDirs,
        ...(conversation ? { conversation } : {}),
      })
      const client = await ctx.getDaemonClient()
      // The agent's hooks report its state and transcript (see chat/hookLaunch.ts).
      const hooks = ctx.chat?.prepareLaunch(agent.id) ?? null
      const session = await spawnWithChatSearch(ctx, client, agent.id, project.id, {
        command,
        args: [...(auth.args ?? []), ...(hooks?.args ?? []), ...args],
        cwd: dir,
        env: {
          ...applyAuthEnvironment({ ...launchEnvironment, ...agent.env }, auth),
          ...hooks?.env,
        },
        unsetEnv: auth.unset,
        cols: 80,
        rows: 24,
      })
      await ctx.activityMonitor.track({
        sessionId: session.id,
        projectId: project.id,
        workspaceId: workspace.id,
        agentId: agent.id,
        workflowRunId: null,
        origin: row.origin,
        turnArmed: false,
        cols: 80,
        rows: 24,
      })
      recordLaunch(ctx.db, session.id, {
        launchChoices: choices,
        conversationId: conversation?.id ?? null,
        bootId: ctx.bootId,
        daemonInstance: ctx.daemonInstanceOf(session.id),
      })
      // The new session works on the same task, from the same start commit.
      if (row.taskId && row.taskRelPath) {
        recordSessionTask(
          ctx.db,
          session.id,
          { relPath: row.taskRelPath, id: row.taskId },
          row.taskBaseCommit,
        )
      }
      if (hooks) ctx.chat?.launched(hooks.key, session.id, dir)
      return { client, sessionId: session.id }
    },
  })

  const output = await outputIfStoppedEarly(spawned.client, spawned.sessionId)
  recordOutcome(
    ctx.db,
    row.sessionId,
    output === null
      ? {
          outcome: conversation?.resume ? "resumed" : "fresh",
          sessionId: spawned.sessionId,
          output: null,
        }
      : {
          outcome: "failed",
          sessionId: spawned.sessionId,
          output: `${agent.label} stopped right after it started. It printed:\n${output}`,
        },
  )
}

function recordOutcome(
  db: PiLabDatabase,
  sessionId: string,
  result: { outcome: AgentRestoreOutcome; sessionId: string | null; output: string | null },
): void {
  db.update(agentSessions)
    .set({
      restoreOutcome: result.outcome,
      restoredSessionId: result.sessionId,
      restoreOutput: result.output,
    })
    .where(eq(agentSessions.sessionId, sessionId))
    .run()
}

/** Only PTY sessions have a daemon to query. A structured session belongs to the server. */
async function sessionState(
  ctx: AppContext,
  sessionId: string,
): Promise<"alive" | "gone" | "unknown"> {
  if (!isStructuredSession(sessionId)) return ctx.sessionState(sessionId)
  if (ctx.structured?.has(sessionId)) return "alive"
  const row = sessionRow(ctx.db, sessionId)
  return row && row.state !== "exited" && !row.endReason ? "unknown" : "gone"
}

function sessionRow(db: PiLabDatabase, sessionId: string): AgentSession | undefined {
  return db.select().from(agentSessions).where(eq(agentSessions.sessionId, sessionId)).get()
}

/** The other sessions of the row's conversation (none without a conversation id). */
function conversationSessions(db: PiLabDatabase, row: AgentSession): string[] {
  if (!row.conversationId) return []
  return db
    .select({ sessionId: agentSessions.sessionId })
    .from(agentSessions)
    .where(eq(agentSessions.conversationId, row.conversationId))
    .all()
    .map((entry) => entry.sessionId)
    .filter((sessionId) => sessionId !== row.sessionId)
}

/** The workspace kind a session runs in, for the tab's badge; null when unknown. */
function kindOf(db: PiLabDatabase, sessionId: string): "branch" | "worktree" | null {
  const workspaceId = sessionRow(db, sessionId)?.workspaceId
  const kind = workspaceId
    ? db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get()?.kind
    : undefined
  return kind === "branch" || kind === "worktree" ? kind : null
}

/**
 * Wait {@link RESTART_CHECK_MS} for the restarted agent: null while it runs,
 * or its screen text when it stopped (the daemon keeps an exited session's
 * screen for a few seconds).
 */
async function outputIfStoppedEarly(client: DaemonApi, sessionId: string): Promise<string | null> {
  const deadline = Date.now() + RESTART_CHECK_MS
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS))
    const session = (await client.list()).find((entry) => entry.id === sessionId)
    if (!session) return ""
    if (!session.alive) return (await client.screenText(sessionId)).text.trim()
  }
  return null
}
