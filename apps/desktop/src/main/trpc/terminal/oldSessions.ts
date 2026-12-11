import { basename } from "node:path"
import { type AgentSession, agentSessions, movedSessions } from "@pi-lab/local-db"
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
 * Interactive shells a terminal tab starts (`$SHELL` with no arguments), and
 * the names a PTY reports as foreground while one waits at its prompt (macOS
 * /bin/sh reports `bash`).
 */
const SHELL_NAMES = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "mksh",
  "tcsh",
  "csh",
  "nu",
])

/**
 * What "Restart them" does with a session on an older daemon:
 * - `agent`: an interactive agent (a row in `agent_sessions`, not a
 *   workflow's): stopped, then resumed on its conversation (or fresh);
 * - `shell`: a plain interactive shell (a known shell with no arguments)
 *   waiting at its prompt: reopened fresh in the same folder;
 * - `stay`: anything else (a Python run, an experiment script, a command typed
 *   in a shell that still runs, a workflow's agent, or a session whose
 *   foreground program is not known): left running on the older daemon until
 *   it finishes.
 */
type OldSessionKind = "agent" | "shell" | "stay"

function kindOf(session: SessionInfo, row: AgentSession | undefined): OldSessionKind {
  if (row) return row.workflowRunId ? "stay" : "agent"
  const foreground = session.foregroundProcess ? basename(session.foregroundProcess) : null
  return session.args.length === 0 &&
    SHELL_NAMES.has(basename(session.command)) &&
    foreground !== null &&
    SHELL_NAMES.has(foreground)
    ? "shell"
    : "stay"
}

/**
 * "Restart them" for sessions on an older (draining) PTY daemon, chosen by the
 * user in Settings. Agents and plain shells move to a new session on this
 * build's daemon (see {@link kindOf}); runs stay until they finish. Each move
 * is saved in `moved_sessions`, so a tab showing the old session attaches to
 * the new one, also after a server restart (see {@link OldSessionRestarts.state}).
 * - An agent is stopped first, with end reason `restarted`, and started again
 *   through the restart at server start (`restartAgentRecorded`): Claude Code
 *   resumes its conversation (`--resume <id>`), agents without an id start
 *   fresh; same folder. It starts only once no session of its conversation
 *   runs, so never twice.
 * - A shell is started again with the same command and folder, then the old
 *   one is stopped.
 * The old daemon exits by the drain rule once nothing runs on it.
 */
export class OldSessionRestarts {
  #running: Promise<RestartOldSessionsResult> | null = null

  /** The sessions still on an older daemon, by what Restart them does with them, and every move saved. */
  async state(ctx: AppContext): Promise<OldSessions> {
    const kinds = (await ctx.drainingSessions()).map((session) => ({
      id: session.id,
      kind: kindOf(session, agentRow(ctx, session.id)),
    }))
    return {
      restartable: kinds.filter((entry) => entry.kind !== "stay").map((entry) => entry.id),
      staying: kinds.filter((entry) => entry.kind === "stay").map((entry) => entry.id),
      moved: ctx.db
        .select({
          from: movedSessions.fromSessionId,
          to: movedSessions.toSessionId,
          outcome: movedSessions.outcome,
        })
        .from(movedSessions)
        .all(),
    }
  }

  /** Move every agent and shell on an older daemon; a second call while one runs joins it. */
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
        const kind = kindOf(session, agentRow(ctx, session.id))
        if (kind === "stay") return null
        return kind === "agent" ? restartAgent(ctx, session) : reopenShell(ctx, session)
      }),
    )
    const failed = results.flatMap((result) => (result && "reason" in result ? [result] : []))
    const moved = results.flatMap((result) => (result && "to" in result ? [result] : []))
    return { moved, failed }
  }
}

function agentRow(ctx: AppContext, sessionId: string): AgentSession | undefined {
  return ctx.db.select().from(agentSessions).where(eq(agentSessions.sessionId, sessionId)).get()
}

function saveMove(ctx: AppContext, move: MovedSession): MovedSession {
  ctx.db
    .insert(movedSessions)
    .values({ fromSessionId: move.from, toSessionId: move.to, outcome: move.outcome })
    .onConflictDoUpdate({
      target: movedSessions.fromSessionId,
      set: { toSessionId: move.to, outcome: move.outcome },
    })
    .run()
  return move
}

async function restartAgent(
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
  const row = agentRow(ctx, session.id)
  if (!row) throw new Error(`agent session ${session.id} has no row`)
  await restartAgentRecorded(ctx, row)
  const after = agentRow(ctx, session.id)
  if (after?.restoredSessionId && after.restoreOutcome && after.restoreOutcome !== "failed") {
    return saveMove(ctx, {
      from: session.id,
      to: after.restoredSessionId,
      outcome: after.restoreOutcome,
    })
  }
  return {
    sessionId: session.id,
    reason: after?.restoreOutput ?? "The agent was not started again.",
  }
}

async function reopenShell(ctx: AppContext, session: SessionInfo): Promise<MovedSession> {
  const client = await ctx.getDaemonClient()
  const next = await client.spawn({
    command: session.command,
    args: session.args,
    cwd: session.cwd,
    env: await ctx.getAgentLaunchEnvironment(),
    cols: session.cols,
    rows: session.rows,
  })
  const move = saveMove(ctx, { from: session.id, to: next.id, outcome: null })
  await client.kill(session.id)
  return move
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
