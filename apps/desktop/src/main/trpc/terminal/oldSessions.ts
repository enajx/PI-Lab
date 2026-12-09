import { agentSessions } from "@pi-lab/local-db"
import type { SessionInfo } from "@pi-lab/pty-daemon"
import { eq } from "drizzle-orm"
import type { z } from "zod"
import type { oldSessionsSchema, restartOldSessionsSchema } from "../../../shared/clientApi"
import { recordAgentEnd } from "../../agents/conversations"
import type { AppContext } from "../context"
import { restartAgentRecorded } from "../sessions/restart"

export type OldSessions = z.infer<typeof oldSessionsSchema>
export type RestartOldSessionsResult = z.infer<typeof restartOldSessionsSchema>
type MovedSession = OldSessions["moved"][number]

/** How long a stopped session may take to leave its daemon before the restart gives up. */
const STOP_WAIT_MS = 10_000
const STOP_POLL_MS = 100

/**
 * "Restart them" for sessions on an older (draining) PTY daemon, chosen by the
 * user in Settings. Each session moves to a new session on this build's
 * daemon, and its tab attaches to that one (see {@link OldSessionRestarts.state}):
 * - an agent (a row in `agent_sessions`) is stopped first, with end reason
 *   `restarted`, and started again through the restart at server start
 *   (`restartAgentRecorded`): Claude Code resumes its conversation
 *   (`--resume <id>`), agents without an id start fresh; same folder. It
 *   starts only once no session of its conversation runs, so never twice;
 * - any other session (a shell, a Python run) is started again with the same
 *   command and folder, and the old one is stopped: its running program ends.
 * Workflow-owned agents are left on the old daemon: their run follows that
 * session. The old daemon exits by the drain rule once nothing runs on it.
 */
export class OldSessionRestarts {
  /** Old session id to the session that took its place; kept for this server's lifetime. */
  readonly #moved = new Map<string, MovedSession>()
  #running: Promise<RestartOldSessionsResult> | null = null

  /** The sessions still on an older daemon, and the moves done so far. */
  async state(ctx: AppContext): Promise<OldSessions> {
    return {
      sessionIds: (await ctx.drainingSessions()).map((session) => session.id),
      moved: [...this.#moved.values()],
    }
  }

  /** Move every session on an older daemon; a second call while one runs joins it. */
  restartAll(ctx: AppContext): Promise<RestartOldSessionsResult> {
    this.#running ??= this.#restartAll(ctx).finally(() => {
      this.#running = null
    })
    return this.#running
  }

  async #restartAll(ctx: AppContext): Promise<RestartOldSessionsResult> {
    const sessions = await ctx.drainingSessions()
    const results = await Promise.all(
      sessions.map(async (session) => {
        const row = ctx.db
          .select()
          .from(agentSessions)
          .where(eq(agentSessions.sessionId, session.id))
          .get()
        if (row?.workflowRunId) return null
        return row ? this.#restartAgent(ctx, session) : this.#reopen(ctx, session)
      }),
    )
    const failed = results.flatMap((result) => (result && "reason" in result ? [result] : []))
    const moved = results.flatMap((result) => (result && "to" in result ? [result] : []))
    for (const move of moved) this.#moved.set(move.from, move)
    return { moved, failed }
  }

  async #restartAgent(
    ctx: AppContext,
    session: SessionInfo,
  ): Promise<MovedSession | { sessionId: string; reason: string }> {
    recordAgentEnd(ctx.db, session.id, "restarted")
    const client = await ctx.getDaemonClient()
    await client.kill(session.id)
    if (!(await stopped(ctx, session.id))) {
      return {
        sessionId: session.id,
        reason: "The agent did not stop on the older version, so it was not started again.",
      }
    }
    const row = ctx.db
      .select()
      .from(agentSessions)
      .where(eq(agentSessions.sessionId, session.id))
      .get()
    if (!row) throw new Error(`agent session ${session.id} has no row`)
    await restartAgentRecorded(ctx, row)
    const after = ctx.db
      .select()
      .from(agentSessions)
      .where(eq(agentSessions.sessionId, session.id))
      .get()
    if (after?.restoredSessionId && after.restoreOutcome && after.restoreOutcome !== "failed") {
      return { from: session.id, to: after.restoredSessionId, outcome: after.restoreOutcome }
    }
    return {
      sessionId: session.id,
      reason: after?.restoreOutput ?? "The agent was not started again.",
    }
  }

  async #reopen(ctx: AppContext, session: SessionInfo): Promise<MovedSession> {
    const client = await ctx.getDaemonClient()
    const next = await client.spawn({
      command: session.command,
      args: session.args,
      cwd: session.cwd,
      env: await ctx.getAgentLaunchEnvironment(),
      cols: session.cols,
      rows: session.rows,
    })
    await client.kill(session.id)
    return { from: session.id, to: next.id, outcome: null }
  }
}

/** True once the session's program no longer runs on any daemon; false after {@link STOP_WAIT_MS}. */
async function stopped(ctx: AppContext, sessionId: string): Promise<boolean> {
  const deadline = Date.now() + STOP_WAIT_MS
  while (Date.now() < deadline) {
    if ((await ctx.sessionState(sessionId)) === "gone") return true
    await new Promise((resolve) => setTimeout(resolve, STOP_POLL_MS))
  }
  return false
}

/** The server process's restarts of old sessions (one per server lifetime). */
export const oldSessionRestarts = new OldSessionRestarts()
