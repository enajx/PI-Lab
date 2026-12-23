import { gunzipSync } from "node:zlib"
import type Database from "better-sqlite3"
import { type ChatOrigin, saveEvents } from "../chatStore"
import type { Event } from "./protocol"

/** Tool inputs have already been encoded as JSON by the shared writer. */
type JsonValue = string | boolean | number | null | JsonValue[] | { [key: string]: JsonValue }
type StoredEvent =
  | Exclude<Event, { type: "tool-call" }>
  | (Extract<Event, { type: "tool-call" }> & { input: JsonValue })

export interface JournalItem {
  id: string
  position: number
  events: StoredEvent[]
}
export interface JournalPage {
  cursor: number
  reset: boolean
  items: JournalItem[]
}
interface Row {
  id: string
  position: number
  kind: string
  at: number
  text: string | null
  tool_input: Buffer | null
  tool_result: Buffer | null
  tool_name: string | null
  failed: number
  details: string | null
}

/** Return the whole current row, including both halves of a tool call. */
function decode(row: Row): JournalItem {
  const { kind, at, position } = row
  const id = row.id.slice(row.id.indexOf(":") + 1)
  const events: StoredEvent[] = []
  switch (kind) {
    case "user":
    case "assistant":
    case "thinking":
      events.push({ type: kind, id, text: row.text ?? "", at })
      break
    case "tool-call":
      if (row.tool_name !== null)
        events.push({
          type: kind,
          id,
          name: row.tool_name,
          input: row.tool_input ? JSON.parse(gunzipSync(row.tool_input).toString()) : null,
          at,
        })
      if (row.tool_result !== null)
        events.push({
          type: "tool-result",
          id,
          text: gunzipSync(row.tool_result).toString(),
          failed: Boolean(row.failed),
          at,
        })
      break
    case "compact":
    case "usage":
      if (!row.details) throw Error("Missing structured chat item details")
      events.push(JSON.parse(row.details))
      break
    default:
      throw Error(`Unknown saved chat item: ${kind}`)
  }
  return { id: row.id, position, events }
}

/** The shared chat owns every item. A client replaces rows by id and orders them by position. */
export class Journal {
  constructor(
    private readonly db: Database.Database,
    private readonly origin: ChatOrigin,
  ) {}
  #chatId(): string | undefined {
    return this.db
      .prepare("SELECT id FROM chats WHERE agent_id=? AND conversation_id=?")
      .pluck()
      .get(this.origin.agentId, this.origin.conversationId) as string | undefined
  }

  /** Save in the caller's transaction, or create a transaction for a standalone write. */
  record(event: Event): void {
    switch (event.type) {
      case "user":
      case "assistant":
      case "thinking":
      case "tool-result":
      case "tool-call":
        saveEvents(this.db, this.origin, [event])
        break
      case "compact":
      case "usage": {
        const at = event.type === "compact" ? event.at : Date.now()
        saveEvents(this.db, this.origin, [
          {
            type: event.type,
            at,
            id: event.type === "compact" ? event.id : "latest",
            details: JSON.stringify(event),
          },
        ])
        break
      }
    }
  }

  /** Read cursor and rows from a single SQLite snapshot. Unknown cursors require full replacement. */
  read(cursor: number | null): JournalPage {
    return this.db.transaction(() => {
      const chatId = this.#chatId()
      if (!chatId) return { cursor: 0, reset: cursor !== 0, items: [] }
      const latest = this.db
        .prepare("SELECT coalesce(max(cursor),0) FROM chat_changes WHERE chat_id=?")
        .pluck()
        .get(chatId) as number
      const reset =
        cursor === null ||
        !(
          (cursor === 0 && latest === 0) ||
          this.db
            .prepare("SELECT 1 FROM chat_changes WHERE cursor=? AND chat_id=?")
            .get(cursor, chatId)
        )
      const rows = (
        reset
          ? this.db
              .prepare("SELECT * FROM chat_items WHERE chat_id=? ORDER BY position")
              .all(chatId)
          : this.db
              .prepare(`SELECT * FROM chat_items WHERE chat_id=? AND id IN
 (SELECT item_id FROM chat_changes WHERE chat_id=? AND cursor>?) ORDER BY position`)
              .all(chatId, chatId, cursor)
      ) as Row[]
      return { cursor: latest, reset, items: rows.map(decode) }
    })()
  }
}
