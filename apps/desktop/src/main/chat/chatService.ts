import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { agentSessions, type PiLabDatabase } from "@pi-lab/local-db"
import type { DaemonApi } from "@pi-lab/pty-daemon"
import { eq } from "drizzle-orm"
import type { ChatItem, ChatView, TerminalMenu } from "../../shared/clientApi"
import type { ActivityRegistry } from "../activity/registry"
import { parseTerminalMenu } from "../activity/terminalMenu"
import { ChatBuilder, type Wait } from "./build"
import { createClaudeTranscriptParser } from "./claudeTranscript"
import { createCodexTranscriptParser } from "./codexTranscript"
import type { TranscriptParser } from "./events"
import { readHookEvent } from "./hookEvents"
import { HOOK_DIR_VARIABLE, hookLaunchArgs } from "./hookLaunch"
import { type HookPayload, HookSpool } from "./hookSpool"
import { chatPrompt, chatState } from "./prompt"
import { TranscriptTail } from "./transcriptTail"

/** How often a shown chat view reads the transcript and the screen. */
const REFRESH_MS = 250
/** Messages longer than this, or with several lines, are sent as a bracketed paste. */
const UNFRAMED_MAX_BYTES = 512
/**
 * Wait between the message and its Enter: an agent's TUI takes an Enter in
 * the same write as a paste as part of the paste (Orca's finding).
 */
const SUBMIT_DELAY_MS = 300

/** A transcript parser per agent: only these agents have a chat view. */
const PARSERS: Record<string, () => TranscriptParser> = {
  "claude-code": createClaudeTranscriptParser,
  codex: createCodexTranscriptParser,
}

/** True for agents whose sessions can be shown as a chat. */
export function chatSupported(agentId: string): boolean {
  return agentId in PARSERS
}

export interface ChatServiceOptions {
  db: PiLabDatabase
  registry: ActivityRegistry
  getDaemonClient: () => Promise<DaemonApi>
  /** Folder for the hook folders of agent launches. */
  hookRoot: string
  /** Claude Code's configuration folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`). */
  claudeConfigDir: () => Promise<string>
  logger: Pick<Console, "warn">
}

interface ChatSession {
  agentId: string
  builder: ChatBuilder
  parser: TranscriptParser
  tail: TranscriptTail | null
  /** The tool of the last hook event while the agent waits on it. */
  hookTool: { name: string; input: unknown } | null
  listeners: Set<(view: ChatView) => void>
  timer: NodeJS.Timeout | null
  refreshing: boolean
  lastSent: string | null
}

/**
 * Chat views of terminal agent sessions. The agent keeps running in its PTY;
 * the view is drawn from its transcript file (path from its hooks, or for
 * Claude Code from its conversation id) and its hooks; what it asks is read
 * from the menu on its screen and answered with `terminal.chooseOption`.
 * Messages typed in the chat go into the same PTY.
 */
export class ChatService {
  readonly #options: ChatServiceOptions
  readonly #spool: HookSpool
  readonly #sessions = new Map<string, ChatSession>()
  /** Characters the user typed in the terminal since the last Enter, per session. */
  readonly #drafts = new Map<string, number>()
  /** Sessions whose hooks reported at least once (a sign the agent runs). */
  readonly #hooked = new Set<string>()
  /** The last send per session; the next one waits for it. */
  readonly #sending = new Map<string, Promise<unknown>>()
  /** Times each session waited for the user (left out of "Worked for"). */
  readonly #waits = new Map<string, Wait[]>()

  constructor(options: ChatServiceOptions) {
    this.#options = options
    this.#spool = new HookSpool(
      options.hookRoot,
      (sessionId, payload) => this.#onHook(sessionId, payload),
      options.logger,
    )
  }

  #unsubscribe: (() => void) | null = null

  /** Read hook folders; remove a session's folder once it has exited. */
  start(): void {
    this.#spool.start()
    this.#unsubscribe = this.#options.registry.subscribe(({ snapshot }) => {
      for (const record of snapshot.sessions) {
        if (record.state !== "exited") continue
        this.#spool.forget(record.sessionId)
        this.#drafts.delete(record.sessionId)
        this.#hooked.delete(record.sessionId)
        this.#sending.delete(record.sessionId)
        this.#waits.delete(record.sessionId)
      }
    })
  }

  dispose(): void {
    this.#unsubscribe?.()
    this.#spool.dispose()
    for (const session of this.#sessions.values()) if (session.timer) clearInterval(session.timer)
    this.#sessions.clear()
  }

  /**
   * Hook arguments and environment for a launch of `agentId` (none for agents
   * without hooks). Call {@link launched} with the key once the PTY runs.
   */
  prepareLaunch(
    agentId: string,
  ): { key: string; args: string[]; env: Record<string, string> } | null {
    const args = hookLaunchArgs(agentId)
    if (args.length === 0) return null
    const { key, dir } = this.#spool.prepare()
    return { key, args, env: { [HOOK_DIR_VARIABLE]: dir } }
  }

  launched(key: string, sessionId: string): void {
    this.#spool.launched(key, sessionId)
  }

  /** Follow what the user types in the terminal, to know when it holds an unsent draft. */
  userInput(sessionId: string, data: string): void {
    let count = this.#drafts.get(sessionId) ?? 0
    // biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences (arrows, paste marks) are not typed text.
    const text = data.replace(/\u001b\[[0-9;~?]*[A-Za-z~]|\u001bO[A-Za-z]/g, "")
    for (const character of text) {
      if (
        character === "\r" ||
        character === "\u0003" ||
        character === "\u0015" ||
        character === "\u001b"
      ) {
        count = 0
      } else if (character === "\u007f" || character === "\b") {
        count = Math.max(0, count - 1)
      } else if (character >= " " || character === "\n") {
        count += 1
      }
    }
    this.#drafts.set(sessionId, count)
  }

  /** Watch one session's chat view; the listener gets every change. */
  subscribe(sessionId: string, listener: (view: ChatView) => void): () => void {
    const session = this.#session(sessionId)
    session.listeners.add(listener)
    session.lastSent = null
    if (session.timer === null) {
      session.timer = setInterval(() => void this.#refresh(sessionId), REFRESH_MS)
    }
    void this.#refresh(sessionId)
    return () => {
      session.listeners.delete(listener)
      if (session.listeners.size === 0 && session.timer) {
        clearInterval(session.timer)
        session.timer = null
      }
    }
  }

  /**
   * Send a message into the agent's terminal, unless a menu shows or the terminal holds a
   * draft the user typed there and did not send (it would be sent with it).
   */
  send(sessionId: string, text: string): Promise<"sent" | "draft" | "prompt"> {
    // One send at a time per session: another's text must not land between a text and its Enter.
    const previous = this.#sending.get(sessionId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(() => this.#sendNow(sessionId, text))
    this.#sending.set(sessionId, next)
    return next
  }

  async #sendNow(sessionId: string, text: string): Promise<"sent" | "draft" | "prompt"> {
    const client = await this.#options.getDaemonClient()
    const screen = await client.screenText(sessionId)
    // A menu on screen would take the text's keys and Enter as an answer.
    if (parseTerminalMenu(screen.text, screen.cols) !== null) return "prompt"
    if (await this.#hasDraft(client, sessionId)) return "draft"
    // An Escape inside the text would press the key.
    const body = text.replaceAll("\u001b", "␛")
    const framed =
      /[\r\n]/.test(body) || Buffer.byteLength(body) > UNFRAMED_MAX_BYTES
        ? `\u001b[200~${body.replace(/\r?\n/g, "\r")}\u001b[201~`
        : body
    await client.write(sessionId, framed)
    await new Promise((resolve) => setTimeout(resolve, SUBMIT_DELAY_MS))
    await client.write(sessionId, "\r")
    return "sent"
  }

  async #hasDraft(client: DaemonApi, sessionId: string): Promise<boolean> {
    if ((this.#drafts.get(sessionId) ?? 0) === 0) return false
    const screen = await client.screenText(sessionId)
    // The input line shown empty: whatever was typed is gone (sent or cleared).
    if (emptyInputLine(screen.text)) {
      this.#drafts.set(sessionId, 0)
      return false
    }
    return true
  }

  #session(sessionId: string): ChatSession {
    const existing = this.#sessions.get(sessionId)
    if (existing) return existing
    const agentId = this.#agentOf(sessionId)
    const parser = (PARSERS[agentId] ?? createClaudeTranscriptParser)()
    const session: ChatSession = {
      agentId,
      builder: new ChatBuilder(),
      parser,
      tail: null,
      hookTool: null,
      listeners: new Set(),
      timer: null,
      refreshing: false,
      lastSent: null,
    }
    const remembered = this.#spool.recall(sessionId, "transcript")
    if (remembered) session.tail = new TranscriptTail(remembered)
    this.#sessions.set(sessionId, session)
    return session
  }

  #agentOf(sessionId: string): string {
    const record = this.#options.registry.get(sessionId)
    if (record) return record.agentId
    const row = this.#options.db
      .select({ agentId: agentSessions.agentId })
      .from(agentSessions)
      .where(eq(agentSessions.sessionId, sessionId))
      .get()
    return row?.agentId ?? "unknown"
  }

  #onHook(sessionId: string, payload: HookPayload): void {
    this.#hooked.add(sessionId)
    const agentId = this.#agentOf(sessionId)
    const facts = readHookEvent(agentId, payload)
    if (facts.state) {
      this.#options.registry.observeHook(sessionId, facts.state)
      this.#markWaiting(sessionId, facts.state.state === "waiting")
    }
    const session = this.#sessions.get(sessionId)
    if (facts.transcriptPath) {
      if (this.#spool.recall(sessionId, "transcript") !== facts.transcriptPath) {
        this.#spool.remember(sessionId, "transcript", facts.transcriptPath)
      }
      if (session && session.tail?.path !== facts.transcriptPath) {
        session.tail = new TranscriptTail(facts.transcriptPath)
        session.builder = new ChatBuilder()
        session.parser = (PARSERS[session.agentId] ?? createClaudeTranscriptParser)()
      }
    }
    if (session) {
      session.hookTool = facts.state?.state === "waiting" ? facts.tool : null
      void this.#refresh(sessionId)
    }
  }

  /** Open a wait when the agent starts waiting for the user, close it when it stops. */
  #markWaiting(sessionId: string, waiting: boolean): void {
    const waits = this.#waits.get(sessionId) ?? []
    const open = waits.at(-1)?.end === null
    if (waiting && !open) waits.push({ start: Date.now(), end: null })
    if (!waiting && open) {
      const last = waits.at(-1)
      if (last) last.end = Date.now()
    }
    this.#waits.set(sessionId, waits)
  }

  /** The Claude Code transcript of the session's conversation id, when there is one. */
  async #claudeTranscript(sessionId: string): Promise<string | null> {
    const row = this.#options.db
      .select({ conversationId: agentSessions.conversationId })
      .from(agentSessions)
      .where(eq(agentSessions.sessionId, sessionId))
      .get()
    if (!row?.conversationId) return null
    const projects = join(await this.#options.claudeConfigDir(), "projects")
    if (!existsSync(projects)) return null
    for (const entry of readdirSync(projects, { withFileTypes: true })) {
      const path = join(projects, entry.name, `${row.conversationId}.jsonl`)
      if (entry.isDirectory() && existsSync(path)) return path
    }
    return null
  }

  async #refresh(sessionId: string): Promise<void> {
    const session = this.#sessions.get(sessionId)
    if (!session || session.refreshing || session.listeners.size === 0) return
    session.refreshing = true
    try {
      if (session.tail === null && session.agentId === "claude-code") {
        const path = await this.#claudeTranscript(sessionId)
        if (path) session.tail = new TranscriptTail(path)
      }
      if (session.tail) {
        const { lines, reset } = session.tail.read()
        if (reset) {
          session.builder = new ChatBuilder()
          session.parser = (PARSERS[session.agentId] ?? createClaudeTranscriptParser)()
        }
        for (const line of lines) session.builder.add(session.parser.parseLine(line))
      }
      const record = this.#options.registry.get(sessionId)
      let menu: TerminalMenu | null = null
      if (record && record.state !== "exited") {
        const client = await this.#options.getDaemonClient()
        const screen = await client.screenText(sessionId)
        menu = parseTerminalMenu(screen.text, screen.cols)?.menu ?? null
      }
      // A menu on screen is a wait too (also for agents whose hooks did not report it).
      if (menu) this.#markWaiting(sessionId, true)
      else if (record?.state !== "waiting") this.#markWaiting(sessionId, false)
      const items = session.builder.items(this.#waits.get(sessionId) ?? [])
      const prompt = menu
        ? chatPrompt(
            menu,
            session.hookTool ?? session.builder.pendingTool(),
            lastAssistantText(items),
          )
        : null
      const view: ChatView = {
        sessionId,
        agentId: session.agentId,
        supported: chatSupported(session.agentId),
        state: chatState(record, prompt !== null, this.#hooked.has(sessionId) || items.length > 0),
        items,
        prompt,
      }
      const json = JSON.stringify(view)
      if (json === session.lastSent) return
      session.lastSent = json
      for (const listener of session.listeners) listener(view)
    } catch (error) {
      // A session that ended between two reads, or a daemon restarting: the next read tries again.
      this.#options.logger.warn(`[pi-lab] chat view of ${sessionId} not updated: ${String(error)}`)
    } finally {
      session.refreshing = false
    }
  }
}

/** True when the agent's input line is on the screen and holds no text. */
function emptyInputLine(screen: string): boolean {
  const lines = screen.split("\n").map((line) => line.trimEnd())
  return lines.some((line) => /^\s*[❯›>]\s*$/.test(line))
}

function lastAssistantText(items: readonly ChatItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item?.kind === "assistant") return item.text
  }
  return null
}
