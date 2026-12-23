import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import {
  type AgentSession,
  type AgentSessionEndReason,
  agentSessions,
  type PiLabDatabase,
} from "@pi-lab/local-db"
import { and, eq, inArray, isNull, or } from "drizzle-orm"
import { daemonInstanceRunning } from "../terminal/daemonInstance"

const pending = new Map<string, Promise<void>>()

/** Keep restarts, Continue and Delete from acting on the same conversation at once. */
export async function withConversation<T>(
  agentId: string,
  conversationId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = `${agentId}:${conversationId}`
  const previous = pending.get(key)
  let done!: () => void
  const next = new Promise<void>((resolve) => {
    done = resolve
  })
  pending.set(key, next)
  try {
    await previous
    return await operation()
  } finally {
    done()
    if (pending.get(key) === next) pending.delete(key)
  }
}

/**
 * Conversation bookkeeping for interactive agents: the agent's own
 * conversation id, kept apart from the PTY session id, the boot the session
 * ran in, and why the session ended. The restart at server start reads them
 * (see `trpc/sessions/restart.ts`).
 */

/**
 * Save what a launch knows about its session: the conversation id, the boot id
 * and the daemon that runs it (see `terminal/daemonInstance.ts`).
 */
export function recordLaunch(
  db: PiLabDatabase,
  sessionId: string,
  launch: {
    launchChoices?: AgentSession["launchChoices"]
    conversationId: string | null
    bootId: string | null
    daemonInstance: string | null
  },
): void {
  db.update(agentSessions)
    .set({
      conversationId: launch.conversationId,
      launchChoices: launch.launchChoices ?? null,
      bootId: launch.bootId,
      daemonInstance: launch.daemonInstance,
    })
    .where(eq(agentSessions.sessionId, sessionId))
    .run()
}

/**
 * How an agent session that the daemons no longer list ended, for reconcile:
 * - `unknown`: a daemon that may run it does not answer (or it runs after
 *   all); record nothing and ask again at the next reconcile;
 * - `ended`: the daemon that started it still runs, so the process ended while
 *   no server watched; it is not started again;
 * - `gone`: that daemon is gone too (crash, reboot); it may be restarted.
 * Sessions from another boot, or from before daemons were recorded, count as `gone`.
 */
export async function classifyMissingAgent(
  db: PiLabDatabase,
  sessionId: string,
  sessionState: (sessionId: string) => Promise<"alive" | "gone" | "unknown">,
  bootId: string | null,
): Promise<"gone" | "ended" | "unknown"> {
  if ((await sessionState(sessionId)) !== "gone") return "unknown"
  const row = db
    .select({ daemonInstance: agentSessions.daemonInstance, bootId: agentSessions.bootId })
    .from(agentSessions)
    .where(eq(agentSessions.sessionId, sessionId))
    .get()
  // Started in another boot: its daemon cannot be the one running now.
  if (row?.bootId && bootId && row.bootId !== bootId) return "gone"
  if (row?.daemonInstance && (await daemonInstanceRunning(row.daemonInstance))) return "ended"
  return "gone"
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
 * The user closed the session's tab: never start it again. This also replaces
 * `gone` and `killed`, since a tab left open after its process was gone can be
 * closed before the next server start.
 */
export function recordTabClosed(db: PiLabDatabase, sessionId: string): void {
  db.update(agentSessions)
    .set({ endReason: "closed" })
    .where(
      and(
        eq(agentSessions.sessionId, sessionId),
        or(isNull(agentSessions.endReason), inArray(agentSessions.endReason, ["gone", "killed"])),
      ),
    )
    .run()
}

/**
 * The user's Quit (or Stop Server and Agents) stops everything: no agent
 * session comes back at a later start. This covers the running ones about to
 * be stopped and also ones that already ended without a final reason (a
 * signal PI Lab did not send) or are `gone` and wait for a restart.
 */
export function recordUserStop(db: PiLabDatabase): void {
  db.update(agentSessions)
    .set({ endReason: "quit" })
    .where(or(isNull(agentSessions.endReason), eq(agentSessions.endReason, "gone")))
    .run()
}

/**
 * True when an exit event says the process ended from inside: an exit code
 * below 128 and no signal (node-pty reports signal 0 for a normal exit). A
 * signal comes from outside: PI Lab's own Quit (SIGKILL, recorded as `quit`
 * first), a tab close (SIGHUP, recorded as `closed` first) or the system at
 * shutdown. Code 128+N is the usual exit after catching signal N (Claude Code
 * exits 143 on SIGTERM, 129 on SIGHUP), so it counts as a signal too. With no
 * exit code the exit was not seen (a session found dead on attach), so how it
 * ended is unknown.
 */
export function exitedByItself(exit: { exitCode: number | null; signal: number | null }): boolean {
  return (
    exit.exitCode !== null && exit.exitCode < 128 && (exit.signal === null || exit.signal === 0)
  )
}

/**
 * True when Claude Code saved conversation `id`: it writes
 * `<config>/projects/<folder>/<id>.jsonl` only once something was typed. The
 * folder name is derived from the working folder (long ones get a hash), so
 * every project folder is checked for the id, which is a UUID. `<config>` is
 * `CLAUDE_CONFIG_DIR` from the agent's launch environment, else `~/.claude`.
 */
export function claudeConversationExists(configDir: string, id: string): boolean {
  const projects = join(configDir, "projects")
  if (!existsSync(projects)) return false
  return readdirSync(projects, { withFileTypes: true }).some(
    (entry) => entry.isDirectory() && existsSync(join(projects, entry.name, `${id}.jsonl`)),
  )
}
