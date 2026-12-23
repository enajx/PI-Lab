import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { asRecord } from "../events"
import { handshake } from "./handshake"
import type { Launch } from "./protocol"

type Params = Record<string, unknown>
type Handler = (method: string, params: Params, id: string | number | undefined) => void
interface Pending {
  resolve: (result: Params) => void
  reject: (error: Error) => void
}

/** Bidirectional newline-delimited RPC. The two sides have independent request ids. */
export class Rpc {
  readonly #child: ChildProcessWithoutNullStreams
  readonly #pending = new Map<number, Pending>()
  readonly #exited: Promise<void>
  readonly #header: Params
  readonly #closed: (message: string) => void
  #next = 1
  #failure: Error | null = null
  constructor(
    launch: Launch,
    args: string[],
    jsonrpc: boolean,
    receive: Handler,
    closed: (message: string) => void,
  ) {
    this.#header = jsonrpc ? { jsonrpc: "2.0" } : {}
    this.#closed = closed
    const child = spawn(launch.executable, args, {
      cwd: launch.cwd,
      env: launch.env,
      stdio: "pipe",
    })
    this.#child = child
    this.#exited = new Promise((resolve) => child.once("close", () => resolve()))
    child.stderr.resume()
    child.on("error", (error) => this.#fail(error))
    child.stdin.on("error", (error) => this.#fail(error))
    child.stdout.on("error", (error) => this.#fail(error))
    child.once("close", (code, signal) => this.#fail(new Error(`Agent exited: ${signal ?? code}`)))
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on("line", (line) => {
      if (this.#failure || !line.trim()) return
      try {
        const data = asRecord(JSON.parse(line))
        if (!data) throw new Error("Invalid agent response")
        const { method, id } = data
        if (typeof method === "string") {
          receive(
            method,
            asRecord(data.params) ?? {},
            typeof id === "string" || typeof id === "number" ? id : undefined,
          )
          return
        }
        if (typeof id !== "number") throw new Error("Missing response id")
        const pending = this.#pending.get(id)
        if (!pending) return
        this.#pending.delete(id)
        const error = asRecord(data.error)
        if (error)
          pending.reject(Object.assign(new Error(String(error.message)), { code: error.code }))
        else if ("result" in data) pending.resolve(asRecord(data.result) ?? {})
        else pending.reject(new Error("Missing RPC result"))
      } catch (error) {
        this.#fail(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }
  #fail(error: Error): void {
    if (this.#failure) return
    this.#failure = error
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
    if (this.#child.exitCode === null) this.#child.kill()
    this.#closed(error.message)
  }
  #write(data: Params): void {
    if (this.#failure) throw this.#failure
    this.#child.stdin.write(`${JSON.stringify({ ...this.#header, ...data })}\n`)
  }
  request(method: string, params: unknown): Promise<Params> {
    const pending = new Promise<Params>((resolve, reject) => {
      const id = this.#next++
      this.#write({ id, method, params })
      this.#pending.set(id, { resolve, reject })
    })
    // session/prompt can wait for the user, including while an approval is open.
    return method === "session/prompt" ? pending : handshake(method, pending)
  }
  notify(method: string, params: unknown): void {
    this.#write({ method, params })
  }
  respond(id: string | number, result: unknown): void {
    this.#write({ id, result })
  }
  reject(id: string | number, message: string): void {
    this.#write({ id, error: { code: -32601, message } })
  }
  async close(): Promise<void> {
    this.#child.stdin.end()
    const kill = setTimeout(() => this.#child.kill("SIGKILL"), 2000)
    await this.#exited
    clearTimeout(kill)
  }
}
