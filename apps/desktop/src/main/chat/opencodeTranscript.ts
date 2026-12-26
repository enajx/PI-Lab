import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { promisify } from "node:util"
import type BetterSqlite3 from "better-sqlite3"
import {
  asRecord,
  asString,
  jsonObject,
  type TranscriptEvent,
  type TranscriptParser,
} from "./events"

/**
 * OpenCode's transcript. OpenCode (2.5.1) keeps sessions in its SQLite
 * database (`opencode debug paths db`), not in files: `session_message` rows
 * (`type` user, assistant or idle, ordered by `seq`, JSON `data`) and
 * `session_part` rows for each assistant message (`type` reasoning, tool or
 * text, ordered by `ordinal`; a tool part is updated in place from running to
 * completed). The database is opened read-only for each read and closed
 * again; PI Lab never writes it. The format is OpenCode's own and not
 * documented, like the other agents' transcripts.
 *
 * {@link OpencodeTranscript} reads the rows of one session in order and gives
 * each new event once, as one JSON line (the shape `ChatService` reads from a
 * transcript file), so {@link createOpencodeTranscriptParser} only parses them:
 * - a user message: `user`;
 * - assistant parts: `thinking` and `assistant` texts once the message is
 *   complete (or a later part follows), a `tool-call` as soon as the tool's
 *   input is known, its `tool-result` when its status is final;
 * - an idle message (the turn ended): `turn-end`.
 * Rows after a part that is not final yet wait, so events keep their order; a
 * message with a later message after it counts as complete.
 */

const Database = (): typeof BetterSqlite3 =>
  createRequire(import.meta.url)("better-sqlite3") as typeof BetterSqlite3

interface MessageRow {
  id: string
  type: string
  time_created: number
  data: string
}

interface PartRow {
  ordinal: number
  type: string
  time_created: number
  data: string
}

/** Look just one row ahead. A later row finishes the previous message or part. */
function* withLast<T>(rows: Iterable<T>): Generator<{ row: T; last: boolean }> {
  let previous: T | undefined
  for (const row of rows) {
    if (previous !== undefined) yield { row: previous, last: false }
    previous = row
  }
  if (previous !== undefined) yield { row: previous, last: true }
}

/** Tool statuses that end a call; "completed" is the only one that did not fail. */
const FINAL_TOOL_STATUSES = new Set(["completed", "error", "failed", "rejected", "cancelled"])

export class OpencodeTranscript {
  title: string | null = null
  /** The database and session, as one string (the chat compares it to tell sources apart). */
  readonly path: string
  readonly #database: string
  readonly #sessionId: string
  /** Keys of the events already given. */
  readonly #given = new Set<string>()

  constructor(database: string, sessionId: string) {
    this.#database = database
    this.#sessionId = sessionId
    this.path = `${database}#${sessionId}`
  }

  /** The new events, one JSON line each. */
  read(): { lines: string[]; reset: boolean } {
    if (!existsSync(this.#database)) return { lines: [], reset: false }
    const db = new (Database())(this.#database, { readonly: true, fileMustExist: true })
    try {
      const session = asRecord(
        db.prepare("SELECT * FROM session_v2 WHERE id=?").get(this.#sessionId),
      )
      this.title = asString(session?.title)
      const lines = Array.from(this.events(db), (event) => JSON.stringify(event))
      return { lines, reset: false }
    } finally {
      db.close()
    }
  }

  *#give(key: string, event: TranscriptEvent): Generator<TranscriptEvent> {
    if (this.#given.has(key)) return
    this.#given.add(key)
    yield event
  }

  /** Read a session from the caller's snapshot. Imports can save batches as they arrive. */
  *events(db: BetterSqlite3.Database, recent?: boolean): Generator<TranscriptEvent> {
    const messages = db
      .prepare<[string], MessageRow>(
        recent
          ? "select * from (select id, type, time_created, data, seq from session_message where session_id = ? order by seq desc limit 250) order by seq"
          : "select id, type, time_created, data from session_message where session_id = ? order by seq",
      )
      .iterate(this.#sessionId)
    const parts = db.prepare<[string], PartRow>(
      "select ordinal, type, time_created, data from session_part where message_id = ? order by ordinal",
    )
    for (const { row: message, last } of withLast(messages)) {
      const data = jsonObject(message.data) ?? {}
      if (message.type === "user") {
        yield* this.#give(`user:${message.id}`, {
          type: "user",
          id: message.id,
          text: asString(data.text) ?? "",
          at: message.time_created,
        })
        continue
      }
      if (message.type === "idle") {
        yield* this.#give(`end:${message.id}`, { type: "turn-end", at: message.time_created })
        continue
      }
      if (message.type !== "assistant") continue
      // Complete when OpenCode says so, or when a later message exists (a turn
      // that was interrupted or failed can be left without a completed time).
      const complete = typeof asRecord(data.time)?.completed === "number" || !last
      for (const { row, last: lastPart } of withLast(parts.iterate(message.id))) {
        const part = jsonObject(row.data) ?? {}
        const id = `${message.id}:${row.ordinal}`
        const final = complete || !lastPart
        if (row.type === "text" || row.type === "reasoning") {
          if (!final) return
          const text = asString(part.text) ?? ""
          if (text.trim()) {
            yield* this.#give(
              `part:${id}`,
              row.type === "text"
                ? { type: "assistant", id, text, at: row.time_created }
                : { type: "thinking", id, text, at: row.time_created },
            )
          }
          continue
        }
        if (row.type !== "tool") continue
        const callId = asString(part.id) ?? id
        const state = asRecord(part.state) ?? {}
        if (state.input === undefined) return
        yield* this.#give(`call:${callId}`, {
          type: "tool-call",
          id: callId,
          name: asString(part.name) ?? "tool",
          input: state.input,
          at: row.time_created,
        })
        const status = asString(state.status) ?? ""
        // A tool in a complete message has ended, whatever its last status.
        if (!FINAL_TOOL_STATUSES.has(status) && !complete) return
        yield* this.#give(`result:${callId}`, {
          type: "tool-result",
          id: callId,
          text: contentText(state.content),
          failed: status !== "completed",
          at: row.time_created,
        })
      }
      if (!complete) return
    }
  }
}

/** Read recent messages for a thread without scanning the entire session on every poll. */
export function recentOpencodeEvents(database: string, sessionId: string): TranscriptEvent[] {
  if (!existsSync(database)) return []
  const db = new (Database())(database, { readonly: true, fileMustExist: true, timeout: 100 })
  try {
    return Array.from(new OpencodeTranscript(database, sessionId).events(db, true))
  } finally {
    db.close()
  }
}

/** The text of a tool result's content (`[{ type: "text", text }]`). */
function contentText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((item) => asString(asRecord(item)?.text) ?? "")
    .filter((text) => text.length > 0)
    .join("\n")
}

/** The lines of {@link OpencodeTranscript} are events already. */
export function createOpencodeTranscriptParser(): TranscriptParser {
  return {
    parseLine(line: string): TranscriptEvent[] {
      const event = jsonObject(line)
      return event === null ? [] : [event as unknown as TranscriptEvent]
    },
  }
}

/** True when OpenCode's database has the session (so a launch with its id resumes it). */
export function opencodeSessionExists(database: string, sessionId: string): boolean {
  if (!existsSync(database)) return false
  const db = new (Database())(database, { readonly: true, fileMustExist: true })
  try {
    return db.prepare("select 1 from session_v2 where id = ?").get(sessionId) !== undefined
  } finally {
    db.close()
  }
}

const execFileAsync = promisify(execFile)

/**
 * OpenCode's database file, as the installed OpenCode reports it for this
 * environment (`opencode debug paths db`: it follows `XDG_DATA_HOME`,
 * `OPENCODE_DB` and the release channel, and does not start a server).
 */
export async function opencodeDatabasePath(
  executable: string,
  environment: Record<string, string>,
): Promise<string> {
  const { stdout } = await execFileAsync(executable, ["debug", "paths", "db"], {
    env: environment,
    timeout: 10_000,
  })
  const path = stdout.trim()
  if (!path) throw new Error(`${executable} debug paths db printed no path`)
  return path
}
