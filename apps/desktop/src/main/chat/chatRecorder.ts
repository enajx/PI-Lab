import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import {
  agentSessions,
  getSettingsOrDefaults,
  type PiLabDatabase,
  projects,
} from "@pi-lab/local-db"
import type Database from "better-sqlite3"
import { eq } from "drizzle-orm"
import { PARSERS } from "./chatService"
import { type ChatOrigin, exclusionPath, saveEvents } from "./chatStore"
import type { TranscriptParser } from "./events"
import type { HandoffFiles } from "./handoffFiles"
import type { HookSpool } from "./hookSpool"
import { OpencodeTranscript } from "./opencodeTranscript"
import { TranscriptTail } from "./transcriptTail"

interface Reader {
  /** Use provider event times if the transcript was unavailable when structured chat closed. */
  after: number | null
  boundaryTime: number | null
  tail: TranscriptTail | OpencodeTranscript
  parser: TranscriptParser
  origin: ChatOrigin
}

export type LocateTranscript = (
  sessionId: string,
  agentId: string,
  conversationId: string,
) => Promise<string | null>

/** Keep an independent cursor for each terminal. Hooks queue behind any lookup in progress. */
export class ChatRecorder {
  readonly #readers = new Map<string, Reader>()
  readonly #pending = new Map<string, Promise<void>>()
  failed = false
  #closed = false
  #spool: HookSpool | null = null
  readonly #flushes = new Map<Reader, NodeJS.Timeout>()
  constructor(
    private readonly local: PiLabDatabase,
    readonly sqlite: Database.Database,
    private readonly enabled: () => boolean,
    private readonly locate: LocateTranscript,
  ) {}

  /** Import recognized old sessions once. Running sessions also need a fresh cursor after restart. */
  async start(spool: HookSpool, active: string[]): Promise<void> {
    this.#spool = spool
    // Let the synchronous startup scan recover hook folders and pending events first.
    await Promise.resolve()
    if (this.#closed) return
    this.sqlite
      .prepare("DELETE FROM chat_handoffs WHERE session_id NOT IN (SELECT value FROM json_each(?))")
      .run(JSON.stringify(active))
    if (!this.enabled()) {
      this.sqlite
        .prepare("INSERT OR IGNORE INTO chat_meta VALUES ('past-sessions','skipped')")
        .run()
      return
    }
    const initial = !this.sqlite.prepare("SELECT 1 FROM chat_meta WHERE key='past-sessions'").get()
    for (const row of this.local
      .select({
        sessionId: agentSessions.sessionId,
        state: agentSessions.state,
        conversationId: agentSessions.conversationId,
      })
      .from(agentSessions)
      .all()) {
      if (this.#closed || this.failed || !this.enabled()) return
      if (row.sessionId.startsWith("structured:")) continue
      if (row.state === "exited" && (!initial || !row.conversationId)) continue
      await this.record(
        row.sessionId,
        spool.recall(row.sessionId, "conversation"),
        null,
        row.state === "exited",
      )
    }
    if (initial && !this.#closed && !this.failed && this.enabled())
      this.sqlite.prepare("INSERT OR IGNORE INTO chat_meta VALUES ('past-sessions','1')").run()
  }

  /** Wait for a pending first save. A terminal can have earlier chats before /clear. */
  async attachTask(
    sessionId: string,
    conversationId: string | null,
    task: { relPath: string; id: string },
  ): Promise<void> {
    await this.#pending.get(sessionId)
    if (this.#closed || this.failed || !this.enabled() || !conversationId) return
    this.sqlite
      .prepare(`INSERT OR IGNORE INTO chat_tasks(chat_id, task_rel_path, task_id)
      SELECT c.id, ?, ? FROM chats c JOIN chat_sessions s ON s.chat_id=c.id
      WHERE s.session_id=? AND c.conversation_id=?`)
      .run(task.relPath, task.id, sessionId, conversationId)
  }

  /** A failed write disables recording for this server, without affecting the terminal. */
  fail(error: unknown): void {
    this.failed = true
    console.warn("[pi-lab] Chat saving stopped", error)
  }

  /** Claude can flush its last reply just after Stop. Read once more, without polling. */
  afterStop(sessionId: string, onSaved?: () => void): void {
    // Queue behind this hook. A later /clear must not cancel the previous file's read.
    const work = this.#pending.get(sessionId) ?? Promise.resolve()
    void work
      .then(() => {
        const reader = this.#readers.get(sessionId)
        if (!reader || this.failed || this.#closed || !this.enabled()) return
        clearTimeout(this.#flushes.get(reader))
        const timer = setTimeout(() => {
          this.#flushes.delete(reader)
          if (this.failed || this.#closed || !this.enabled()) return
          try {
            this.#save(reader)
            onSaved?.()
          } catch (error) {
            this.fail(error)
          }
        }, 1000)
        timer.unref()
        this.#flushes.set(reader, timer)
      })
      .catch((error) => this.fail(error))
  }

  /** Finish delayed reads before the hook folder is removed, or discard them on opt-out. */
  #finish(sessionId: string, save: boolean): void {
    for (const [reader, timer] of this.#flushes) {
      if (reader.origin.sessionId !== sessionId) continue
      clearTimeout(timer)
      this.#flushes.delete(reader)
      if (save) this.#save(reader)
    }
  }

  /** Do not resume a conversation that was omitted from the local history. */
  assertCanStructure(sessionId: string, agentId: string, conversationId: string): void {
    if (
      this.failed ||
      this.#closed ||
      !this.enabled() ||
      this.#spool?.recall(sessionId, "skip-saving") ||
      existsSync(exclusionPath(this.sqlite.name, agentId, conversationId))
    )
      throw Error(
        "Structured chat needs chat saving. This conversation was excluded or saving is unavailable.",
      )
    if (
      this.sqlite
        .prepare("SELECT 1 FROM deleted_chats WHERE agent_id=? AND conversation_id=?")
        .get(agentId, conversationId)
    )
      throw Error("This conversation was deleted from saved chats.")
  }

  /** The terminal transcript contains the same turns with different message ids. */
  async markStructuredEnd(
    sessionId: string,
    agentId: string,
    conversationId: string,
  ): Promise<void> {
    const endedAt = Date.now()
    const bytes = await this.locate(sessionId, agentId, conversationId)
      .then((path) => (path ? statSync(path, { throwIfNoEntry: false })?.size : undefined))
      .catch((error: unknown) => {
        console.warn(
          "[pi-lab] Using transcript timestamps because the file could not be located",
          error,
        )
        return undefined
      })
    this.sqlite
      .prepare(`INSERT OR REPLACE INTO structured_boundaries(chat_id,bytes,ended_at)
         SELECT id,?,? FROM chats WHERE agent_id=? AND conversation_id=?`)
      .run(bytes ?? null, endedAt, agentId, conversationId)
  }

  record(
    sessionId: string,
    id: string | null,
    path: string | null,
    exit: boolean,
    resumed?: boolean,
  ): Promise<void> {
    if (sessionId.startsWith("structured:") || this.failed || this.#closed) return Promise.resolve()
    // Replaying a partial transcript would copy messages written while saving was off.
    const disabled = !this.enabled()
    const skipped = this.#spool?.recall(sessionId, "skip-saving")
    if (disabled && !skipped) this.#spool?.remember(sessionId, "skip-saving", "1")
    if (disabled || skipped) {
      this.#finish(sessionId, false)
      this.#readers.delete(sessionId)
      // A later resume has a different terminal id. Keep no chat content or path.
      try {
        const session = this.local
          .select({ agentId: agentSessions.agentId, conversationId: agentSessions.conversationId })
          .from(agentSessions)
          .where(eq(agentSessions.sessionId, sessionId))
          .get()
        const conversation = id ?? session?.conversationId
        if (session && conversation) {
          const file = exclusionPath(this.sqlite.name, session.agentId, conversation)
          if (!existsSync(file)) {
            mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
            writeFileSync(file, "", { mode: 0o600 })
          }
        }
      } catch (error) {
        this.fail(error)
      }
      return Promise.resolve()
    }
    const previous = this.#pending.get(sessionId) ?? Promise.resolve()
    const work = previous
      .then(() => this.#read(sessionId, id, path, exit, resumed === true))
      .catch((error) => this.fail(error))
      .finally(() => {
        if (this.#pending.get(sessionId) === work) this.#pending.delete(sessionId)
        if (exit) this.#readers.delete(sessionId)
      })
    this.#pending.set(sessionId, work)
    return work
  }

  /** A terminal can start before its first hook supplies the conversation id. */
  async launched(sessionId: string, handoff?: HandoffFiles): Promise<void> {
    if (!this.enabled()) void this.record(sessionId, null, null, false)
    else if (handoff && !this.failed) {
      // Bind the source before reading the new agent's first hook. Its own id may arrive later.
      this.sqlite
        .prepare("INSERT INTO chat_handoffs(session_id,source_chat_id,context_path) VALUES (?,?,?)")
        .run(sessionId, handoff.chatId, handoff.contextPath)
    }
  }

  /** Only the durable link between the chats survives a stopped agent. */
  finished(sessionId: string): void {
    if (!this.#closed && !this.failed)
      this.sqlite.prepare("DELETE FROM chat_handoffs WHERE session_id=?").run(sessionId)
  }

  async #read(
    sessionId: string,
    id: string | null,
    path: string | null,
    exit: boolean,
    resumed: boolean,
  ): Promise<void> {
    if (this.#closed || this.failed || !this.enabled()) return
    if (exit) this.#finish(sessionId, true)
    const row = this.local
      .select({
        agentId: agentSessions.agentId,
        projectId: projects.id,
        projectPath: projects.repoPath,
        taskId: agentSessions.taskId,
        taskRelPath: agentSessions.taskRelPath,
        conversationId: agentSessions.conversationId,
        state: agentSessions.state,
      })
      .from(agentSessions)
      .innerJoin(projects, eq(projects.id, agentSessions.projectId))
      .where(eq(agentSessions.sessionId, sessionId))
      .get()
    if (!row) return
    const create = PARSERS[row.agentId]
    let reader = this.#readers.get(sessionId)
    const conversationId = id ?? reader?.origin.conversationId ?? row.conversationId
    if (!create || !conversationId) return
    // Replaying files at startup must never undo a deletion. A resume hook
    // or a new user turn in a live terminal is an explicit continuation.
    if (
      resumed &&
      row.state !== "exited" &&
      !existsSync(exclusionPath(this.sqlite.name, row.agentId, conversationId))
    ) {
      const restored = this.sqlite
        .prepare("DELETE FROM deleted_chats WHERE agent_id=? AND conversation_id=?")
        .run(row.agentId, conversationId)
      if (restored.changes && reader?.origin.conversationId === conversationId) {
        this.#readers.delete(sessionId)
        reader = undefined
      }
    }
    if (reader) {
      reader.origin.taskId = row.taskId
      reader.origin.taskRelPath = row.taskRelPath
      reader.origin.workingDir ??= this.#spool?.recall(sessionId, "working-dir") ?? null
    }
    if (reader && reader.origin.conversationId !== conversationId) {
      this.#save(reader)
      this.#readers.delete(sessionId)
      reader = undefined
    }
    if (!reader || (path && path !== reader.tail.path)) {
      if (existsSync(exclusionPath(this.sqlite.name, row.agentId, conversationId))) return
      const file =
        path ??
        (await this.locate(sessionId, row.agentId, conversationId).catch((error: unknown) => {
          console.warn("[pi-lab] Could not locate agent transcript", error)
          return null
        }))
      if (!file || this.#closed || this.failed || !this.enabled()) return
      const tail =
        row.agentId === "opencode"
          ? new OpencodeTranscript(file, conversationId)
          : new TranscriptTail(file)
      const boundary = this.sqlite
        .prepare(`SELECT bytes,ended_at FROM structured_boundaries b
        JOIN chats c ON b.chat_id=c.id WHERE agent_id=? AND conversation_id=?`)
        .get(row.agentId, conversationId) as { bytes: number | null; ended_at: number } | undefined
      if (tail instanceof TranscriptTail && boundary?.bytes != null)
        tail.skipRecordedPrefix(boundary.bytes)
      reader = {
        boundaryTime: boundary?.ended_at ?? null,
        after: boundary?.bytes == null ? (boundary?.ended_at ?? null) : null,
        tail,
        parser: create(),
        origin: {
          ...row,
          workingDir: this.#spool?.recall(sessionId, "working-dir") ?? null,
          conversationId,
          sessionId,
          source: "pi-lab",
          sourceApp: null,
          transcriptPath: tail.path,
          limitToolOutput: getSettingsOrDefaults(this.local).editor.limitChatToolOutput,
        },
      }
      if (!exit) this.#readers.set(sessionId, reader)
    }
    this.#save(reader)
  }

  /** Drain the previous file before a reset replaces the reader. */
  #save(reader: Reader): void {
    const batch = this.#readBatch(reader)
    if (!batch) return
    if (batch.reset) {
      const create = PARSERS[reader.origin.agentId]
      if (!create) return
      reader.parser = create()
      reader.after = reader.boundaryTime
    }
    const { parser } = reader
    saveEvents(
      this.sqlite,
      reader.origin,
      batch.lines
        .flatMap((line) => parser.parseLine(line))
        .filter((event) => reader.after === null || event.at > reader.after),
    )
    // A rename can arrive without any more messages.
    const title = (
      reader.tail instanceof OpencodeTranscript ? reader.tail.title : parser.title
    )?.trim()
    if (title) {
      this.sqlite
        .prepare("UPDATE chats SET title=? WHERE agent_id=? AND conversation_id=? AND title<>?")
        .run(title, reader.origin.agentId, reader.origin.conversationId, title)
    }
  }

  /** A missing or inaccessible agent file must not disable saving for other agents. */
  #readBatch(reader: Reader): ReturnType<TranscriptTail["read"]> | null {
    try {
      return reader.tail.read()
    } catch (error) {
      console.warn("[pi-lab] Could not read agent transcript", error)
      return null
    }
  }

  close(): void {
    for (const timer of this.#flushes.values()) clearTimeout(timer)
    this.#closed = true
    this.sqlite.close()
  }
}
