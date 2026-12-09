import type { PiLabDatabase } from "@pi-lab/local-db"
import { recordAgentEnd } from "./conversations"

/**
 * How close to a system shutdown notice an agent's signal exit must be to
 * count as part of that shutdown. At logout, restart or shutdown the system
 * sends SIGTERM to the agents, the daemon and the server at about the same
 * time, and the Electron notice (`powerMonitor` "shutdown") or the server's own
 * SIGTERM can come a little before or after the agents' exits. Five seconds
 * covers that spread; a `kill` from the user or the system killing a process
 * for memory is rarely that close to a shutdown.
 */
export const SHUTDOWN_EXIT_WINDOW_MS = 5_000

/**
 * Tells an agent's signal exit (a signal, or exit code 128+N) caused by a
 * system shutdown from one caused by an outside kill, the way Orca listens for
 * Electron's `powerMonitor` "shutdown". A signal exit with a shutdown notice
 * before it, or within the window after it, keeps no end reason, so the next
 * start resumes it when the boot id changed (a real reboot). Without a notice
 * it is recorded `killed` once the window has passed: not resumed.
 */
export class ShutdownWatch {
  #shutdownAt: number | null = null
  readonly #timers = new Set<ReturnType<typeof setTimeout>>()

  constructor(
    private readonly db: () => PiLabDatabase,
    private readonly windowMs: number,
  ) {}

  /**
   * The system is shutting down (logout, restart, shutdown): the desktop app's
   * `powerMonitor` notice, or a SIGTERM the server was not asked for by PI Lab.
   */
  markShutdown(): void {
    this.#shutdownAt ??= Date.now()
  }

  /** An agent session ended by a signal (see `exitedByItself`). */
  signalExit(sessionId: string): void {
    if (this.#shutdownAt !== null) return
    const exitedAt = Date.now()
    const timer = setTimeout(() => {
      this.#timers.delete(timer)
      const shutdownAt = this.#shutdownAt
      if (shutdownAt === null || shutdownAt > exitedAt + this.windowMs) {
        recordAgentEnd(this.db(), sessionId, "killed")
      }
    }, this.windowMs)
    timer.unref?.()
    this.#timers.add(timer)
  }

  dispose(): void {
    for (const timer of this.#timers) clearTimeout(timer)
    this.#timers.clear()
  }
}
