import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  agentSessions,
  projects,
  resolveChatMigrationsDir,
  runChatMigrations,
  runMigrations,
} from "@pi-lab/local-db"
import { expect, test } from "vitest"
import { ActivityRegistry, systemActivityClock, systemActivityScheduler } from "../activity"
import { ChatRecorder } from "./chatRecorder"
import { ChatService } from "./chatService"
import { saveEvents } from "./chatStore"

test("a reset hook without a path cannot put old messages in a new conversation", async () => {
  const root = mkdtempSync(join(tmpdir(), "pl-reset-"))
  const local = runMigrations(join(root, "local.db"))
  const store = runChatMigrations(join(root, "chats.db"), resolveChatMigrationsDir(), null)
  const registry = new ActivityRegistry({
    clock: systemActivityClock,
    scheduler: systemActivityScheduler,
  })
  const service = new ChatService({
    db: local.db,
    registry,
    hookRoot: join(root, "hooks"),
    getDaemonClient: async () => {
      throw Error("unexpected terminal request")
    },
    claudeConfigDir: async () => root,
    agyHomeDir: async () => root,
    opencodeDatabase: async () => root,
    logger: console,
  })
  try {
    local.db.insert(projects).values({ id: "project", repoPath: root, name: "Example" }).run()
    local.db
      .insert(agentSessions)
      .values({
        id: "example",
        agentId: "claude-code",
        sessionId: "term",
        projectId: "project",
        conversationId: "first",
      })
      .run()
    const recorder = new ChatRecorder(
      local.db,
      store.sqlite,
      () => true,
      service.locate.bind(service),
    )
    service.start(recorder)
    const launch = service.prepareLaunch("claude-code")
    if (!launch) throw Error("missing hooks")
    const dir = join(root, "hooks", launch.key)
    const hook = (id: string, path: string | undefined) => {
      writeFileSync(
        join(dir, `${id}.json`),
        JSON.stringify({ hook_event_name: "SessionStart", session_id: id, transcript_path: path }),
      )
    }
    const path = join(root, "first.jsonl")
    writeFileSync(path, '{"type":"assistant","uuid":"a","message":{"content":"before reset"}}\n')
    hook("first", path)
    service.launched(launch.key, "term", root)
    const messages = () =>
      store.sqlite
        .prepare(
          "SELECT conversation_id,text FROM chats JOIN chat_items ON chats.id=chat_items.chat_id ORDER BY chat_items.rowid",
        )
        .all()
    await expect.poll(messages).toEqual([{ conversation_id: "first", text: "before reset" }])
    expect(await service.lastMessage("term")).toBe("before reset")
    local.sqlite
      .prepare(
        "UPDATE agent_sessions SET task_id='attached',task_rel_path='tasks.md' WHERE session_id='term'",
      )
      .run()
    recorder.afterStop("term")
    appendFileSync(path, '{"type":"assistant","uuid":"late","message":{"content":"late reply"}}\n')
    hook("second", undefined)
    await expect.poll(() => service.locate("term", "claude-code", "first")).toBeNull()
    expect(await service.locate("term", "claude-code", "second")).toBeNull()
    expect(await service.lastMessage("term")).toBeNull()
    const next = join(root, "second.jsonl")
    writeFileSync(next, '{"type":"assistant","uuid":"b","message":{"content":"after reset"}}\n')
    hook("second", next)
    await recorder.record("term", "second", next, false)
    appendFileSync(
      path,
      '{"type":"assistant","uuid":"last","message":{"content":"written after reset"}}\n',
    )
    recorder.afterStop("term")
    await recorder.record("term", "second", next, true)
    await expect.poll(messages).toEqual([
      { conversation_id: "first", text: "before reset" },
      { conversation_id: "first", text: "late reply" },
      { conversation_id: "second", text: "after reset" },
      { conversation_id: "first", text: "written after reset" },
    ])
    expect(
      store.sqlite
        .prepare(
          "SELECT chat_tasks.task_id FROM chat_tasks JOIN chats ON chats.id=chat_tasks.chat_id WHERE conversation_id='first'",
        )
        .pluck()
        .get(),
    ).toBe("attached")
    expect(
      store.sqlite
        .prepare("SELECT working_dir FROM chats WHERE conversation_id='first'")
        .pluck()
        .get(),
    ).toBe(root)
    expect(
      store.sqlite
        .prepare("SELECT count(*) FROM chat_sessions WHERE session_id='term'")
        .pluck()
        .get(),
    ).toBe(2)
  } finally {
    service.dispose()
    registry.dispose()
    local.sqlite.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test.each([
  "claude-code",
  "codex",
])("structured handoff for %s skips saved turns after restart and rejects excluded chats", async (agentId) => {
  const root = mkdtempSync(join(tmpdir(), "handoff-"))
  const local = runMigrations(join(root, "local.db"))
  const store = runChatMigrations(join(root, "chats.db"), resolveChatMigrationsDir(), null)
  const registry = new ActivityRegistry({
    clock: systemActivityClock,
    scheduler: systemActivityScheduler,
  })
  const service = new ChatService({
    db: local.db,
    registry,
    hookRoot: join(root, "hooks"),
    getDaemonClient: async () => {
      throw Error("unexpected terminal request")
    },
    claudeConfigDir: async () => root,
    agyHomeDir: async () => root,
    opencodeDatabase: async () => root,
    logger: console,
  })
  try {
    local.db.insert(projects).values({ id: "project", repoPath: root, name: "Example" }).run()
    const path = join(root, "test.jsonl")
    const line = (uuid: string, text: string) =>
      `${JSON.stringify(agentId === "codex" ? { type: "event_msg", timestamp: new Date(uuid === "different-id" ? 1 : Date.now() + 1000).toISOString(), payload: { type: "agent_message", id: uuid, message: text } } : { type: "assistant", uuid, message: { content: text } })}\n`
    writeFileSync(path, line("different-id", "structured"))
    local.db
      .insert(agentSessions)
      .values({
        id: "a",
        agentId,
        sessionId: "structured:first",
        projectId: "project",
        conversationId: "same",
      })
      .run()
    let enabled = true
    const recorder = new ChatRecorder(
      local.db,
      store.sqlite,
      () => enabled,
      async () => (agentId === "codex" ? null : path),
    )
    service.start(recorder)
    await recorder.record("structured:first", "same", path, false)
    const messages = () =>
      store.sqlite.prepare("SELECT text FROM chat_items ORDER BY position").pluck().all()
    expect(messages()).toEqual([])
    saveEvents(
      store.sqlite,
      {
        agentId,
        conversationId: "same",
        projectId: "project",
        projectPath: root,
        workingDir: root,
        taskId: null,
        taskRelPath: null,
        sessionId: "structured:first",
        transcriptPath: "",
        source: "pi-lab",
        sourceApp: null,
      },
      [{ type: "assistant", id: "stream", at: 1, text: "structured" }],
    )
    await service.markStructuredEnd("structured:first", agentId, "same")
    local.db
      .insert(agentSessions)
      .values({
        id: "b",
        agentId,
        sessionId: "term",
        projectId: "project",
        conversationId: "same",
      })
      .run()
    appendFileSync(path, line("next", "terminal"))
    await recorder.record("term", "same", path, false)
    appendFileSync(path, line("last", "late"))
    await service.flushTerminal("term", agentId, "same")
    const restarted = new ChatRecorder(
      local.db,
      store.sqlite,
      () => enabled,
      async () => (agentId === "codex" ? null : path),
    )
    await restarted.record("term", "same", path, false)
    expect(messages()).toEqual(["structured", "terminal", "late"])
    enabled = false
    await recorder.record("term", "same", path, false)
    enabled = true
    expect(() => service.assertCanStructure("term", agentId, "same")).toThrow(/saving/)
  } finally {
    service.dispose()
    registry.dispose()
    local.sqlite.close()
    rmSync(root, { recursive: true, force: true })
  }
})
