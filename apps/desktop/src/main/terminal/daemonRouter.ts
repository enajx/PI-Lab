import { EventEmitter } from "node:events"
import type {
  AttachResult,
  DaemonApi,
  DaemonClient,
  DaemonClientEvents,
  DataEvent,
  EchoAckEvent,
  EchoEvent,
  ExitEvent,
  KeyInput,
  KeyStatus,
  ProcessExitEvent,
  ProcessOutputEvent,
  ProcessParams,
  ProcessSnapshot,
  ProcessSummary,
  ResizeEvent,
  ResumePoint,
  SessionInfo,
  SpawnParams,
} from "@pi-lab/pty-daemon"

/**
 * The daemon calls of the PI Lab server, made over one connection to each
 * running PTY daemon: the daemon of this build (current) and any older ones
 * that keep their sessions until those end (draining). A session or job goes
 * to the daemon that owns it; new sessions and jobs go to the current daemon.
 * Owners are learned from spawn replies and lists; an id no daemon lists goes
 * to the current daemon, which answers `unknown-session` or `unknown-process`.
 *
 * Calls that wait on every daemon (`list`, `listProcesses`) give each one
 * `answerMs` to answer. A daemon that does not answer in time is skipped for
 * that call: its sessions and jobs are reported as last seen (not as gone),
 * calls for them fail at once, and {@link DaemonRouter.sessionState} says
 * "unknown", until it answers again. It is never stopped for this.
 *
 * Events of every connection are passed on in order, as a {@link DaemonClient}
 * emits them. `close` is emitted when any connection closes on its own (not
 * through {@link DaemonRouter.remove}); observers then attach again through the
 * supervisor, which reconnects.
 */
export class DaemonRouter extends EventEmitter implements DaemonApi {
  private readonly clients = new Map<string, DaemonClient>()
  private readonly unwire = new Map<string, () => void>()
  private currentPath: string | null = null
  /** Session id -> socket path of the daemon that owns it. */
  private readonly sessionOwners = new Map<string, string>()
  /** Job id -> socket path of the daemon that owns it. */
  private readonly jobOwners = new Map<string, string>()
  /** Daemons whose last list did not come in time, by socket path. */
  private readonly unanswered = new Set<string>()
  /** Each daemon's sessions and jobs as it last listed them. */
  private readonly lastSessions = new Map<string, SessionInfo[]>()
  private readonly lastJobs = new Map<string, ProcessSummary[]>()

  /**
   * `onClosed` runs first when a connection closes on its own and says whether
   * the close is passed on to observers (false for a daemon told to exit).
   */
  constructor(
    private readonly onClosed: (socketPath: string, reason: string | null) => boolean,
    private readonly answerMs: number,
  ) {
    super()
  }

  /** Route through `client` to the daemon on `socketPath`; `current` takes new sessions. */
  add(socketPath: string, client: DaemonClient, current: boolean): void {
    this.remove(socketPath)?.close()
    this.clients.set(socketPath, client)
    if (current) this.currentPath = socketPath
    const session =
      (kind: "data" | "exit" | "resize" | "echo" | "echo-ack") =>
      (event: DataEvent | ExitEvent | ResizeEvent | EchoEvent | EchoAckEvent) => {
        this.emit(kind, event)
        this.emit(`session:${event.sessionId}`, event)
      }
    const listeners = {
      data: session("data"),
      exit: session("exit"),
      resize: session("resize"),
      echo: session("echo"),
      "echo-ack": session("echo-ack"),
      "process-output": (event: ProcessOutputEvent) => this.emit("process-output", event),
      "process-exit": (event: ProcessExitEvent) => this.emit("process-exit", event),
      close: (reason: string | null) => {
        this.forget(socketPath)
        if (this.onClosed(socketPath, reason)) this.emit("close", reason)
      },
    }
    for (const [event, listener] of Object.entries(listeners)) client.on(event, listener)
    this.unwire.set(socketPath, () => {
      for (const [event, listener] of Object.entries(listeners)) client.off(event, listener)
    })
  }

  /**
   * Stop routing to the daemon on `socketPath` without emitting `close`, and
   * return its connection for the caller to use or close.
   */
  remove(socketPath: string): DaemonClient | undefined {
    const client = this.clients.get(socketPath)
    this.unwire.get(socketPath)?.()
    this.forget(socketPath)
    return client
  }

  /** The socket of the daemon that owns `sessionId`, or null when not known. */
  ownerOf(sessionId: string): string | null {
    return this.sessionOwners.get(sessionId) ?? null
  }

  has(socketPath: string): boolean {
    return this.clients.has(socketPath)
  }

  /** The open connection to the daemon on `socketPath`, if any. */
  client(socketPath: string): DaemonClient | undefined {
    return this.clients.get(socketPath)
  }

  /** The sessions the daemon on `socketPath` listed last (see {@link list}). */
  lastSeen(socketPath: string): SessionInfo[] {
    return this.lastSessions.get(socketPath) ?? []
  }

  /** Close every connection; each close is reported like any other. */
  closeAll(): void {
    for (const client of [...this.clients.values()]) client.close()
  }

  private forget(socketPath: string): void {
    this.clients.delete(socketPath)
    this.unanswered.delete(socketPath)
    this.lastSessions.delete(socketPath)
    this.lastJobs.delete(socketPath)
    this.unwire.delete(socketPath)
    if (this.currentPath === socketPath) this.currentPath = null
  }

  private current(): { socketPath: string; client: DaemonClient } {
    const client = this.currentPath === null ? undefined : this.clients.get(this.currentPath)
    if (this.currentPath === null || !client) throw new Error("client is not connected")
    return { socketPath: this.currentPath, client }
  }

  /** The connections, the current daemon's first. */
  private ordered(): [string, DaemonClient][] {
    return [...this.clients].sort(([a], [b]) =>
      a === this.currentPath ? -1 : b === this.currentPath ? 1 : 0,
    )
  }

  /** The connection to `socketPath`, or an error at once when that daemon does not answer. */
  private answering(socketPath: string): DaemonClient | undefined {
    if (this.unanswered.has(socketPath)) {
      throw new Error(`the pty-daemon on ${socketPath} does not answer; its sessions are unknown`)
    }
    return this.clients.get(socketPath)
  }

  private async sessionClient(sessionId: string): Promise<DaemonClient> {
    const known = this.sessionOwners.get(sessionId)
    const client = known === undefined ? undefined : this.answering(known)
    if (client) return client
    await this.list()
    const found = this.sessionOwners.get(sessionId)
    return (found === undefined ? undefined : this.answering(found)) ?? this.current().client
  }

  private async jobClient(id: string): Promise<DaemonClient> {
    const known = this.jobOwners.get(id)
    const client = known === undefined ? undefined : this.answering(known)
    if (client) return client
    await this.listProcesses()
    const found = this.jobOwners.get(id)
    return (found === undefined ? undefined : this.answering(found)) ?? this.current().client
  }

  /**
   * `call`, or null when it fails because `client`'s connection closed during
   * it (the daemon exited or dropped it; the close is reported to observers).
   */
  private unlessClosed<T>(client: DaemonClient, call: Promise<T>): Promise<T | null> {
    return call.catch((error: unknown) => {
      if ([...this.clients.values()].includes(client)) throw error
      return null
    })
  }

  /**
   * `call`'s answer, or null when the daemon on `socketPath` does not answer
   * within `answerMs` (it is then marked as not answering until it does).
   */
  private async timely<T>(socketPath: string, call: Promise<T>): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.answerMs)
      timer.unref()
    })
    const answer = await Promise.race([call.then((value) => ({ value })), late]).finally(() =>
      clearTimeout(timer),
    )
    if (answer === null) {
      if (!this.unanswered.has(socketPath)) {
        console.warn(
          `[pi-lab] the pty-daemon on ${socketPath} did not answer within ${this.answerMs}ms; its sessions are unknown until it does`,
        )
      }
      this.unanswered.add(socketPath)
      return null
    }
    this.unanswered.delete(socketPath)
    return answer.value
  }

  /**
   * Whether a session runs: "alive" or "gone" when every daemon answered,
   * "unknown" when it may run on a daemon that does not answer.
   */
  async sessionState(sessionId: string): Promise<"alive" | "gone" | "unknown"> {
    await this.list()
    const owner = this.sessionOwners.get(sessionId)
    if (owner !== undefined && this.unanswered.has(owner)) return "unknown"
    const session =
      owner === undefined
        ? undefined
        : this.lastSessions.get(owner)?.find((entry) => entry.id === sessionId)
    if (session?.alive) return "alive"
    return this.unanswered.size > 0 ? "unknown" : "gone"
  }

  /** Record what one daemon listed: the ids it owns now, and no others. */
  private learn(owners: Map<string, string>, socketPath: string, ids: string[]): void {
    for (const [id, owner] of owners) if (owner === socketPath) owners.delete(id)
    for (const id of ids) owners.set(id, socketPath)
  }

  async spawn(params: SpawnParams): Promise<SessionInfo> {
    const { socketPath, client } = this.current()
    const session = await client.spawn(params)
    this.sessionOwners.set(session.id, socketPath)
    return session
  }

  async attach(
    sessionId: string,
    resume: ResumePoint | null,
    onStart?: (result: AttachResult) => void,
    preferReplay?: true,
  ): Promise<AttachResult> {
    return (await this.sessionClient(sessionId)).attach(sessionId, resume, onStart, preferReplay)
  }

  async detach(sessionId: string): Promise<void> {
    await (await this.sessionClient(sessionId)).detach(sessionId)
  }

  async write(sessionId: string, data: string): Promise<void> {
    await (await this.sessionClient(sessionId)).write(sessionId, data)
  }

  async writeMessage(sessionId: string, text: string): Promise<void> {
    await (await this.sessionClient(sessionId)).writeMessage(sessionId, text)
  }

  async writeKey(sessionId: string, data: string, key: KeyInput): Promise<KeyStatus> {
    return (await this.sessionClient(sessionId)).writeKey(sessionId, data, key)
  }

  async resize(sessionId: string, cols: number, rows: number): Promise<void> {
    await (await this.sessionClient(sessionId)).resize(sessionId, cols, rows)
  }

  async kill(sessionId: string, signal?: string): Promise<void> {
    await (await this.sessionClient(sessionId)).kill(sessionId, signal)
  }

  async screenText(sessionId: string): Promise<{ text: string; cols: number; rows: number }> {
    return (await this.sessionClient(sessionId)).screenText(sessionId)
  }

  /** Every daemon's sessions, the current daemon's first (as last seen for one that does not answer). */
  async list(): Promise<SessionInfo[]> {
    const lists = await Promise.all(
      this.ordered().map(async ([socketPath, client]) => {
        const sessions = await this.timely(socketPath, this.unlessClosed(client, client.list()))
        if (sessions === null) return this.lastSessions.get(socketPath) ?? []
        this.lastSessions.set(socketPath, sessions)
        this.learn(
          this.sessionOwners,
          socketPath,
          sessions.map((session) => session.id),
        )
        return sessions
      }),
    )
    return lists.flat()
  }

  async startProcess(params: ProcessParams): Promise<ProcessSnapshot> {
    const { socketPath, client } = this.current()
    const job = await client.startProcess(params)
    this.jobOwners.set(job.id, socketPath)
    return job
  }

  /** Every daemon's jobs, the current daemon's first (as last seen for one that does not answer). */
  async listProcesses(): Promise<ProcessSummary[]> {
    const lists = await Promise.all(
      this.ordered().map(async ([socketPath, client]) => {
        const jobs = await this.timely(
          socketPath,
          this.unlessClosed(client, client.listProcesses()),
        )
        if (jobs === null) return this.lastJobs.get(socketPath) ?? []
        this.lastJobs.set(socketPath, jobs)
        this.learn(
          this.jobOwners,
          socketPath,
          jobs.map((job) => job.id),
        )
        return jobs
      }),
    )
    return lists.flat()
  }

  async attachProcess(
    id: string,
    onReplay?: (snapshot: ProcessSnapshot) => void,
  ): Promise<ProcessSnapshot> {
    return (await this.jobClient(id)).attachProcess(id, onReplay)
  }

  async killProcess(id: string): Promise<void> {
    await (await this.jobClient(id)).killProcess(id)
  }

  async forgetProcess(id: string): Promise<void> {
    await (await this.jobClient(id)).forgetProcess(id)
  }

  // Narrow the inherited emitter typings for the events passed on.
  override on<E extends keyof DaemonClientEvents>(event: E, listener: DaemonClientEvents[E]): this
  override on(event: string, listener: (...args: never[]) => void): this
  override on(event: string, listener: (...args: never[]) => void): this {
    return super.on(event, listener as (...args: unknown[]) => void)
  }

  override off(event: string, listener: (...args: never[]) => void): this {
    return super.off(event, listener as (...args: unknown[]) => void)
  }

  override once(event: string, listener: (...args: never[]) => void): this {
    return super.once(event, listener as (...args: unknown[]) => void)
  }
}
