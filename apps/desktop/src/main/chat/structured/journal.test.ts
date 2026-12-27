import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveChatMigrationsDir, runChatMigrations } from "@pi-lab/local-db"
import { expect, onTestFinished, test } from "vitest"
import { type ChatOrigin, saveEvents } from "../chatStore"
import { savedItems } from "../savedChats"
import { Journal } from "./journal"

const origin: ChatOrigin = {
  agentId: "codex",
  conversationId: "example",
  projectId: null,
  projectPath: "/example",
  taskId: null,
  taskRelPath: null,
  workingDir: "/example",
  sessionId: "one",
  transcriptPath: "",
  source: "pi-lab",
  sourceApp: null,
}

/** Exercise the same SQLite migrations and save path as terminal sessions. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "chat-journal-"))
  const { sqlite } = runChatMigrations(join(dir, "chats.db"), resolveChatMigrationsDir(), null)
  onTestFinished(() => {
    sqlite.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { db: sqlite, journal: new Journal(sqlite, origin) }
}

test("Journal resumes with one replacement per changed item and retains the history through compaction", () => {
  const { db, journal } = fixture()
  saveEvents(db, origin, [{ type: "user", id: "first", text: "Start", at: 1 }])
  journal.record({ type: "thinking", id: "think", text: "Check file", at: 2 })
  journal.record({ type: "tool-call", id: "cmd", input: { command: "ls" }, name: "shell", at: 3 })
  const first = journal.read(null)
  expect(first.reset).toBe(true)
  expect(first.items.map((i) => i.position)).toEqual([0, 1, 2])
  const output = "Unicode 🪴".repeat(1000)
  journal.record({ type: "tool-result", id: "cmd", text: output, failed: false, at: 4 })
  journal.record({ type: "assistant", id: "reply", text: "A", at: 5 })
  journal.record({ type: "assistant", id: "reply", text: "AB", at: 6 })
  journal.record({ type: "assistant", id: "reply", text: "AB", at: 7 })
  journal.record({ type: "compact", id: "marker", at: 8 })
  journal.record({ type: "usage", input: 11, output: 12, context: 23, limit: 100 })
  const resumed = new Journal(db, { ...origin, sessionId: "two" })
  const missed = resumed.read(first.cursor)
  expect(missed.reset).toBe(false)
  expect(missed.items.map((i) => i.position)).toEqual([2, 3, 4, 5])
  expect(missed.items.flatMap((i) => i.events)).toMatchObject([
    { type: "tool-call", name: "shell", input: { command: "ls" } },
    { type: "tool-result", failed: false, text: output },
    { type: "assistant", text: "AB" },
    { type: "compact", id: "marker", at: 8 },
    { type: "usage", input: 11, output: 12, context: 23, limit: 100 },
  ])
  expect(resumed.read(missed.cursor)).toEqual({ cursor: missed.cursor, reset: false, items: [] })
  expect(resumed.read(null).items.map((i) => i.position)).toEqual([0, 1, 2, 3, 4, 5])
  expect(db.prepare("select count(*) from chats").pluck().get()).toBe(1)
})

test("Journal replaces an expired or foreign cursor with the correct conversation snapshot", () => {
  const { db, journal } = fixture()
  journal.record({ type: "user", id: "a", text: "one", at: 1 })
  const cursor = journal.read(null).cursor
  const other = new Journal(db, { ...origin, conversationId: "other" })
  other.record({ type: "user", id: "a", text: "two", at: 1 })
  expect(other.read(cursor)).toMatchObject({ reset: true, items: [{ events: [{ text: "two" }] }] })
  db.prepare("UPDATE chat_changes SET changed_at=0").run()
  journal.record({ type: "assistant", id: "b", text: "three", at: 2 })
  expect(journal.read(cursor)).toMatchObject({
    reset: true,
    items: [{ events: [{ text: "one" }] }, { events: [{ text: "three" }] }],
  })
})

test("Journal rolls back a failed change together with the shared item and outer session transaction", () => {
  const { db, journal } = fixture()
  db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON chat_changes BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END",
  )
  const event = { type: "user", id: "a", text: "one", at: 1 } as const
  expect(() => journal.record(event)).toThrow("journal unavailable")
  expect(db.prepare("SELECT count(*) FROM chats").pluck().get()).toBe(0)
  db.exec("DROP TRIGGER fail")
  expect(
    db.transaction(() => {
      journal.record(event)
      throw Error("session error")
    }),
  ).toThrow("session error")
  expect(journal.read(null)).toEqual({ cursor: 0, reset: true, items: [] })
})

test("Journal counts metadata bytes and keeps distinct provider thinking ids", () => {
  const { db, journal } = fixture()
  const thought = { type: "thinking", id: "pi-lab:usage", text: "one", at: 1 } as const
  journal.record(thought)
  journal.record({ type: "usage", input: 3, output: 2 })
  journal.record({ type: "usage", input: 300, output: 2 })
  expect(journal.read(null).items.flatMap((i) => i.events)).toEqual([
    thought,
    { type: "usage", input: 300, output: 2 },
  ])
  expect(db.prepare("SELECT saved_size FROM chats").pluck().get()).toBe(
    3 + Buffer.byteLength(JSON.stringify({ type: "usage", input: 300, output: 2 })),
  )
})

test("Journal shows a compaction marker in Past Sessions without displaying usage as a message", () => {
  const { db, journal } = fixture()
  journal.record({ type: "user", id: "a", text: "before", at: 1 })
  journal.record({ type: "compact", id: "c", at: 2 })
  journal.record({ type: "usage", input: 12, output: 3 })
  journal.record({ type: "assistant", id: "b", text: "after", at: 3 })
  const id = db.prepare("SELECT id FROM chats").pluck().get() as string
  expect(savedItems(db, id).map((item) => item.kind)).toEqual(["user", "compact", "assistant"])
  expect(db.prepare("SELECT id FROM chat_items WHERE kind='compact'").pluck().get()).toBe(
    "compact:c",
  )
})

test("reactions survive reconnect and appear under the original messages in Past sessions", () => {
  const { db, journal } = fixture()
  journal.record({ type: "user", id: "same", text: "Ask", at: 1 })
  journal.record({ type: "assistant", id: "same", text: "Go?", at: 2 })
  const { cursor } = journal.read(null)
  journal.record({ type: "reaction", id: "one", at: 3, target: "user:same", emoji: "🫶🏽" })
  journal.record({ type: "compact", id: "break", at: 4 })
  journal.record({ type: "reaction", id: "two", at: 5, target: "assistant:same", emoji: "👀" })
  expect(journal.read(cursor).items.flatMap((i) => i.events)).toMatchObject([
    { type: "reaction", target: "user:same", emoji: "🫶🏽" },
    { type: "compact" },
    { type: "reaction", target: "assistant:same", emoji: "👀" },
  ])
  const id = db.prepare("SELECT id FROM chats").pluck().get() as string
  expect(savedItems(db, id)).toMatchObject([
    { kind: "user", reactions: ["🫶🏽"] },
    { kind: "assistant", reactions: ["👀"] },
    { kind: "compact" },
  ])
})
