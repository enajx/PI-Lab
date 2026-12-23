import { randomUUID } from "node:crypto"
import {
  existsSync,
  type FSWatcher,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { asRecord } from "./events"

/** One hook event as the agent sent it (its JSON on stdin). */
export type HookPayload = Record<string, unknown>

/** How often the folders are read again, in case a file-system event was missed. */
const RESCAN_MS = 1_000

/** File in a launch's folder that names the PTY session, written after the spawn. */
const SESSION_FILE = "session"

/**
 * The folders the hook command writes into (see `hookLaunch.ts`): one per
 * agent launch, `<root>/<launch key>/`, holding one `*.json` file per event
 * and a `session` file with the PTY session id. Events are read in the order
 * they were written (file modification time, in nanoseconds) and deleted once
 * read. A server that starts while agents run finds the folders again from
 * their `session` files and reads what was written meanwhile.
 */
export class HookSpool {
  readonly #root: string
  readonly #onEvent: (sessionId: string, payload: HookPayload) => void
  readonly #logger: Pick<Console, "warn">
  /** Launch key → PTY session id. */
  readonly #sessions = new Map<string, string>()
  #watcher: FSWatcher | null = null
  #timer: NodeJS.Timeout | null = null
  #scanning = false

  constructor(
    root: string,
    onEvent: (sessionId: string, payload: HookPayload) => void,
    logger: Pick<Console, "warn">,
  ) {
    this.#root = root
    this.#onEvent = onEvent
    this.#logger = logger
  }

  /** Read the folders now and whenever they change. */
  start(): void {
    mkdirSync(this.#root, { recursive: true })
    this.#watcher = watch(this.#root, { recursive: true }, () => this.scan())
    this.#watcher.on("error", (error) =>
      this.#logger.warn(`[pi-lab] hook folder watch failed: ${String(error)}`),
    )
    this.#timer = setInterval(() => this.scan(), RESCAN_MS)
    this.#timer.unref()
    this.scan()
  }

  dispose(): void {
    this.#watcher?.close()
    this.#watcher = null
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
  }

  /** On restart remove private context left by an interrupted launch or a finished session. */
  cleanLaunchFiles(active: ReadonlySet<string>): void {
    for (const entry of readdirSync(this.#root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const id = this.#sessions.get(entry.name)
      if (id && active.has(id)) continue
      const path = join(this.#root, entry.name, "history.txt")
      if (existsSync(path)) rmSync(path, { force: true })
      rmSync(join(this.#root, entry.name, "handoff"), { recursive: true, force: true })
      rmSync(join(this.#root, entry.name, "agy"), { recursive: true, force: true })
    }
  }

  /** A new launch's folder (created now) and its key. */
  prepare(): { key: string; dir: string } {
    const key = randomUUID()
    const dir = join(this.#root, key)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return { key, dir }
  }

  /** Tie a launch's folder to the PTY session it started. */
  launched(key: string, sessionId: string): void {
    writeFileSync(join(this.#root, key, SESSION_FILE), sessionId)
    this.#sessions.set(key, sessionId)
    this.scan()
  }

  /** Keep a small value for a session (in its folder, so it outlasts a server restart). */
  remember(sessionId: string, name: string, value: string): void {
    const key = this.#keyOf(sessionId)
    if (key !== null) writeFileSync(join(this.#root, key, name), value)
  }

  /** A value kept with {@link remember}, or null. */
  recall(sessionId: string, name: string): string | null {
    const key = this.#keyOf(sessionId)
    if (key === null) return null
    const file = join(this.#root, key, name)
    return existsSync(file) ? readFileSync(file, "utf8") : null
  }

  #keyOf(sessionId: string): string | null {
    for (const [key, id] of this.#sessions) if (id === sessionId) return key
    return null
  }

  /** Only a session with a pending hook folder needs a final read. */
  has(sessionId: string): boolean {
    return this.#keyOf(sessionId) !== null
  }

  /** Remove the folder of a session that ended. */
  forget(sessionId: string): void {
    for (const [key, id] of this.#sessions) {
      if (id !== sessionId) continue
      this.#sessions.delete(key)
      rmSync(join(this.#root, key), { recursive: true, force: true })
    }
  }

  /** Read every waiting event file, oldest first, and delete it. */
  scan(): void {
    if (this.#scanning || !existsSync(this.#root)) return
    this.#scanning = true
    try {
      for (const key of readdirSync(this.#root)) {
        const dir = join(this.#root, key)
        const sessionId = this.#sessionOf(key, dir)
        if (sessionId === null) continue
        const files = readdirSync(dir)
          .filter((name) => name.endsWith(".json"))
          .map((name) => {
            const path = join(dir, name)
            return { path, written: statSync(path, { bigint: true }).mtimeNs }
          })
          .sort((left, right) => (left.written < right.written ? -1 : 1))
        for (const file of files) {
          const text = readFileSync(file.path, "utf8")
          rmSync(file.path, { force: true })
          const payload = parsePayload(text)
          if (payload === null) {
            this.#logger.warn(`[pi-lab] hook event is not a JSON object: ${text.slice(0, 200)}`)
            continue
          }
          this.#onEvent(sessionId, payload)
        }
      }
    } finally {
      this.#scanning = false
    }
  }

  #sessionOf(key: string, dir: string): string | null {
    const known = this.#sessions.get(key)
    if (known) return known
    const file = join(dir, SESSION_FILE)
    if (!existsSync(file)) return null
    const sessionId = readFileSync(file, "utf8").trim()
    if (sessionId.length === 0) return null
    this.#sessions.set(key, sessionId)
    return sessionId
  }
}

/**
 * The event's JSON object, or null when the file holds something else. The
 * file comes from another program, so a parse error is reported by the
 * caller (logged) instead of stopping the server's timer.
 */
function parsePayload(text: string): HookPayload | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith("{")) return null
  try {
    return asRecord(JSON.parse(trimmed))
  } catch {
    return null
  }
}
