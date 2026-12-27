import { createHash, randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { gzipSync } from "node:zlib"
import type Database from "better-sqlite3"
import type { TranscriptEvent } from "./events"

export interface ChatOrigin {
  agentId: string
  conversationId: string
  projectId: string | null
  projectPath: string
  taskId: string | null
  taskRelPath: string | null
  workingDir: string | null
  sessionId: string | null
  transcriptPath: string
  source: string
  sourceApp: string | null
  limitToolOutput?: boolean
}

/** Importing or resuming a transcript must never copy turns written with saving off. */
export function exclusionPath(database: string, agentId: string, conversationId: string): string {
  const key = createHash("sha256")
    .update(JSON.stringify([agentId, conversationId]))
    .digest("hex")
  return join(dirname(database), "excluded-chats", key)
}

/** Keep UTF-8 characters intact and include the explanation within the limit. */
function toolResult(text: string, limit: number | null): Buffer {
  if (limit === null || Buffer.byteLength(text) <= limit) return gzipSync(text)
  const marker = "\n[PI Lab limited this tool output to 64 KiB.]"
  const data = Buffer.alloc(limit)
  const prefix = data.write(text, 0, limit - Buffer.byteLength(marker))
  const end = prefix + data.write(marker, prefix)
  return gzipSync(data.subarray(0, end))
}

type SavedEvent =
  | TranscriptEvent
  | { type: "compact" | "usage" | "reaction"; id: string; at: number; details: string }

function compress(event: SavedEvent, limit: number | null): Buffer | null {
  if (event.type === "tool-call") return gzipSync(JSON.stringify(event.input ?? null))
  if (event.type === "tool-result") return toolResult(event.text, limit)
  return null
}

/** Save one batch atomically. A result amends its call, even across batches. */
export function saveEvents(db: Database.Database, origin: ChatOrigin, events: SavedEvent[]): void {
  const items = events.filter((event) => event.type !== "turn-end")
  const first = items[0]
  if (!first) return
  // Compress bounded import batches before taking SQLite's write lock. The recorder
  // must be able to save live replies while a large transcript is being copied.
  const newLimit = origin.limitToolOutput ? 64 * 1024 : null
  const previousLimit =
    origin.source === "import"
      ? (db
          .prepare("SELECT tool_limit_bytes FROM chats WHERE agent_id=? AND conversation_id=?")
          .pluck()
          .get(origin.agentId, origin.conversationId) as number | null | undefined)
      : undefined
  const limit = previousLimit === undefined ? newLimit : previousLimit
  const prepared = origin.source === "import" ? items.map((item) => compress(item, limit)) : null
  // Reserve the write lock before reading deletion markers. An import can be saving in parallel.
  db.transaction(() => {
    if (
      db
        .prepare("SELECT 1 FROM deleted_chats WHERE agent_id=? AND conversation_id=?")
        .get(origin.agentId, origin.conversationId)
    )
      return
    const user = items.find((item) => item.type === "user")
    // Only the first conversation in the new terminal inherits the link. /clear starts fresh.
    const source = origin.sessionId
      ? db
          .prepare<[string], { id: string; title: string }>(`SELECT c.id,c.title
          FROM chat_handoffs h JOIN chats c ON c.id=h.source_chat_id
          WHERE h.session_id=? AND NOT EXISTS
          (SELECT 1 FROM chat_sessions s WHERE s.session_id=h.session_id)`)
          .get(origin.sessionId)
      : null
    const title = source?.title || user?.text.trim().replace(/\s+/g, " ").slice(0, 120) || ""
    const { id: chatId, toolLimitBytes } = db
      .prepare(`INSERT INTO chats
      (id,agent_id,conversation_id,project_id,project_path,source,source_app,title,created_at,last_activity,transcript_path,task_id,working_dir,continued_from,tool_limit_bytes)
      VALUES (@id,@agentId,@conversationId,@projectId,@projectPath,@source,@sourceApp,@title,@at,@at,@transcriptPath,@taskId,@workingDir,@continuedFrom,@toolLimitBytes)
      ON CONFLICT(agent_id,conversation_id) DO UPDATE SET
        title=CASE WHEN chats.title='' THEN excluded.title ELSE chats.title END,
        working_dir=coalesce(chats.working_dir,excluded.working_dir),
        transcript_path=coalesce(nullif(excluded.transcript_path,''),chats.transcript_path), task_id=coalesce(chats.task_id,excluded.task_id)
      RETURNING id,tool_limit_bytes AS toolLimitBytes`)
      .get({
        ...origin,
        id: randomUUID(),
        title,
        at: first.at,
        continuedFrom: source?.id ?? null,
        toolLimitBytes: newLimit,
      }) as { id: string; toolLimitBytes: number | null }
    if (origin.taskId && origin.taskRelPath)
      db.prepare(
        "INSERT OR IGNORE INTO chat_tasks(chat_id,task_rel_path,task_id) VALUES (?,?,?)",
      ).run(chatId, origin.taskRelPath, origin.taskId)
    if (origin.sessionId)
      db.prepare("INSERT OR IGNORE INTO chat_sessions(chat_id,session_id) VALUES (?,?)").run(
        chatId,
        origin.sessionId,
      )
    let position = db
      .prepare("SELECT coalesce(max(position),-1)+1 FROM chat_items WHERE chat_id=?")
      .pluck()
      .get(chatId) as number
    const previous = db.prepare(
      "SELECT position,size,length(tool_input) AS input,length(tool_result) AS result FROM chat_items WHERE chat_id=? AND id=?",
    )
    const insert = db.prepare(`INSERT INTO chat_items
      (chat_id,id,position,kind,at,text,tool_name,tool_input,tool_result,failed,details,size)
      VALUES (@chatId,@id,@position,@kind,@at,@text,@name,@input,@result,@failed,@details,@size)
      ON CONFLICT(chat_id,id) DO UPDATE SET
      text=excluded.text,details=excluded.details,tool_name=coalesce(excluded.tool_name,tool_name),
      tool_input=coalesce(excluded.tool_input,tool_input),
      tool_result=coalesce(excluded.tool_result,tool_result),
      failed=CASE WHEN excluded.tool_result IS NULL THEN failed ELSE excluded.failed END,
      size=excluded.size`)
    let delta = 0
    let last = first.at
    for (const [index, item] of items.entries()) {
      const kind = item.type === "tool-result" ? "tool-call" : item.type
      const id = `${kind}:${item.id}`
      const old = previous.get(chatId, id) as
        | { position: number; size: number; input: number | null; result: number | null }
        | undefined
      // A shortened rollout can end before the full step that followed a status update.
      if (
        "statusOnly" in item &&
        item.statusOnly &&
        (item.type === "tool-call" ? old?.input : old?.result)
      )
        continue
      const data =
        prepared && limit === toolLimitBytes ? prepared[index] : compress(item, toolLimitBytes)
      const input = item.type === "tool-call" ? data : null
      const result = item.type === "tool-result" ? data : null
      const text = "text" in item && item.type !== "tool-result" ? item.text : null
      const details = "details" in item ? item.details : null
      const size =
        Buffer.byteLength(text ?? details ?? "") +
        (input?.length ?? old?.input ?? 0) +
        (result?.length ?? old?.result ?? 0)
      insert.run({
        chatId,
        id,
        position: old?.position ?? position++,
        kind,
        at: item.at,
        text,
        details,
        name: item.type === "tool-call" ? item.name : null,
        input,
        result,
        failed: Number(item.type === "tool-result" && item.failed),
        size,
      })
      delta += size - (old?.size ?? 0)
      last = Math.max(last, item.at)
    }
    db.prepare(
      "UPDATE chats SET saved_size=saved_size+?, last_activity=max(last_activity,?) WHERE id=?",
    ).run(delta, last, chatId)
  }).immediate()
}
