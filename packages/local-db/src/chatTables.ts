import {
  type AnySQLiteColumn,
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
    workingDir: text("working_dir"),
    toolLimitBytes: integer("tool_limit_bytes"),
    continuedFrom: text("continued_from").references((): AnySQLiteColumn => chats.id, {
      onDelete: "set null",
    }),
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

/** Task ids are scoped to a file. A resumed chat can be attached to another task. */
export const chatTasks = sqliteTable(
  "chat_tasks",
  {
    chatId: chatReference(),
    taskRelPath: text("task_rel_path").notNull(),
    taskId: text("task_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.chatId, t.taskRelPath, t.taskId] }),
    index("chat_task").on(t.taskRelPath, t.taskId),
  ],
)

/** Keep rejected matches so the same experiment is not linked again. */
export const chatExperiments = sqliteTable(
  "chat_experiments",
  {
    chatId: chatReference(),
    experimentId: text("experiment_id").notNull(),
    source: text("source").notNull(),
    removed: integer("removed", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.chatId, t.experimentId] }),
    index("chat_experiment").on(t.experimentId),
  ],
)

/** Cleanup must find a handoff file after restart even if the original chat was deleted. */
export const chatHandoffs = sqliteTable("chat_handoffs", {
  sessionId: text("session_id").primaryKey(),
  sourceChatId: text("source_chat_id").references(() => chats.id, { onDelete: "set null" }),
  contextPath: text("context_path").notNull(),
})
