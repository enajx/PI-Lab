import { type ChildProcess, execFile, spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { connect } from "node:net"
import { dirname, join } from "node:path"
import {
  CORE_PROTOCOL_VERSION,
  type DaemonApi,
  DaemonClient,
  type SessionInfo,
} from "@pi-lab/pty-daemon"
import { describeDaemon, sameDaemon, thisBuildDaemon } from "./daemonIdentity"
import { DaemonRouter } from "./daemonRouter"
import {
  type DaemonIdentity,
  daemonSocketCandidates,
  daemonSocketName,
  resolveDaemonEntry,
  resolveDaemonSockets,
} from "./socketPath"

export { resolveDaemonEntry }

/**
 * Keeps the PTY daemons reachable for the lifetime of the server.
 *
 * A daemon is a *separate, detached* process on purpose: live terminals and
 * agent sessions must outlive a server restart or a full app quit, so in
 * normal use the supervisor only ensures daemons are listening and holds
 * clients to them. The exceptions are an explicit user Quit, which asks every
 * daemon to stop everything and exit ({@link TerminalSupervisor.shutdownDaemon}),
 * and {@link SupervisorOptions.reapDaemonOnDispose}, enabled under test mode,
 * which reaps the daemon it spawned on dispose so E2E runs don't orphan one.
 *
 * Drain (updates never close running sessions): the daemon whose identity
 * (protocol and code fingerprint) is this build's is *current* and gets every
 * new session and job. A running daemon of another build *drains*: it keeps its
 * sessions, the server keeps reattaching to them through the router, and once
 * it has no sessions and no jobs it is told to exit. Any number may drain. Each
 * daemon listens on its own socket in the socket folder
 * ({@link daemonSocketName}); the one daemon of builds before the drain listens
 * on `pty-daemon.sock` and drains like any other. A daemon below
 * {@link CORE_PROTOCOL_VERSION} is outside the frozen core and is stopped.
 * A daemon is never stopped because it answered slowly or not at all, and no
 * socket is ever unlinked here.
 *
 * Adopt-or-spawn: daemons already listening (left by earlier runs) are
 * adopted; when none is this build's, one is spawned as a detached child
 * (`detached: true` + `unref()`) so it survives this process exiting.
 *
 * On an unexpected client disconnect (a daemon died, or dropped a slow
 * reader), the supervisor reconnects with backoff, re-running adopt-or-spawn,
 * so a crashed current daemon is replaced while the app keeps working.
 */

/** How the daemon child is launched (so tests can assert without spawning). */
export interface SpawnPlan {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
}

export interface SupervisorOptions {
  /**
   * Pin this build's daemon to this socket (tests, `PI_LAB_SOCKET_PATH`); other
   * daemons are looked for in its folder. Defaults to
   * {@link resolveDaemonSockets}: the data folder, where this build's daemon
   * uses its own name.
   */
  socketPath?: string
  /**
   * Absolute path of the bundled daemon entry to run as a child. Defaults to
   * `out/pty-daemon/index.js` next to the compiled main bundle.
   */
  daemonEntry?: string
  /** This build's daemon identity. Defaults to the one beside the daemon entry. */
  identity?: DaemonIdentity
  /**
   * Milliseconds to wait for a freshly-spawned daemon's socket to appear while
   * the child is alive. Long, so a slow start on a loaded machine is waited
   * for; a child that exits fails at once.
   */
  spawnTimeoutMs?: number
  /** Base backoff between reconnect attempts after an unexpected disconnect. */
  reconnectBaseMs?: number
  /** Cap on reconnect backoff. */
  reconnectMaxMs?: number
  /**
   * How long each daemon gets to answer a call that waits on every daemon
   * (`list`, `listProcesses`) before it is skipped for that call.
   */
  answerTimeoutMs?: number
  /**
   * How often draining daemons are checked: one with no sessions and no jobs
   * is told to exit. The same check adopts a daemon that did not answer before.
   */
  drainCheckMs?: number
  /**
   * Reap the daemon we spawned (and, via its shutdown handler, its PTY children)
   * when the supervisor is disposed, instead of leaving it detached. Off in
   * production — the daemon is meant to outlive an app restart. On under test
   * mode so each E2E run's throwaway daemon dies with the app; otherwise the
   * orphaned process tree keeps Playwright's `app.close()` from completing on
   * Linux (it waits on the Electron child's stdio-pipe EOF).
   */
  reapDaemonOnDispose?: boolean
}

/** A running daemon, as {@link TerminalSupervisor.listDaemons} reports it. */
export interface RunningDaemon {
  socketPath: string
  protocol: number
  /** Null for a daemon built before fingerprints. */
  fingerprint: string | null
  /** Sessions whose program still runs. */
  sessions: number
  /** current: this build's daemon, new sessions start there; draining: kept until its sessions end. */
  state: "current" | "draining"
}

/** A daemon the supervisor keeps a connection to. */
interface DaemonLink {
  socketPath: string
  identity: DaemonIdentity
  current: boolean
  /** Told to exit after its last session: its connections closing is expected. */
  retiring: boolean
}

const DEFAULT_SPAWN_TIMEOUT_MS = 60_000
/**
 * How long a daemon of another build gets to answer (its identity, its idle
 * check, its exit). A late answer only defers it to the next check: it is
 * never stopped for being slow.
 */
const OTHER_DAEMON_ANSWER_MS = 5_000
/** How long a daemon outside the core gets to confirm shutdown before it is stopped by pid. */
const OLD_DAEMON_SHUTDOWN_MS = 5_000
const DEFAULT_RECONNECT_BASE_MS = 200
const DEFAULT_RECONNECT_MAX_MS = 3_000
const DEFAULT_DRAIN_CHECK_MS = 5_000

/**
 * Plan the child launch. We run the daemon with the *current executable* in
 * pure-Node mode (`ELECTRON_RUN_AS_NODE=1`): Electron's bundled Node executes
 * the bundle as a plain Node process and loads the same N-API node-pty addon.
 * Using `process.execPath` avoids depending on a system
 * `node` being on PATH in the packaged app. The socket path is passed both as an
 * explicit argv (the daemon's `resolveSocketPath` prefers it) and via the env so
 * the child is unambiguous.
 */
export function planDaemonSpawn(daemonEntry: string, socketPath: string): SpawnPlan {
  return {
    command: process.execPath,
    args: [daemonEntry, socketPath],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      PI_LAB_SOCKET_PATH: socketPath,
    },
  }
}

/** Probe whether a daemon is already accepting connections on `socketPath`. */
export function isDaemonListening(socketPath: string): Promise<boolean> {
  // A bound Unix socket file with nothing listening would refuse the connect,
  // so an actual connect attempt — not an `existsSync` check — is the only
  // reliable liveness probe.
  return new Promise((resolve) => {
    const probe = connect(socketPath)
    const settle = (listening: boolean) => {
      probe.removeAllListeners()
      probe.destroy()
      resolve(listening)
    }
    probe.once("connect", () => settle(true))
    probe.once("error", () => settle(false))
  })
}

/**
 * Pids of pty-daemon processes serving exactly `socketPath`, from `ps` output of
 * "pid command" lines. The daemon runs as `<executable> <…>/pty-daemon/index.js
 * <socket>`; paths may contain spaces, so the line must end with that pair.
 */
export function daemonPidsFromProcessList(
  processList: string,
  socketPath: string,
  selfPid: number,
): number[] {
  const suffix = `/pty-daemon/index.js ${socketPath}`
  const pids: number[] = []
  for (const line of processList.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (!match?.[1] || !match[2]?.trimEnd().endsWith(suffix)) continue
    const pid = Number(match[1])
    if (pid !== selfPid) pids.push(pid)
  }
  return pids
}

/** List processes with `ps` and find the daemon serving `socketPath`. */
function findDaemonPids(socketPath: string): Promise<{ pids: number[] } | { error: string }> {
  return new Promise((resolve) => {
    execFile(
      "ps",
      ["-axww", "-o", "pid=,command="],
      { maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (error) resolve({ error: errorText(error) })
        else resolve({ pids: daemonPidsFromProcessList(stdout, socketPath, process.pid) })
      },
    )
  })
}

/**
 * Stop the daemon serving `socketPath` by pid: `knownPid` when the app knows it, else
 * the pids found by command line (an adopted daemon from an earlier build that ignores
 * `shutdown`). Each gets SIGTERM, then SIGKILL after one second. Returns the stopped
 * pids, or why none could be stopped.
 */
async function stopDaemonByPid(
  socketPath: string,
  knownPid: number | null,
): Promise<{ pids: number[] } | { error: string }> {
  const found = knownPid === null ? await findDaemonPids(socketPath) : { pids: [knownPid] }
  if ("error" in found) return { error: `listing processes failed (${found.error})` }
  if (found.pids.length === 0) return { error: `no pty-daemon process owns ${socketPath}` }
  await Promise.all(found.pids.map((target) => terminateProcess(target, 1_000)))
  return found
}

/** SIGTERM, then SIGKILL if the process is still alive after `graceMs`. */
async function terminateProcess(pid: number, graceMs: number): Promise<void> {
  signalProcess(pid, "SIGTERM")
  const deadline = Date.now() + graceMs
  while (processAlive(pid)) {
    if (Date.now() >= deadline) {
      signalProcess(pid, "SIGKILL")
      return
    }
    await delay(25)
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false
    throw error
  }
}

/** The daemon's reason for closing a connection, or what is known without one. */
function closeReason(reason: string | null): string {
  return reason === null
    ? "the socket closed without a reason from the daemon"
    : `the daemon closed it: ${reason}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Signal a process that may already have exited. */
function signalProcess(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.()
  })
}

/** Whether the socket stops listening within `ms`. */
async function socketCloses(socketPath: string, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (await isDaemonListening(socketPath)) {
    if (Date.now() >= deadline) return false
    await delay(25)
  }
  return true
}

/** `promise`, or a rejection with `message` after `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
    timer.unref()
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function disposedError(): Error {
  return new Error("supervisor disposed")
}

export class TerminalSupervisor {
  private readonly socketDir: string
  private readonly pinnedSocket: string | null
  private readonly daemonEntry: string
  private readonly identity: DaemonIdentity
  private readonly spawnTimeoutMs: number
  private readonly reconnectBaseMs: number
  private readonly reconnectMaxMs: number
  private readonly drainCheckMs: number
  private readonly reapDaemonOnDispose: boolean

  /** Running daemons by socket path. */
  private readonly links = new Map<string, DaemonLink>()
  /** The connections the server's calls go through. */
  private readonly primary: DaemonRouter
  /** Separate connections for lifecycle monitoring (see {@link ensureMonitorClient}). */
  private readonly monitor: DaemonRouter
  private starting: Promise<DaemonApi> | null = null
  private monitorStarting: Promise<DaemonApi> | null = null
  private disposed = false
  private reconnecting = false
  private monitorReconnecting = false
  private drainTimer: ReturnType<typeof setInterval> | null = null
  private drainCheck: Promise<void> | null = null
  /** The daemon child we spawned and its socket (null when we adopted every daemon). */
  private child: { process: ChildProcess; socketPath: string } | null = null

  constructor(options: SupervisorOptions = {}) {
    const sockets =
      options.socketPath === undefined
        ? resolveDaemonSockets()
        : { folder: dirname(options.socketPath), pinned: options.socketPath }
    this.socketDir = sockets.folder
    this.pinnedSocket = sockets.pinned
    this.daemonEntry = options.daemonEntry ?? resolveDaemonEntry()
    this.identity = options.identity ?? thisBuildDaemon(dirname(this.daemonEntry))
    this.spawnTimeoutMs = options.spawnTimeoutMs ?? DEFAULT_SPAWN_TIMEOUT_MS
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS
    this.reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS
    this.drainCheckMs = options.drainCheckMs ?? DEFAULT_DRAIN_CHECK_MS
    this.reapDaemonOnDispose = options.reapDaemonOnDispose ?? false
    const answerMs = options.answerTimeoutMs ?? OTHER_DAEMON_ANSWER_MS
    this.primary = new DaemonRouter(
      (socketPath, reason) => this.handleClose(socketPath, reason),
      answerMs,
    )
    this.monitor = new DaemonRouter(
      (socketPath, reason) => this.handleMonitorClose(socketPath, reason),
      answerMs,
    )
  }

  /**
   * Ensure the daemons are reachable and return the router over them.
   * Idempotent and concurrency-safe: overlapping callers share the same
   * in-flight start.
   */
  ensureClient(): Promise<DaemonApi> {
    if (this.disposed) return Promise.reject(disposedError())
    if (this.primaryReady()) return Promise.resolve(this.primary)
    return this.refresh()
  }

  /**
   * Return a router over separate daemon connections reserved for lifecycle
   * monitoring. Renderer subscriptions detach sessions from the shared
   * connections; keeping monitoring on its own means closing a tab cannot stop
   * activity observation.
   */
  ensureMonitorClient(): Promise<DaemonApi> {
    if (this.disposed) return Promise.reject(disposedError())
    if (this.primaryReady() && this.monitorReady()) return Promise.resolve(this.monitor)
    this.monitorStarting ??= this.startMonitorClients().finally(() => {
      this.monitorStarting = null
    })
    return this.monitorStarting
  }

  /** A connection to every known daemon, one of them this build's. */
  private primaryReady(): boolean {
    return (
      this.currentLink() !== undefined &&
      [...this.links.keys()].every((socketPath) => this.primary.has(socketPath))
    )
  }

  private monitorReady(): boolean {
    return [...this.links.values()].every(
      (link) => link.retiring || this.monitor.has(link.socketPath),
    )
  }

  private currentLink(): DaemonLink | undefined {
    for (const link of this.links.values()) if (link.current) return link
    return undefined
  }

  /** This build's daemon socket when it uses its own name. */
  private ownSocket(): string {
    return join(this.socketDir, daemonSocketName(this.identity))
  }

  private refresh(): Promise<DaemonApi> {
    this.starting ??= this.start().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private async startMonitorClients(): Promise<DaemonApi> {
    await this.ensureClient()
    for (const link of [...this.links.values()]) {
      if (this.monitor.has(link.socketPath) || link.retiring) continue
      if (this.disposed) throw disposedError()
      const client = new DaemonClient(link.socketPath)
      await client.connect()
      if (this.disposed) {
        client.close()
        throw disposedError()
      }
      this.monitor.add(link.socketPath, client, link.current)
    }
    return this.monitor
  }

  /**
   * Adopt every daemon listening in the socket folder (reconnecting dropped
   * connections, forgetting daemons that stopped), then spawn this build's
   * daemon when none runs. Cheap when every daemon is connected.
   */
  private async start(): Promise<DaemonApi> {
    const own = this.ownSocket()
    // Known daemons too: one that stopped and removed its socket file is forgotten here.
    const socketPaths = new Set([
      ...daemonSocketCandidates(this.socketDir, this.pinnedSocket, own),
      ...this.links.keys(),
    ])
    for (const socketPath of socketPaths) {
      if (this.disposed) throw disposedError()
      if (this.primary.has(socketPath) || this.links.get(socketPath)?.retiring) continue
      if (!(await isDaemonListening(socketPath))) {
        this.forget(socketPath)
        continue
      }
      await this.adopt(socketPath, socketPath === own || socketPath === this.pinnedSocket)
    }
    if (this.disposed) throw disposedError()
    if (!this.currentLink()) {
      const pinned = this.pinnedSocket
      const target =
        pinned !== null && !this.links.has(pinned) && !(await isDaemonListening(pinned))
          ? pinned
          : own
      await this.spawnDaemon(target)
      await this.adopt(target, true)
      if (!this.currentLink()) {
        throw new Error(
          `the pty-daemon started on ${target} does not report this build's code (${describeDaemon(this.identity)})`,
        )
      }
    }
    if (this.disposed) throw disposedError()
    this.startDrainChecks()
    return this.primary
  }

  /**
   * Connect to the daemon on `socketPath` and keep it as this build's daemon
   * or as one that drains. On this build's socket (`ownPath`) a daemon must
   * answer within the spawn wait, else the start fails; elsewhere a daemon that
   * does not answer in time is left running and asked again at the next check.
   */
  private async adopt(socketPath: string, ownPath: boolean): Promise<void> {
    const client = new DaemonClient(socketPath)
    const connected = await client.connect().then(
      () => true,
      (error: unknown) => {
        // A daemon of another build that exits right now is not an error of this start.
        if (ownPath) throw error
        console.warn(
          `[pi-lab] could not connect to the pty-daemon on ${socketPath}: ${errorText(error)}`,
        )
        return false
      },
    )
    if (!connected) return
    const answerMs = ownPath ? this.spawnTimeoutMs : OTHER_DAEMON_ANSWER_MS
    const identity = await withTimeout(
      client.identity(),
      answerMs,
      `pty-daemon on ${socketPath} did not answer within ${answerMs}ms`,
    ).then(
      (answer) => answer,
      (error: unknown) => {
        // Close this connection, so each failed attempt leaves no socket open.
        client.close()
        if (ownPath) throw error
        console.warn(`[pi-lab] ${errorText(error)}; it keeps running and is asked again later`)
        return null
      },
    )
    if (identity === null) return
    if (this.disposed) {
      client.close()
      throw disposedError()
    }
    const holder = this.currentLink()
    if (sameDaemon(identity, this.identity) && (!holder || holder.socketPath === socketPath)) {
      this.addLink({ socketPath, identity, current: true, retiring: false }, client)
      return
    }
    if (identity.protocol < CORE_PROTOCOL_VERSION) {
      console.warn(
        `[pi-lab] the pty-daemon on ${socketPath} speaks protocol ${identity.protocol}, older than the core this app keeps (protocol ${CORE_PROTOCOL_VERSION}): stopping it, its terminals end`,
      )
      await this.stopOutsideCore(client, socketPath)
      return
    }
    if (!this.links.has(socketPath)) {
      console.log(
        `[pi-lab] keeping the pty-daemon on ${socketPath} (${describeDaemon(identity)}) until its sessions end; new sessions start on this build's daemon (${describeDaemon(this.identity)})`,
      )
    }
    this.addLink({ socketPath, identity, current: false, retiring: false }, client)
  }

  private addLink(link: DaemonLink, client: DaemonClient): void {
    this.links.set(link.socketPath, link)
    this.primary.add(link.socketPath, client, link.current)
  }

  /** A known daemon whose socket no longer listens: it stopped, with its sessions. */
  private forget(socketPath: string): void {
    const link = this.links.get(socketPath)
    if (!link) return
    this.links.delete(socketPath)
    this.primary.remove(socketPath)?.close()
    this.monitor.remove(socketPath)?.close()
    if (!link.current) {
      console.warn(
        `[pi-lab] the old pty-daemon on ${socketPath} (${describeDaemon(link.identity)}) stopped; its sessions ended`,
      )
    }
  }

  /**
   * Ask a daemon outside the core to exit (or, when it ignores the request,
   * stop it by pid) and wait until its socket stops listening.
   */
  private async stopOutsideCore(old: DaemonClient, socketPath: string): Promise<void> {
    const confirmed = await withTimeout(
      old.shutdown().then(() => true),
      OLD_DAEMON_SHUTDOWN_MS,
      `old pty-daemon did not confirm shutdown within ${OLD_DAEMON_SHUTDOWN_MS}ms`,
    ).catch((error: unknown) => {
      console.warn(`[pi-lab] ${errorText(error)}; stopping it by pid`)
      return false
    })
    old.close()
    if (!confirmed) {
      const stopped = await stopDaemonByPid(socketPath, null)
      if ("error" in stopped) {
        throw new Error(`could not stop the old pty-daemon on ${socketPath}: ${stopped.error}`)
      }
      console.warn(`[pi-lab] stopped old pty-daemon pid ${stopped.pids.join(", ")}`)
    }
    const deadline = Date.now() + this.spawnTimeoutMs
    while (await isDaemonListening(socketPath)) {
      if (Date.now() > deadline) {
        throw new Error(
          `old pty-daemon still listening on ${socketPath} ${this.spawnTimeoutMs}ms after shutdown`,
        )
      }
      await delay(50)
    }
  }

  private async spawnDaemon(socketPath: string): Promise<void> {
    if (!existsSync(this.daemonEntry)) {
      throw new Error(
        `pty-daemon bundle not found at ${this.daemonEntry} — run the desktop build (out/pty-daemon/index.js)`,
      )
    }
    const plan = planDaemonSpawn(this.daemonEntry, socketPath)
    const child = spawn(plan.command, plan.args, {
      env: plan.env,
      // Detached + unref so the daemon (and its terminals) survive this process
      // exiting. stdio ignored so it has no dependency on our pipes staying open.
      detached: true,
      stdio: "ignore",
    })
    child.unref()
    // Retain the handle for an opt-in reap on dispose (test mode). unref() keeps
    // it from holding the event loop open but does not prevent signalling by pid.
    this.child = { process: child, socketPath }

    // Wait for the freshly-spawned daemon to start accepting connections, or for
    // the child to die early. Poll the socket rather than sleep a fixed time.
    const deadline = Date.now() + this.spawnTimeoutMs
    let exited = false
    child.once("exit", () => {
      exited = true
    })
    while (Date.now() < deadline) {
      if (this.disposed) throw disposedError()
      if (exited) throw new Error("pty-daemon child exited before it began listening")
      if (await isDaemonListening(socketPath)) return
      await delay(50)
    }
    throw new Error(
      `pty-daemon did not start listening on ${socketPath} within ${this.spawnTimeoutMs}ms`,
    )
  }

  /**
   * A connection closed on its own. A daemon told to exit closes it as
   * expected; otherwise reconnect with backoff (re-running adopt-or-spawn each
   * attempt) until we succeed or are disposed. Returns whether observers hear
   * of the close.
   */
  private handleClose(socketPath: string, reason: string | null): boolean {
    if (this.links.get(socketPath)?.retiring) return false
    if (this.disposed) return true
    console.warn(
      `[pi-lab] lost the pty-daemon connection on ${socketPath} (${closeReason(reason)}); reconnecting`,
    )
    if (!this.reconnecting) {
      this.reconnecting = true
      void this.reconnectLoop()
    }
    return true
  }

  private async reconnectLoop(): Promise<void> {
    let attempt = 0
    while (!this.disposed && !this.primaryReady()) {
      const backoff = Math.min(this.reconnectBaseMs * 2 ** attempt, this.reconnectMaxMs)
      await delay(backoff)
      if (this.disposed) break
      attempt += 1
      await this.ensureClient().catch(() => {
        // Keep retrying; a daemon may not be back yet.
      })
    }
    this.reconnecting = false
  }

  private handleMonitorClose(socketPath: string, reason: string | null): boolean {
    if (this.links.get(socketPath)?.retiring) return false
    if (this.disposed) return true
    console.warn(
      `[pi-lab] lost the pty-daemon connection for activity monitoring on ${socketPath} (${closeReason(reason)}); reconnecting`,
    )
    if (!this.monitorReconnecting) {
      this.monitorReconnecting = true
      void this.reconnectMonitorLoop()
    }
    return true
  }

  private async reconnectMonitorLoop(): Promise<void> {
    let attempt = 0
    while (!this.disposed && !(this.primaryReady() && this.monitorReady())) {
      const backoff = Math.min(this.reconnectBaseMs * 2 ** attempt, this.reconnectMaxMs)
      await delay(backoff)
      if (this.disposed) break
      attempt += 1
      await this.ensureMonitorClient().catch(() => {
        // The primary reconnect loop may still be restoring the daemon.
      })
    }
    this.monitorReconnecting = false
  }

  private startDrainChecks(): void {
    if (this.drainTimer !== null || this.disposed) return
    this.drainTimer = setInterval(() => {
      if (this.drainCheck !== null || this.disposed) return
      this.drainCheck = this.checkDrains()
        .catch((error: unknown) => {
          console.warn(`[pi-lab] pty-daemon drain check failed: ${errorText(error)}`)
        })
        .finally(() => {
          this.drainCheck = null
        })
    }, this.drainCheckMs)
    this.drainTimer.unref()
  }

  private stopDrainChecks(): void {
    if (this.drainTimer !== null) clearInterval(this.drainTimer)
    this.drainTimer = null
  }

  /**
   * Adopt daemons that are not connected yet (one that did not answer in
   * time, or whose connection dropped), then tell each draining daemon with no
   * sessions and no jobs to exit.
   */
  private async checkDrains(): Promise<void> {
    const unconnected = daemonSocketCandidates(this.socketDir, this.pinnedSocket, null).some(
      (socketPath) =>
        existsSync(socketPath) &&
        !this.primary.has(socketPath) &&
        !this.links.get(socketPath)?.retiring,
    )
    if (unconnected) await this.refresh()
    for (const link of [...this.links.values()]) {
      if (this.disposed) return
      if (!link.current && !link.retiring) await this.retireIfIdle(link)
    }
  }

  /**
   * A draining daemon with no sessions (a session counts until the daemon
   * reaps it, 5 s after its program ends) and no jobs (a finished job counts
   * until its result is saved and forgotten) is told to exit. Nothing is
   * stopped on a slow or failed answer; the next check asks again.
   */
  private async retireIfIdle(link: DaemonLink): Promise<void> {
    const client = this.primary.client(link.socketPath)
    if (!client) return
    const work = await withTimeout(
      Promise.all([client.list(), client.listProcesses()]),
      OTHER_DAEMON_ANSWER_MS,
      `did not list its sessions and jobs within ${OTHER_DAEMON_ANSWER_MS}ms`,
    ).catch((error: unknown) => {
      console.warn(
        `[pi-lab] old pty-daemon on ${link.socketPath} ${errorText(error)}; asked again later`,
      )
      return null
    })
    if (work === null || this.disposed || link.retiring) return
    const [sessions, jobs] = work
    if (sessions.length > 0 || jobs.length > 0) return
    link.retiring = true
    this.monitor.remove(link.socketPath)?.close()
    // The daemon removes its socket after stopping, then exits; that is the
    // confirmation, since its reply can be lost when it closes the connection first.
    const replied = client.shutdown().then(
      () => "it confirmed",
      (error: unknown) => `no reply: ${errorText(error)}`,
    )
    if (!(await socketCloses(link.socketPath, OTHER_DAEMON_ANSWER_MS))) {
      console.warn(
        `[pi-lab] old pty-daemon on ${link.socketPath} still listens ${OTHER_DAEMON_ANSWER_MS}ms after it was told to exit (${await replied}); asked again later`,
      )
      link.retiring = false
      return
    }
    this.primary.remove(link.socketPath)?.close()
    this.links.delete(link.socketPath)
    console.log(
      `[pi-lab] the old pty-daemon on ${link.socketPath} (${describeDaemon(link.identity)}) has no sessions or jobs left and exits`,
    )
  }

  /** Whether any daemon listens in the socket folder; never starts one. */
  private async anyDaemonListening(): Promise<boolean> {
    for (const socketPath of daemonSocketCandidates(this.socketDir, this.pinnedSocket, null)) {
      if (await isDaemonListening(socketPath)) return true
    }
    return false
  }

  /**
   * Whether a session runs: "alive", "gone", or "unknown" while a daemon that
   * may hold it does not answer, including a daemon that listens but did not
   * answer when it was adopted (not connected yet). Never starts a daemon when
   * none runs (then "gone"). For callers that must not act on a session that
   * may still run, such as an agent resume.
   */
  async sessionState(sessionId: string): Promise<"alive" | "gone" | "unknown"> {
    if (!this.primaryReady() && !(await this.anyDaemonListening())) return "gone"
    await this.ensureClient()
    const state = await this.primary.sessionState(sessionId)
    if (state !== "gone") return state
    for (const socketPath of daemonSocketCandidates(this.socketDir, this.pinnedSocket, null)) {
      if (this.primary.has(socketPath) || this.links.get(socketPath)?.retiring) continue
      if (await isDaemonListening(socketPath)) return "unknown"
    }
    return "gone"
  }

  /** The socket of the daemon that runs `sessionId`, as last learned; null when not known. */
  sessionSocket(sessionId: string): string | null {
    return this.primary.ownerOf(sessionId)
  }

  /** Sessions of every running daemon; never starts one when none runs. */
  async listSessionsIfRunning(): Promise<SessionInfo[]> {
    if (!this.primaryReady() && !(await this.anyDaemonListening())) return []
    return (await this.ensureClient()).list()
  }

  /**
   * The code fingerprint of this build's running daemon (the one new sessions
   * start on), or null when no daemon runs; never starts one when none runs.
   */
  async runningDaemon(): Promise<{ fingerprint: string | null } | null> {
    if (!this.primaryReady() && !(await this.anyDaemonListening())) return null
    await this.ensureClient()
    const current = this.currentLink()
    if (!current) throw new Error("no pty-daemon of this build is connected")
    return { fingerprint: current.identity.fingerprint }
  }

  /**
   * Every running daemon with its protocol, fingerprint, live session count
   * and state, this build's first (not one told to exit); never starts one
   * when none runs.
   */
  async listDaemons(): Promise<RunningDaemon[]> {
    if (!this.primaryReady() && !(await this.anyDaemonListening())) return []
    await this.ensureClient()
    const links = [...this.links.values()]
      .filter((link) => !link.retiring)
      .sort((a, b) => Number(b.current) - Number(a.current))
    // Bounded per daemon: one that does not answer is reported as last seen.
    await this.primary.list()
    return Promise.all(
      links.map(async (link) => {
        const sessions = this.primary.lastSeen(link.socketPath)
        return {
          socketPath: link.socketPath,
          protocol: link.identity.protocol,
          fingerprint: link.identity.fingerprint,
          sessions: sessions.filter((session) => session.alive).length,
          state: link.current ? ("current" as const) : ("draining" as const),
        }
      }),
    )
  }

  /**
   * Sessions whose program still runs on a draining daemon (one of another
   * build); never starts a daemon when none runs. A daemon that does not
   * answer is reported as last seen.
   */
  async drainingSessions(): Promise<SessionInfo[]> {
    if (!this.primaryReady() && !(await this.anyDaemonListening())) return []
    await this.ensureClient()
    await this.primary.list()
    return [...this.links.values()]
      .filter((link) => !link.retiring && !link.current)
      .flatMap((link) => this.primary.lastSeen(link.socketPath))
      .filter((session) => session.alive)
  }

  /**
   * Explicit Quit: ask every daemon (spawned or adopted, current or draining)
   * to stop every session and job and exit, then tear down the supervisor
   * without reconnecting. A daemon this app spawned that is not listening yet
   * is stopped by pid. It never throws and never waits past `timeoutMs`: on a
   * missing or late confirmation it warns, stops that daemon by pid when it can
   * find it, and returns so quit goes on.
   */
  async shutdownDaemon(timeoutMs: number, warn: (message: string) => void): Promise<void> {
    // Set first so the daemon closing our connections does not trigger a reconnect.
    this.disposed = true
    this.stopDrainChecks()
    const child = this.child
    const childPid = child?.process.pid ?? null
    const targets = new Set(this.links.keys())
    for (const socketPath of daemonSocketCandidates(this.socketDir, this.pinnedSocket, null)) {
      if (!targets.has(socketPath) && (await isDaemonListening(socketPath))) targets.add(socketPath)
    }
    const stops = [...targets].map((socketPath) =>
      this.shutdownOne(
        socketPath,
        child !== null && child.socketPath === socketPath ? childPid : null,
        timeoutMs,
        warn,
      ),
    )
    // A daemon this app spawned but that is not listening yet cannot be asked: stop it by pid.
    if (child !== null && childPid !== null && !targets.has(child.socketPath)) {
      stops.push(terminateProcess(childPid, 1_000))
    }
    await Promise.all(stops)
    this.dispose()
  }

  /** Ask the daemon on `socketPath` to exit; see {@link shutdownDaemon}. */
  private async shutdownOne(
    socketPath: string,
    knownPid: number | null,
    timeoutMs: number,
    warn: (message: string) => void,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs
    let pid = knownPid
    let client = this.primary.client(socketPath) ?? null
    const shutdown = (async () => {
      if (!client) {
        client = new DaemonClient(socketPath)
        await client.connect()
      }
      pid = (await client.shutdown()).pid
      // The daemon removes its socket after stopping sessions, then exits.
      while (await isDaemonListening(socketPath)) {
        if (Date.now() >= deadline) throw new Error("its socket is still listening")
        await delay(25)
      }
    })()
    await withTimeout(shutdown, timeoutMs, `no reply within ${timeoutMs}ms`).catch(
      async (error: unknown) => {
        const reason = `[pi-lab] pty-daemon on ${socketPath} did not confirm shutdown (${errorText(error)})`
        // An adopted daemon from an earlier build may ignore `shutdown` and its pid is unknown:
        // stopDaemonByPid finds it by its command line, which names our entry and this socket.
        await stopDaemonByPid(socketPath, pid).then(
          (stopped) =>
            warn(
              "error" in stopped
                ? `${reason}; ${stopped.error}, so it may still be running`
                : `${reason}; stopped pid ${stopped.pids.join(", ")} with SIGTERM, then SIGKILL`,
            ),
          (stopError: unknown) =>
            warn(`${reason}; could not stop pty-daemon: ${errorText(stopError)}`),
        )
      },
    )
    client?.close()
  }

  /**
   * Tear down the *supervisor*. By default we close our clients but deliberately
   * leave the detached daemons running so sessions survive the app quitting —
   * that is the entire reason the daemon is a separate process. When
   * {@link reapDaemonOnDispose} is set (test mode), we also reap the daemon we
   * spawned so it cannot outlive the app.
   */
  dispose(): void {
    this.disposed = true
    this.stopDrainChecks()
    this.primary.closeAll()
    this.monitor.closeAll()
    if (this.reapDaemonOnDispose) {
      this.reapDaemon()
    }
  }

  /**
   * Kill the daemon we spawned. SIGTERM (not SIGKILL) so the daemon runs its
   * shutdown handler — which SIGKILLs every PTY child and unlinks the socket —
   * before exiting; SIGKILLing the daemon directly would orphan those children
   * (each node-pty shell is its own session leader, so a group kill wouldn't
   * cascade). No-op when we adopted every daemon (no child handle).
   */
  private reapDaemon(): void {
    const pid = this.child?.process.pid
    this.child = null
    if (pid === undefined) return
    try {
      process.kill(pid, "SIGTERM")
    } catch {
      // Already gone (ESRCH) or not ours (EPERM) — nothing to reap.
    }
  }
}
