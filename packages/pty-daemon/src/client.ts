// Match daemon replies by `cid`; deliver session events to subscribers.

import { randomUUID } from "node:crypto"
import { EventEmitter } from "node:events"
import { connect, type Socket } from "node:net"
import {
  type AttachReply,
  type AttachStartFrame,
  type ClientRequest,
  type DaemonFrame,
  type DaemonReply,
  type DataEvent,
  type EchoAckEvent,
  type EchoEvent,
  type ErrorReply,
  type ExitEvent,
  encodeFrame,
  FrameDecoder,
  type InputFlags,
  type KeyInput,
  type KeyStatus,
  type ProcessExitEvent,
  type ProcessOutputEvent,
  type ProcessParams,
  type ProcessReply,
  type ProcessSnapshot,
  type ProcessSummary,
  parseDaemonFrame,
  type ResizeEvent,
  type ResumePoint,
  type SessionInfo,
} from "./protocol"

/** Raised when the daemon answers a request with an `error` reply. */
export class DaemonError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "DaemonError"
  }
}

interface PendingRequest {
  resolve: (reply: Exclude<DaemonReply, ErrorReply>) => void
  reject: (error: Error) => void
  receive?: (reply: Exclude<DaemonReply, ErrorReply>) => void
}

export interface SpawnParams {
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  /** Variable names removed from the session environment, including ones the daemon inherited. */
  unsetEnv?: string[]
  cols?: number
  rows?: number
}

/** How an attach starts; see {@link AttachStartFrame}. Bytes are decoded. */
export type AttachStart =
  | { mode: "replay"; offset: number; bytes: Buffer }
  | { mode: "snapshot"; offset: number; screen: string; bytes: Buffer }
  | { mode: "refresh"; base: ResumePoint; offset: number; screen: string; bytes: Buffer }

export interface AttachResult {
  session: SessionInfo
  generation: string
  /** Screen revision after the start is applied. */
  revision: number
  /** The PTY's ECHO and ICANON flags after the start. */
  input: InputFlags
  /** Current PTY size; a snapshot is written into a reset terminal of this size. */
  cols: number
  rows: number
  start: AttachStart
}

function decodeStart(start: AttachStartFrame): AttachStart {
  const bytes = Buffer.from(start.base64, "base64")
  switch (start.mode) {
    case "replay":
      return { mode: "replay", offset: start.offset, bytes }
    case "snapshot":
      return { mode: "snapshot", offset: start.offset, screen: start.screen, bytes }
    case "refresh":
      return {
        mode: "refresh",
        base: start.base,
        offset: start.offset,
        screen: start.screen,
        bytes,
      }
  }
}

function attachResult(reply: AttachReply): AttachResult {
  return {
    session: reply.session,
    generation: reply.generation,
    revision: reply.revision,
    input: reply.input,
    cols: reply.cols,
    rows: reply.rows,
    start: decodeStart(reply.start),
  }
}

/** Listener signatures for the client's session-scoped events. */
export interface DaemonClientEvents {
  "process-output": (event: ProcessOutputEvent) => void
  "process-exit": (event: ProcessExitEvent) => void
  data: (event: DataEvent) => void
  resize: (event: ResizeEvent) => void
  echo: (event: EchoEvent) => void
  "echo-ack": (event: EchoAckEvent) => void
  exit: (event: ExitEvent) => void
  /** Emitted when the underlying socket closes, with the daemon's reason when it gave one. */
  close: (reason: string | null) => void
}

/**
 * The daemon calls the PI Lab server makes. A {@link DaemonClient} is one
 * connection to one daemon; the server's router makes the same calls across
 * every running daemon, sending each session and job to the daemon that owns
 * it and new ones to the daemon of its own build.
 */
export interface DaemonApi {
  spawn(params: SpawnParams): Promise<SessionInfo>
  attach(
    sessionId: string,
    resume: ResumePoint | null,
    onStart?: (result: AttachResult) => void,
    preferReplay?: true,
  ): Promise<AttachResult>
  detach(sessionId: string): Promise<void>
  write(sessionId: string, data: string): Promise<void>
  writeMessage(sessionId: string, text: string): Promise<void>
  writeKey(sessionId: string, data: string, key: KeyInput): Promise<KeyStatus>
  resize(sessionId: string, cols: number, rows: number): Promise<void>
  kill(sessionId: string, signal?: string): Promise<void>
  screenText(sessionId: string): Promise<{ text: string; cols: number; rows: number }>
  list(): Promise<SessionInfo[]>
  startProcess(params: ProcessParams): Promise<ProcessSnapshot>
  listProcesses(): Promise<ProcessSummary[]>
  attachProcess(
    id: string,
    onReplay?: (snapshot: ProcessSnapshot) => void,
  ): Promise<ProcessSnapshot>
  killProcess(id: string): Promise<void>
  forgetProcess(id: string): Promise<void>
  on<E extends keyof DaemonClientEvents>(event: E, listener: DaemonClientEvents[E]): this
  on(event: string, listener: (...args: never[]) => void): this
  off(event: string, listener: (...args: never[]) => void): this
  once(event: string, listener: (...args: never[]) => void): this
}

export class DaemonClient extends EventEmitter implements DaemonApi {
  private socket: Socket | null = null
  private readonly decoder = new FrameDecoder()
  private readonly pending = new Map<string, PendingRequest>()
  /** Why the daemon closed this connection, from its `closing` frame. */
  private closingReason: string | null = null

  constructor(private readonly socketPath: string) {
    super()
  }

  /** Open the connection. Resolves once the socket is connected. */
  connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const socket = connect(this.socketPath)
      socket.setEncoding("utf8")
      const onConnect = () => {
        socket.removeListener("error", onError)
        this.socket = socket
        // Transport failures settle through close, including pending RPCs and session observers.
        socket.on("error", () => socket.destroy())
        socket.on("data", (raw: string) => this.ingest(raw))
        socket.on("close", () => this.handleClose())
        resolve()
      }
      const onError = (error: Error) => {
        socket.removeListener("connect", onConnect)
        reject(error)
      }
      socket.once("connect", onConnect)
      socket.once("error", onError)
    })
  }

  private ingest(raw: string): void {
    let decoded: unknown[]
    try {
      decoded = this.decoder.push(raw)
    } catch {
      return
    }
    for (const value of decoded) {
      const frame = parseDaemonFrame(value)
      if (frame) this.dispatch(frame)
      else this.rejectUnreadableReply(value)
    }
  }

  /** A reply this client cannot read (for example from an older daemon) fails its request. */
  private rejectUnreadableReply(value: unknown): void {
    if (typeof value !== "object" || value === null) return
    const cid = (value as { cid?: unknown }).cid
    if (typeof cid !== "string") return
    const pending = this.pending.get(cid)
    if (!pending) return
    this.pending.delete(cid)
    pending.reject(
      new DaemonError(
        "protocol-mismatch",
        "the PTY daemon sent a reply in an older protocol; restart the daemon",
      ),
    )
  }

  private dispatch(frame: DaemonFrame): void {
    if (frame.kind === "process-output" || frame.kind === "process-exit") {
      this.emit(frame.kind, frame)
      return
    }
    if (frame.kind === "data") {
      const event: DataEvent = {
        kind: "data",
        sessionId: frame.sessionId,
        generation: frame.generation,
        offset: frame.offset,
        bytes: Buffer.from(frame.base64, "base64"),
      }
      this.emit("data", event)
      this.emit(`session:${frame.sessionId}`, event)
      return
    }
    if (frame.kind === "exit") {
      this.emit(frame.kind, frame)
      this.emit(`session:${frame.sessionId}`, frame)
      return
    }
    if (frame.kind === "resize" || frame.kind === "echo" || frame.kind === "echo-ack") {
      this.emit(frame.kind, frame)
      this.emit(`session:${frame.sessionId}`, frame)
      return
    }
    if (frame.kind === "closing") {
      this.closingReason = frame.reason
      return
    }
    const pending = this.pending.get(frame.cid)
    if (!pending) return
    this.pending.delete(frame.cid)
    if (frame.kind === "error") {
      pending.reject(new DaemonError(frame.code, frame.message))
    } else {
      pending.receive?.(frame)
      pending.resolve(frame)
    }
  }

  private handleClose(): void {
    const closeError = new Error("daemon connection closed")
    for (const pending of this.pending.values()) pending.reject(closeError)
    this.pending.clear()
    this.socket = null
    this.emit("close", this.closingReason)
  }

  private request<R extends Exclude<DaemonReply, ErrorReply>>(
    build: (cid: string) => ClientRequest,
    receive?: (reply: R) => void,
  ): Promise<R> {
    const socket = this.socket
    if (!socket) return Promise.reject(new Error("client is not connected"))
    const cid = randomUUID()
    return new Promise<R>((resolve, reject) => {
      this.pending.set(cid, {
        resolve: resolve as PendingRequest["resolve"],
        reject,
        receive: receive as PendingRequest["receive"],
      })
      socket.write(encodeFrame(build(cid)))
    })
  }

  /** A bounded RPC wait also rejects explicitly when an old daemon ignores job requests. */
  private processRequest<R extends ProcessReply>(
    build: (cid: string) => ClientRequest,
    receive: ((reply: R) => void) | undefined,
  ): Promise<R> {
    let timer: ReturnType<typeof setTimeout>
    let requestId: string | undefined
    const response = this.request<R>((cid) => {
      requestId = cid
      return build(cid)
    }, receive)
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        if (requestId) this.pending.delete(requestId)
        reject(new Error("Daemon process request timed out; the running daemon may need an update"))
      }, 5000)
      timer.unref()
    })
    return Promise.race([response, timeout]).finally(() => clearTimeout(timer))
  }

  async startProcess(params: ProcessParams): Promise<ProcessSnapshot> {
    const reply = await this.processRequest<Extract<ProcessReply, { process: ProcessSnapshot }>>(
      (cid) => ({ kind: "process-start", cid, ...params }),
      undefined,
    )
    return reply.process
  }

  async listProcesses(): Promise<ProcessSummary[]> {
    const reply = await this.processRequest<Extract<ProcessReply, { kind: "process-list-ok" }>>(
      (cid) => ({ kind: "process-list", cid }),
      undefined,
    )
    return reply.processes
  }

  async attachProcess(
    id: string,
    onReplay?: (snapshot: ProcessSnapshot) => void,
  ): Promise<ProcessSnapshot> {
    const reply = await this.processRequest<Extract<ProcessReply, { process: ProcessSnapshot }>>(
      (cid) => ({ kind: "process-attach", cid, id }),
      (frame) => onReplay?.(frame.process),
    )
    return reply.process
  }

  async killProcess(id: string): Promise<void> {
    await this.processRequest((cid) => ({ kind: "process-kill", cid, id }), undefined)
  }

  async forgetProcess(id: string): Promise<void> {
    await this.processRequest((cid) => ({ kind: "process-forget", cid, id }), undefined)
  }

  /** Spawn a PTY; this connection is attached to it from offset 0. */
  async spawn(params: SpawnParams): Promise<SessionInfo> {
    const reply = await this.request<Extract<DaemonReply, { kind: "spawn-ok" }>>((cid) => ({
      kind: "spawn",
      cid,
      command: params.command,
      args: params.args,
      cwd: params.cwd,
      env: params.env,
      unsetEnv: params.unsetEnv,
      cols: params.cols,
      rows: params.rows,
    }))
    return reply.session
  }

  /**
   * Attach to a session, resuming from `resume` when the daemon still can
   * (otherwise, and for `null`, the start is a snapshot). `onStart` runs
   * synchronously at the reply boundary, before later frames in the same read.
   */
  async attach(
    sessionId: string,
    resume: ResumePoint | null,
    onStart?: (result: AttachResult) => void,
    preferReplay?: true,
  ): Promise<AttachResult> {
    const reply = await this.request<AttachReply>(
      (cid) => ({
        kind: "attach",
        cid,
        sessionId,
        resume,
        ...(preferReplay ? { preferReplay } : {}),
      }),
      onStart ? (frame) => onStart(attachResult(frame)) : undefined,
    )
    return attachResult(reply)
  }

  async detach(sessionId: string): Promise<void> {
    await this.request<Extract<DaemonReply, { kind: "detach-ok" }>>((cid) => ({
      kind: "detach",
      cid,
      sessionId,
    }))
  }

  async write(sessionId: string, data: string): Promise<void> {
    await this.request<Extract<DaemonReply, { kind: "write-ok" }>>((cid) => ({
      kind: "write",
      cid,
      sessionId,
      data,
    }))
  }

  /** Send a compose-line message: the text and Enter, in bracketed paste when the program enabled it. */
  async writeMessage(sessionId: string, text: string): Promise<void> {
    await this.request<Extract<DaemonReply, { kind: "write-ok" }>>((cid) => ({
      kind: "write",
      cid,
      sessionId,
      data: text,
      message: true,
    }))
  }

  /**
   * Write a key the user typed (at most once; see `KeyInput`). The daemon
   * sends an echo ack for a written key.
   */
  async writeKey(sessionId: string, data: string, key: KeyInput): Promise<KeyStatus> {
    const reply = await this.request<Extract<DaemonReply, { kind: "write-ok" }>>((cid) => ({
      kind: "write",
      cid,
      sessionId,
      data,
      key,
    }))
    if (reply.status === undefined)
      throw new Error("the PTY daemon did not say what it did with a key")
    return reply.status
  }

  async resize(sessionId: string, cols: number, rows: number): Promise<void> {
    await this.request<Extract<DaemonReply, { kind: "resize-ok" }>>((cid) => ({
      kind: "resize",
      cid,
      sessionId,
      cols,
      rows,
    }))
  }

  async kill(sessionId: string, signal?: string): Promise<void> {
    await this.request<Extract<DaemonReply, { kind: "kill-ok" }>>((cid) => ({
      kind: "kill",
      cid,
      sessionId,
      signal,
    }))
  }

  /** The session's visible screen as plain text, and the PTY size. */
  async screenText(sessionId: string): Promise<{ text: string; cols: number; rows: number }> {
    const reply = await this.request<Extract<DaemonReply, { kind: "screen-text-ok" }>>((cid) => ({
      kind: "screen-text",
      cid,
      sessionId,
    }))
    return { text: reply.text, cols: reply.cols, rows: reply.rows }
  }

  async list(): Promise<SessionInfo[]> {
    return (await this.listReply()).sessions
  }

  /** The protocol version the daemon speaks. A version 1 daemon does not report one. */
  async protocolVersion(): Promise<number> {
    return (await this.identity()).protocol
  }

  /**
   * The daemon's protocol version and code fingerprint. A version 1 daemon reports
   * no protocol; a daemon built before fingerprints, or run from source, reports
   * no fingerprint (null).
   */
  async identity(): Promise<{ protocol: number; fingerprint: string | null }> {
    const reply = await this.listReply()
    return {
      protocol: typeof reply.protocol === "number" ? reply.protocol : 1,
      fingerprint: typeof reply.fingerprint === "string" ? reply.fingerprint : null,
    }
  }

  private listReply(): Promise<Extract<DaemonReply, { kind: "list-ok" }>> {
    return this.request<Extract<DaemonReply, { kind: "list-ok" }>>((cid) => ({
      kind: "list",
      cid,
    }))
  }

  /**
   * Ask the daemon to stop every session and job and exit. Resolves with the
   * daemon's pid once it confirms; a daemon built before this request ignores
   * it, so callers bound the wait.
   */
  async shutdown(): Promise<{ pid: number }> {
    const reply = await this.request<Extract<DaemonReply, { kind: "shutdown-ok" }>>((cid) => ({
      kind: "shutdown",
      cid,
    }))
    return { pid: reply.pid }
  }

  /**
   * Async iterator over a single session's events. Yields `data` events and a
   * final `exit` event, after which it completes. Convenient for tests and for
   * draining a session to completion.
   */
  events(sessionId: string): AsyncIterableIterator<DataEvent | ExitEvent> {
    const queue: (DataEvent | ExitEvent)[] = []
    let resolveNext: ((result: IteratorResult<DataEvent | ExitEvent>) => void) | null = null
    let done = false

    const onEvent = (event: DataEvent | ExitEvent) => {
      if (resolveNext) {
        resolveNext({ value: event, done: false })
        resolveNext = null
      } else {
        queue.push(event)
      }
      if (event.kind === "exit") finish()
    }

    const finish = () => {
      done = true
      this.off(`session:${sessionId}`, onEvent)
      if (resolveNext) {
        resolveNext({ value: undefined, done: true })
        resolveNext = null
      }
    }

    this.on(`session:${sessionId}`, onEvent)

    const iterator: AsyncIterableIterator<DataEvent | ExitEvent> = {
      next(): Promise<IteratorResult<DataEvent | ExitEvent>> {
        const queued = queue.shift()
        if (queued) return Promise.resolve({ value: queued, done: false })
        if (done) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => {
          resolveNext = resolve
        })
      },
      return(): Promise<IteratorResult<DataEvent | ExitEvent>> {
        finish()
        return Promise.resolve({ value: undefined, done: true })
      },
      [Symbol.asyncIterator]() {
        return iterator
      },
    }
    return iterator
  }

  /** Close the socket. Pending requests reject. */
  close(): void {
    this.socket?.end()
    this.socket?.destroy()
    this.socket = null
  }

  // Narrow the inherited emitter typings for the events we actually emit.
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
