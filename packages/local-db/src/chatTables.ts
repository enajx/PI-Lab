import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

/** Project and task IDs refer to local.db. Keep the path even if the project is removed. */
export const chats = sqliteTable(
  "chats",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    conversationId: text("conversation_id").notNull(),
    projectId: text("project_id"),
    projectPath: text("project_path").notNull(),
    source: text("source").notNull(),
    sourceApp: text("source_app"),
    title: text("title").notNull(),
    createdAt: integer("created_at").notNull(),
    lastActivity: integer("last_activity").notNull(),
    savedSize: integer("saved_size").notNull().default(0),
    transcriptPath: text("transcript_path"),
    taskId: text("task_id"),
  },
  (t) => [
    uniqueIndex("chat_conversation").on(t.agentId, t.conversationId),
    index("chat_project_activity").on(t.projectPath, t.lastActivity),
    index("chat_activity").on(t.lastActivity),
  ],
)

const chatReference = () =>
  text("chat_id")
    .notNull()
    .references(() => chats.id, { onDelete: "cascade" })

/** A tool call and its eventual result share one ID and position. */
export const chatItems = sqliteTable(
  "chat_items",
  {
    chatId: chatReference(),
    id: text("id").notNull(),
    position: integer("position").notNull(),
    kind: text("kind").notNull(),
    at: integer("at").notNull(),
    text: text("text"),
    toolName: text("tool_name"),
    toolInput: blob("tool_input", { mode: "buffer" }),
    toolResult: blob("tool_result", { mode: "buffer" }),
    failed: integer("failed", { mode: "boolean" }).notNull().default(false),
    details: text("details"),
    size: integer("size").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.chatId, t.id] }),
    uniqueIndex("chat_position").on(t.chatId, t.position),
  ],
)

/** Resume can add a session. A reset in a terminal can add a conversation. */
export const chatSessions = sqliteTable(
  "chat_sessions",
  {
    chatId: chatReference(),
    sessionId: text("session_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.chatId, t.sessionId] }), index("chat_session").on(t.sessionId)],
)

export const deletedChats = sqliteTable(
  "deleted_chats",
  {
    agentId: text("agent_id").notNull(),
    conversationId: text("conversation_id").notNull(),
    deletedAt: integer("deleted_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.conversationId] })],
)

/** Keep the one-time import marker in the database it describes. */
export const chatMeta = sqliteTable("chat_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
})
