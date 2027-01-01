import { existsSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { agentSessions, type PiLabDatabase } from "@pi-lab/local-db"
import type { DaemonApi } from "@pi-lab/pty-daemon"
import { isPiAgent } from "@pi-lab/shared"
import type Database from "better-sqlite3"
import { eq, ne } from "drizzle-orm"
import type { ChatItem, ChatView, TerminalMenu } from "../../shared/clientApi"
import type { ActivityRegistry } from "../activity/registry"
import { parseTerminalMenu } from "../activity/terminalMenu"
import { agyTranscriptPath } from "./agyHooks"
import { createAgyTranscriptParser } from "./agyTranscript"
import { ChatBuilder, type Wait } from "./build"
import type { ChatRecorder } from "./chatRecorder"
import { createClaudeTranscriptParser } from "./claudeTranscript"
import { createCodexTranscriptParser } from "./codexTranscript"
import type { TranscriptParser } from "./events"
import type { HandoffFiles } from "./handoffFiles"
import { readHookEvent } from "./hookEvents"
import { HOOK_DIR_VARIABLE, hookLaunchArgs } from "./hookLaunch"
import { type HookPayload, HookSpool } from "./hookSpool"
import { createOpencodeTranscriptParser, OpencodeTranscript } from "./opencodeTranscript"
import { piHookArgs } from "./piHooks"
import { createPiTranscriptParser, findPiTranscript } from "./piTranscript"
import { chatPrompt, chatState } from "./prompt"
import { TranscriptTail } from "./transcriptTail"

/** Where a chat's events come from: a transcript file, or OpenCode's database. */
type TranscriptSource = Pick<TranscriptTail, "path" | "read">

/** How often a shown chat view reads the transcript and the screen. */
const REFRESH_MS = 250
/** Messages longer than this, or with several lines, are sent as a bracketed paste. */
const UNFRAMED_MAX_BYTES = 512
/**
 * Sending follows Orca (`native-chat-runtime-send.ts`, `native-chat-paste-landed.ts`):
 * the text, then Enter as a separate write once the agent's input line shows
 * the whole text, unchanged across two reads. An Enter that comes while the
 * agent still takes the text in joins it as a new line (Codex's paste-burst
 * handling).
 */
const SUBMIT_DELAY_MS = 500
const LINE_POLL_MS = 100
/** After this, Enter goes anyway. */
const LANDED_MAX_WAIT_MS = 5_000
/** How long the text may stay in the input line after Enter before the send counts as failed. */
const SUBMITTED_MAX_WAIT_MS = 3_000

/** A transcript parser per agent: only these agents have a chat view. */
export const PARSERS: Record<string, () => TranscriptParser> = {
  "claude-code": createClaudeTranscriptParser,
  codex: createCodexTranscriptParser,
  gemini: createAgyTranscriptParser,
  opencode: createOpencodeTranscriptParser,
  pi: createPiTranscriptParser,
  omp: createPiTranscriptParser,
}

/** Agents with hooks installed in settings or loaded through the environment. */
const HOOKS_OUTSIDE_ARGV = new Set(["codex", "claude-code", "gemini", "opencode"])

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
  /** agy's home (`GEMINI_HOME`, else `~/.gemini`). */
  agyHomeDir: () => Promise<string>
  /** Default session folder when the launch hook has not reported a path yet. */
  piSessionsDir?: (agentId: "pi" | "omp") => Promise<string>
  /** OpenCode's database file (`opencode debug paths db`), where its sessions are. */
  opencodeDatabase: () => Promise<string>
  logger: Pick<Console, "warn">
}

interface ChatSession {
  agentId: string
  builder: ChatBuilder
  parser: TranscriptParser
  tail: TranscriptSource | null
  /** The tool of the last hook event while the agent waits on it. */
  hookTool: { name: string; input: unknown } | null
  listeners: Set<(view: ChatView) => void>
  timer: NodeJS.Timeout | null
  refreshing: boolean
  lastSent: string | null
  /** OpenCode only: why its database could not be found (logged once; no retry for this view). */
  transcriptError: string | null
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
  /** Sessions whose last chat message stayed in the agent's input line (not sent). */
  readonly #unsent = new Set<string>()
  /** The input line as it showed before the last send (squashed). */
  readonly #idleLine = new Map<string, string>()
  /** When each session's last turn started, by its hooks (UserPromptSubmit, agy's PreInvocation). */
  readonly #turnStartedAt = new Map<string, number>()
  /** The last send per session; the next one waits for it. */
  readonly #sending = new Map<string, Promise<unknown>>()
  /** Times each session waited for the user (left out of "Worked for"). */
  readonly #waits = new Map<string, Wait[]>()
  /** OpenCode's database file, once asked (see `#opencodeDatabase`). */
  #opencodeDatabasePath: Promise<string> | null = null

  constructor(options: ChatServiceOptions) {
    this.#options = options
    this.#spool = new HookSpool(
      options.hookRoot,
      (sessionId, payload) => this.#onHook(sessionId, payload),
      options.logger,
    )
  }

  #unsubscribe: (() => void) | null = null

  #recorder: ChatRecorder | null = null
  readonly #finishing = new Set<string>()
  readonly #historyListeners = new Set<() => void>()

  /** Check before stopping the terminal so a rejected switch leaves it running. */
  assertCanStructure(sessionId: string, agentId: string, conversationId: string): void {
    if (!this.#recorder) throw Error("Structured chat requires chat saving.")
    this.#recorder.assertCanStructure(sessionId, agentId, conversationId)
  }

  /** Include buffered terminal output before the first structured message. */
  async flushTerminal(sessionId: string, agentId: string, conversationId: string): Promise<void> {
    this.#spool.scan()
    await this.#recorder?.record(sessionId, conversationId, null, true)
    this.assertCanStructure(sessionId, agentId, conversationId)
    this.historyChanged()
  }

  /** Persist the boundary before starting a new terminal in the same conversation. */
  async markStructuredEnd(
    sessionId: string,
    agentId: string,
    conversationId: string,
  ): Promise<void> {
    if (!this.#recorder) throw Error("Structured chat requires chat saving.")
    await this.#recorder.markStructuredEnd(sessionId, agentId, conversationId)
    this.historyChanged()
  }

  /** Watch link and stop changes even when the terminal is shown. No transcript polling. */
  onHistoryChange(listener: () => void): () => void {
    this.#historyListeners.add(listener)
    return () => this.#historyListeners.delete(listener)
  }

  /** A new link can change both the source and the target. */
  historyChanged(): void {
    for (const listener of this.#historyListeners) listener()
  }

  /** An agent attached to a task may never write another transcript line. */
  async attachTask(sessionId: string, task: { relPath: string; id: string }): Promise<void> {
    const recorder = this.#recorder
    if (!recorder) return
    await recorder
      .attachTask(sessionId, this.currentConversation(sessionId), task)
      .catch((error) => recorder.fail(error))
    this.historyChanged()
  }

  /** The flag stays with the terminal across a PI Lab restart. */
  usageLimit(sessionId: string): boolean {
    return this.#spool.recall(sessionId, "usage-limit") === "1"
  }

  /** Read the same private database the server writes, even when saving is switched off. */
  get database(): Database.Database | null {
    return this.#recorder?.sqlite ?? null
  }

  /** A terminal can switch conversations after launch, for example with /clear. */
  currentConversation(sessionId: string): string | null {
    return this.#spool.recall(sessionId, "conversation") ?? this.#conversationOf(sessionId)
  }

  /** Drain the last hook events before throwing away the transcript location. */
  start(recorder: ChatRecorder | null): void {
    this.#recorder = recorder
    const active = this.#options.db
      .select({ id: agentSessions.sessionId })
      .from(agentSessions)
      .where(ne(agentSessions.state, "exited"))
      .all()
      .map((row) => row.id)
    if (recorder)
      void recorder
        .start(this.#spool, active)
        .then(() => this.historyChanged())
        .catch((error) => recorder.fail(error))
    this.#spool.start()
    this.#spool.cleanLaunchFiles(new Set(active))
    this.#unsubscribe = this.#options.registry.subscribe(({ snapshot }) => {
      for (const record of snapshot.sessions) {
        if (record.state === "exited") this.#finish(record.sessionId)
      }
    })
  }

  /** Flush a stopped session once, including a CLI that exited while the daemon attached. */
  #finish(id: string): void {
    const recorder = this.#recorder
    if (this.#finishing.has(id) || !this.#spool.has(id)) return
    this.#finishing.add(id)
    this.#spool.scan()
    const finish = () => {
      this.#finishing.delete(id)
      this.#spool.forget(id)
      this.historyChanged()
    }
    if (recorder)
      void recorder
        .record(id, this.#spool.recall(id, "conversation"), null, true)
        .then(() => recorder.finished(id))
        .catch((error) => recorder.fail(error))
        .finally(finish)
    else finish()
    this.#drafts.delete(id)
    this.#hooked.delete(id)
    this.#unsent.delete(id)
    this.#idleLine.delete(id)
    this.#turnStartedAt.delete(id)
    this.#sending.delete(id)
    this.#waits.delete(id)
  }

  dispose(): void {
    this.#unsubscribe?.()
    this.#recorder?.close()
    this.#spool.dispose()
    this.#historyListeners.clear()
    for (const session of this.#sessions.values()) if (session.timer) clearInterval(session.timer)
    this.#sessions.clear()
  }

  /**
   * Hook arguments and environment for a launch of `agentId` (none for agents
   * without hooks). Call {@link launched} with the key once the PTY runs.
   */
  prepareLaunch(
    agentId: string,
    history?: string,
  ): { key: string; args: string[]; env: Record<string, string>; historyPath?: string } | null {
    const args = hookLaunchArgs(agentId)
    if (!isPiAgent(agentId) && !HOOKS_OUTSIDE_ARGV.has(agentId)) return null
    const { key, dir } = this.#spool.prepare()
    // A nested Claude or Codex must not claim another agent's folder.
    if (agentId !== "codex" && agentId !== "claude-code")
      writeFileSync(join(dir, ".owner"), `${agentId}\n`, { mode: 0o600, flag: "wx" })
    if (isPiAgent(agentId)) args.push(...piHookArgs(dir))
    if (history !== undefined) {
      const historyPath = join(dir, "history.txt")
      writeFileSync(historyPath, history, { mode: 0o600, flag: "wx" })
      return { key, args, env: { [HOOK_DIR_VARIABLE]: dir }, historyPath }
    }
    return { key, args, env: { [HOOK_DIR_VARIABLE]: dir } }
  }

  launched(key: string, sessionId: string, workingDir: string, handoff?: HandoffFiles): void {
    this.#spool.launched(key, sessionId)
    this.#spool.remember(sessionId, "working-dir", workingDir)
    const recorder = this.#recorder
    if (recorder) void recorder.launched(sessionId, handoff).catch((error) => recorder.fail(error))
    // The activity monitor can retire an exited PTY before this folder was bound to it.
    const status = this.#options.db
      .select({ state: agentSessions.state })
      .from(agentSessions)
      .where(eq(agentSessions.sessionId, sessionId))
      .get()
    if (status?.state === "exited") this.#finish(sessionId)
  }

  /** Follow what the user types in the terminal, to know when it holds an unsent draft. */
  userInput(sessionId: string, data: string): void {
    this.#drafts.set(sessionId, typedCount(this.#drafts.get(sessionId) ?? 0, data))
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
   * The agent's last text message in the session, read from its transcript
   * now. Rejects when the chat view does not come within 15 s.
   */
  lastAssistantMessage(sessionId: string): Promise<string | null> {
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        stop()
        reject(new Error(`No chat view of session ${sessionId}`))
      }, 15_000)
      const stop = this.subscribe(sessionId, (view) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        queueMicrotask(stop)
        resolve(lastAssistantText(view.items))
      })
    })
  }

  /**
   * Send a message into the agent's terminal, unless a menu shows or the terminal holds a
   * draft the user typed there and did not send (it would be sent with it).
   */
  send(sessionId: string, text: string, onEnter: () => void): Promise<SendStatus> {
    // One send at a time per session: another's text must not land between a text and its Enter.
    const previous = this.#sending.get(sessionId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(() => this.#sendNow(sessionId, text, onEnter))
    this.#sending.set(sessionId, next)
    return next
  }

  async #sendNow(sessionId: string, text: string, onEnter: () => void): Promise<SendStatus> {
    // Oh My Pi takes text typed into a tool approval as a denial and a new instruction.
    const agentId = this.#agentOf(sessionId)
    if (agentId === "omp" && this.#waits.get(sessionId)?.at(-1)?.end === null)
      throw Error("Answer the tool prompt in the terminal view before sending another message.")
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
    const inputLine = async (): Promise<string | null> =>
      inputLineText((await client.screenText(sessionId)).text, agentId)
    // The input line as it shows with nothing typed (empty, or a placeholder or
    // suggestion the screen text cannot tell from typed text).
    const idle = squash((await inputLine()) ?? "")
    this.#idleLine.set(sessionId, idle)
    await client.write(sessionId, framed)
    await sleep(SUBMIT_DELAY_MS)
    // Enter once the text has landed in the input line.
    const landed = await waitForText(inputLine, body, {
      pollMs: LINE_POLL_MS,
      maxWaitMs: LANDED_MAX_WAIT_MS,
    })
    if (!landed.shown) {
      // Enter goes anyway; the line read helps find why the text did not show.
      this.#options.logger.warn(
        `[pi-lab] chat send: the text did not show in the input line of ${sessionId} within ${LANDED_MAX_WAIT_MS} ms; last line read: ${JSON.stringify(landed.lastLine?.slice(0, 200) ?? null)}`,
      )
    }
    const enteredAt = Date.now()
    const before = this.#options.registry.get(sessionId)
    onEnter()
    await client.write(sessionId, "\r")
    // Show Working at once, not at the next read of the view.
    void this.#refresh(sessionId)
    // Sent once the agent's turn started (a hook says so) or the input line is
    // back to how it was before the send. Text that is merely different (an
    // agent's completion changed it, and Enter went to its popup) is not sent.
    const submittedBy = Date.now() + SUBMITTED_MAX_WAIT_MS
    for (;;) {
      await sleep(LINE_POLL_MS)
      const line = await inputLine()
      if (
        (this.#turnStartedAt.get(sessionId) ?? 0) >= enteredAt ||
        line === null ||
        squash(line) === "" ||
        squash(line) === idle
      ) {
        this.#unsent.delete(sessionId)
        return "sent"
      }
      if (Date.now() >= submittedBy) break
    }
    // Still in the input line: the next send must not be added to it, and the
    // turn the Enter armed did not start.
    this.#unsent.add(sessionId)
    if (before && before.state === "waiting") {
      this.#options.registry.undoSubmit(sessionId, before)
    }
    return "not-sent"
  }

  /**
   * True when the agent's input line holds text the user typed in the terminal,
   * or a chat message that was not sent, and does not show empty.
   */
  async #hasDraft(client: DaemonApi, sessionId: string): Promise<boolean> {
    if ((this.#drafts.get(sessionId) ?? 0) === 0 && !this.#unsent.has(sessionId)) return false
    const screen = await client.screenText(sessionId)
    const line = inputLineText(screen.text, this.#agentOf(sessionId))
    // The input line shown empty, or as it was before the last send: whatever
    // was typed is gone (sent or cleared).
    if (line === "" || (line !== null && squash(line) === this.#idleLine.get(sessionId))) {
      this.#drafts.set(sessionId, 0)
      this.#unsent.delete(sessionId)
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
      transcriptError: null,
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
    const agentId = this.#agentOf(sessionId)
    const facts = readHookEvent(agentId, payload)
    // OpenCode's plugin sees every session of its server, also the child
    // sessions of subagents: only the launched conversation counts.
    if (agentId === "opencode" && facts.conversationId !== this.#conversationOf(sessionId)) return
    if (payload.agent_id || facts.transcriptPath?.includes("/subagents/")) return
    if (
      agentId === "gemini" &&
      payload.rootConversationId &&
      payload.rootConversationId !== facts.conversationId
    )
      return
    if (agentId === "codex" && payload.thread_id && payload.thread_id !== facts.conversationId)
      return
    const changed =
      facts.conversationId && facts.conversationId !== this.#spool.recall(sessionId, "conversation")
    if (facts.usageLimit) this.#spool.remember(sessionId, "usage-limit", "1")
    else if (
      (changed || facts.turnStarted || facts.state?.state === "done") &&
      this.usageLimit(sessionId)
    )
      this.#spool.remember(sessionId, "usage-limit", "")
    if (changed && facts.conversationId) {
      // A reset can report its id before it reports the new file.
      this.#spool.remember(sessionId, "transcript", "")
      this.#spool.remember(sessionId, "conversation", facts.conversationId)
      // The agent can record this in EXPERIMENTS.md. It changes with /clear.
      this.#spool.remember(sessionId, "chat-reference", `${agentId}:${facts.conversationId}`)
      const view = this.#sessions.get(sessionId)
      if (view) {
        view.tail = null
        view.builder = new ChatBuilder()
        view.parser = (PARSERS[agentId] ?? createClaudeTranscriptParser)()
      }
    }
    if (typeof payload.cwd === "string" && !this.#spool.recall(sessionId, "working-dir")) {
      this.#spool.remember(sessionId, "working-dir", payload.cwd)
    }
    void this.#recorder
      ?.record(
        sessionId,
        facts.conversationId ?? this.#spool.recall(sessionId, "conversation"),
        agentId === "gemini" ? null : facts.transcriptPath,
        false,
        facts.turnStarted || payload.source === "resume",
      )
      .then(() => this.historyChanged())
    if (facts.state?.state === "done") {
      this.#recorder?.afterStop(sessionId, () => this.historyChanged())
    }
    this.#hooked.add(sessionId)
    if (facts.turnStarted) this.#turnStartedAt.set(sessionId, Date.now())
    if (facts.state) {
      this.#options.registry.observeHook(sessionId, facts.state)
      this.#markWaiting(
        sessionId,
        facts.state.state === "waiting" && facts.state.reason !== "initial-prompt",
      )
    }
    const session = this.#sessions.get(sessionId)
    if (agentId === "gemini" && facts.conversationId) {
      // agy's CLI transcript is found from the conversation id (Orca found the
      // path agy's TUI sends to be the desktop app's, not the CLI's).
      const conversationId = facts.conversationId
      void this.#options
        .agyHomeDir()
        .then((home) => this.#followTranscript(sessionId, agyTranscriptPath(home, conversationId)))
    } else if (facts.transcriptPath) {
      this.#followTranscript(sessionId, facts.transcriptPath)
    }
    if (session) {
      session.hookTool = facts.state?.state === "waiting" ? facts.tool : null
      void this.#refresh(sessionId)
    }
  }

  /** Read the session's chat from `path` from now on (kept in its hook folder). */
  #followTranscript(sessionId: string, path: string): void {
    if (this.#spool.recall(sessionId, "transcript") !== path) {
      this.#spool.remember(sessionId, "transcript", path)
    }
    const session = this.#sessions.get(sessionId)
    if (session && session.tail?.path !== path) {
      session.tail = new TranscriptTail(path)
      session.builder = new ChatBuilder()
      session.parser = (PARSERS[session.agentId] ?? createClaudeTranscriptParser)()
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

  /** OpenCode's database file, found once (`opencode debug paths db` runs a process). */
  #opencodeDatabase(): Promise<string> {
    if (this.#opencodeDatabasePath === null) {
      const found = this.#options.opencodeDatabase()
      this.#opencodeDatabasePath = found
      // A failure is not kept: the next chat view asks again.
      found.catch(() => {
        if (this.#opencodeDatabasePath === found) this.#opencodeDatabasePath = null
      })
    }
    return this.#opencodeDatabasePath
  }

  /** The agent's own conversation id saved with the session, or null. */
  #conversationOf(sessionId: string): string | null {
    const row = this.#options.db
      .select({ conversationId: agentSessions.conversationId })
      .from(agentSessions)
      .where(eq(agentSessions.sessionId, sessionId))
      .get()
    return row?.conversationId ?? null
  }

  /** Find the source after restart, including sessions that have no view. */
  async locate(sessionId: string, agentId: string, conversationId: string): Promise<string | null> {
    if (agentId === "opencode") return this.#opencodeDatabase()
    if (agentId === "gemini")
      return agyTranscriptPath(await this.#options.agyHomeDir(), conversationId)
    const path = this.#spool.recall(sessionId, "transcript")
    if (path && this.#spool.recall(sessionId, "conversation") === conversationId) return path
    if (isPiAgent(agentId)) {
      const saved = this.database
        ?.prepare<[string, string], { path: string | null }>(
          "SELECT transcript_path AS path FROM chats WHERE agent_id=? AND conversation_id=?",
        )
        .get(agentId, conversationId)
      if (saved?.path && existsSync(saved.path)) return saved.path
      const root = await this.#options.piSessionsDir?.(agentId)
      return root ? findPiTranscript(root, conversationId) : null
    }
    return agentId === "claude-code" ? this.#findClaudeTranscript(conversationId) : null
  }

  /** The Claude Code transcript of the session's conversation id, when there is one. */
  async #claudeTranscript(sessionId: string): Promise<string | null> {
    const conversationId =
      this.#spool.recall(sessionId, "conversation") ?? this.#conversationOf(sessionId)
    if (!conversationId) return null
    return this.#findClaudeTranscript(conversationId)
  }

  async #findClaudeTranscript(conversationId: string): Promise<string | null> {
    const projects = join(await this.#options.claudeConfigDir(), "projects")
    if (!existsSync(projects)) return null
    for (const entry of readdirSync(projects, { withFileTypes: true })) {
      const path = join(projects, entry.name, `${conversationId}.jsonl`)
      if (entry.isDirectory() && existsSync(path)) return path
    }
    return null
  }

  /**
   * The agent's last text message, read from its transcript now (also for a
   * session no chat view watches), or null when it has none yet.
   */
  async lastMessage(sessionId: string): Promise<string | null> {
    // Let the hook being handled finish first (it can name the transcript).
    await Promise.resolve()
    const session = this.#session(sessionId)
    await this.#readTranscript(sessionId, session)
    return lastAssistantText(session.builder.items(this.#waits.get(sessionId) ?? []))
  }

  /** Find the session's transcript if it is not known yet, and add its new lines to the chat. */
  async #readTranscript(sessionId: string, session: ChatSession): Promise<void> {
    if (session.tail === null && session.agentId === "claude-code") {
      const path = await this.#claudeTranscript(sessionId)
      // Another read may have found it meanwhile.
      if (path && session.tail === null) session.tail = new TranscriptTail(path)
    }
    if (session.tail === null && session.agentId === "opencode" && !session.transcriptError) {
      const conversationId = this.#conversationOf(sessionId)
      if (conversationId) {
        const database = await this.#opencodeDatabase().catch((error: unknown) => {
          session.transcriptError = String(error)
          this.#options.logger.warn(
            `[pi-lab] chat view of ${sessionId}: OpenCode's database was not found: ${session.transcriptError}`,
          )
          return null
        })
        if (database && session.tail === null) {
          session.tail = new OpencodeTranscript(database, conversationId)
        }
      }
    }
    if (session.tail) {
      const { lines, reset } = session.tail.read()
      if (reset) {
        session.builder = new ChatBuilder()
        session.parser = (PARSERS[session.agentId] ?? createClaudeTranscriptParser)()
      }
      for (const line of lines) session.builder.add(session.parser.parseLine(line))
    }
  }

  async #refresh(sessionId: string): Promise<void> {
    const session = this.#sessions.get(sessionId)
    if (!session || session.refreshing || session.listeners.size === 0) return
    session.refreshing = true
    try {
      await this.#readTranscript(sessionId, session)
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

/**
 * Escape sequences in terminal input that are not typed text: keys (arrows,
 * paste marks), and the terminal's answers to an agent's queries, which reach
 * the PTY the same way (CSI such as cursor position or mode reports, OSC colors,
 * DCS capabilities; OpenCode asks for these at start).
 */
const NOT_TYPED =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences.
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001bP[^\u001b]*\u001b\\|\u001bO[A-Za-z]/g

/**
 * The count of characters typed since the last Enter, after `data`: Enter,
 * Ctrl+C, Ctrl+U and Escape clear it, Backspace removes one.
 */
export function typedCount(count: number, data: string): number {
  let typed = count
  for (const character of data.replace(NOT_TYPED, "")) {
    if (
      character === "\r" ||
      character === "\u0003" ||
      character === "\u0015" ||
      character === "\u001b"
    ) {
      typed = 0
    } else if (character === "\u007f" || character === "\b") {
      typed = Math.max(0, typed - 1)
    } else if (character >= " " || character === "\n") {
      typed += 1
    }
  }
  return typed
}

/** What `send` did: sent, or nothing sent (`draft`, `prompt`), or not sent after Enter (`not-sent`). */
export type SendStatus = "sent" | "draft" | "prompt" | "not-sent"

/**
 * Wait until the agent's input line (read by `read`) shows `text` on two reads
 * in a row (or a paste placeholder), at most `maxWaitMs`. The read in between
 * lets a paste the agent is still taking in finish (Orca's check).
 */
export async function waitForText(
  read: () => Promise<string | null>,
  text: string,
  timing: { pollMs: number; maxWaitMs: number },
): Promise<{ shown: boolean; lastLine: string | null }> {
  const expected = squash(text)
  const shows = (line: string | null): boolean =>
    line !== null && (squash(line).includes(expected) || PASTE_CHIP.test(line))
  const deadline = Date.now() + timing.maxWaitMs
  // Two reads in a row that show the text, not two identical lines: an agent
  // can redraw the line around the text (a cursor mark, a hint), which would
  // keep identical reads from ever happening and hold Enter until the cap.
  let shownBefore = false
  for (;;) {
    const line = await read()
    const shown = shows(line)
    if (shown && shownBefore) return { shown: true, lastLine: line }
    if (Date.now() >= deadline) return { shown: false, lastLine: line }
    shownBefore = shown
    await sleep(timing.pollMs)
  }
}

/** Claude Code's placeholder for a long paste, instead of its text. */
const PASTE_CHIP = /\[Pasted text #\d+/

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Text without white space (rows wrap a long message). */
function squash(text: string): string {
  return text.replace(/\s+/g, "")
}

/** The agent's input line: Claude Code's `❯` or Codex's `›` line near the bottom. */
const INPUT_LINE = /^\s*[❯›>](?:\s|$)/

/**
 * The text in the agent's input line and the lines it wrapped onto (up to a
 * rule or a blank line), or null when no input line shows.
 */
export function inputLineText(screen: string, agentId?: string): string | null {
  const lines = screen.split("\n").map((line) => line.trimEnd())
  if (agentId === "pi") {
    // Pi's editor sits between horizontal rules, without a prompt marker.
    const borders = lines.flatMap((line, i) => (/^─{10,}$/.test(line.trim()) ? [i] : []))
    const top = borders.at(-2)
    const bottom = borders.at(-1)
    if (top !== undefined && bottom !== undefined && bottom >= lines.length - 8)
      return lines
        .slice(top + 1, bottom)
        .join("\n")
        .trim()
  }
  if (agentId === "omp") {
    const index = lines.findLastIndex((line) => /^\s*╰─(?:\s|$)/.test(line))
    if (index >= 0)
      return lines
        .slice(index)
        .join("\n")
        .replace(/^\s*╰─/, "")
        .trim()
  }
  const opencode = opencodeInputText(lines)
  if (opencode !== null) return opencode
  let start = -1
  for (let index = lines.length - 1; index >= Math.max(0, lines.length - 15); index -= 1) {
    if (INPUT_LINE.test(lines[index] ?? "") && !/^\s*[❯›]\s*\d+\.\s/.test(lines[index] ?? "")) {
      start = index
      break
    }
  }
  if (start < 0) return null
  const parts = [(lines[start] ?? "").replace(/^\s*[❯›>]\s?/, "")]
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    if (line.trim() === "" || /^\s*[─━]{4,}/.test(line)) break
    parts.push(line.trim())
  }
  return parts.join("\n").trim()
}

/** OpenCode's input box border under its last line (`╹▀▀▀…`, OpenCode 2.5.1). */
const OPENCODE_BOX_BOTTOM = /^\s*╹▀{4,}/
const OPENCODE_BOX_LINE = /^\s*┃/

/**
 * The text in OpenCode's input box: the `┃` lines above its bottom border,
 * without the last one (OpenCode's status line: agent, model, provider).
 * Null when no such box shows near the bottom.
 */
function opencodeInputText(lines: readonly string[]): string | null {
  let bottom = -1
  for (let index = lines.length - 1; index >= Math.max(0, lines.length - 8); index -= 1) {
    if (OPENCODE_BOX_BOTTOM.test(lines[index] ?? "")) {
      bottom = index
      break
    }
  }
  if (bottom < 1) return null
  const box: string[] = []
  for (
    let index = bottom - 1;
    index >= 0 && OPENCODE_BOX_LINE.test(lines[index] ?? "");
    index -= 1
  ) {
    box.unshift((lines[index] ?? "").replace(OPENCODE_BOX_LINE, "").trim())
  }
  if (box.length === 0) return null
  return box
    .slice(0, -1)
    .filter((line) => line.length > 0)
    .join("\n")
}

function lastAssistantText(items: readonly ChatItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item?.kind === "assistant") return item.text
  }
  return null
}
