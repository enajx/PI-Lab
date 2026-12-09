import { type AgentSessionEndReason, agentSessions, type PiLabDatabase } from "@pi-lab/local-db"
import { and, eq, isNull } from "drizzle-orm"

/**
 * Conversation bookkeeping for interactive agents: the agent's own
 * conversation id, kept apart from the PTY session id, and why the session
 * ended. Resume reads both (see `trpc/sessions/resume.ts`).
 */

/** Save the agent's own conversation id with its PTY session row. */
export function recordConversation(
  db: PiLabDatabase,
  sessionId: string,
  conversationId: string,
): void {
  db.update(agentSessions)
    .set({ conversationId })
    .where(eq(agentSessions.sessionId, sessionId))
    .run()
}

/**
 * Record why an agent session ended. The first reason learned is kept: a close
 * recorded before the kill is not replaced by the exit that follows it. A
 * session with no row (a shell) is left alone.
 */
export function recordAgentEnd(
  db: PiLabDatabase,
  sessionId: string,
  reason: AgentSessionEndReason,
): void {
  db.update(agentSessions)
    .set({ endReason: reason })
    .where(and(eq(agentSessions.sessionId, sessionId), isNull(agentSessions.endReason)))
    .run()
}

/**
 * True when an exit event says the process ended from inside: an exit code
 * below 128 and no signal (node-pty reports signal 0 for a normal exit). A
 * signal comes from outside: PI Lab's own Quit (SIGKILL), a tab close (SIGHUP,
 * recorded as `closed` first) or the system at shutdown. Code 128+N is the
 * usual exit after catching signal N (Claude Code exits 143 on SIGTERM, 129 on
 * SIGHUP), so it counts as a signal too. With no exit code the exit was not
 * seen (a session found dead on attach), so how it ended is unknown.
 */
export function exitedByItself(exit: { exitCode: number | null; signal: number | null }): boolean {
  return (
    exit.exitCode !== null && exit.exitCode < 128 && (exit.signal === null || exit.signal === 0)
  )
}
