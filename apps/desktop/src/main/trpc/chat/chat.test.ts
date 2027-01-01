import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import {
  agentSessions,
  projects,
  resolveChatMigrationsDir,
  runChatMigrations,
} from "@pi-lab/local-db"
import type { SessionInfo } from "@pi-lab/pty-daemon"
import { BUILTIN_AGENTS } from "@pi-lab/shared"
import Database from "better-sqlite3"
import { eq } from "drizzle-orm"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { AgentChatSearch } from "../../../server/agentChatSearch"
import { agyTranscriptPath } from "../../chat/agyHooks"
import { ChatRecorder } from "../../chat/chatRecorder"
import { ChatService } from "../../chat/chatService"
import { type ChatOrigin, saveEvents } from "../../chat/chatStore"
import { createCodexTranscriptParser } from "../../chat/codexTranscript"
import { hookGroups } from "../../chat/hookLaunch"
import { Journal } from "../../chat/structured/journal"
import { StructuredChats } from "../../chat/structured/service"
import { agentRestarts, restartAgentRecorded } from "../sessions/restart"
import { getOrCreateBranchWorkspace } from "../sessions/sessions"
import { createHarness, type Harness } from "../testHarness"

let h: Harness
let db: Database.Database
let service: ChatService
let projectId: string
const calls: string[][] = []
const live = new Map<string, SessionInfo>()

// Exercise the server procedures against real migrated databases. Intercept
// daemon spawn and tracking so none of the agents are started by this suite.
beforeEach(async () => {
  calls.length = 0
  live.clear()
  h = await createHarness(BUILTIN_AGENTS, {
    resolveAgentExecutable: async (command) => join(h.dataDir, "synthetic-bin", command),
    getAgentLaunchEnvironment: async () => ({
      CLAUDE_CONFIG_DIR: h.dataDir,
      CODEX_HOME: h.dataDir,
      GEMINI_HOME: h.dataDir,
    }),
  })
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  startRecording()
  h.context.sessionState = async (id) => (live.has(id) ? "alive" : "gone")
  vi.spyOn(h.client, "spawn").mockImplementation(async (params) => {
    const args = params.args ?? []
    calls.push(args)
    const id = randomUUID()
    const session = {
      id,
      args,
      command: params.command,
      cwd: params.cwd ?? "",
      cols: 80,
      rows: 24,
      createdAt: Date.now(),
      pid: null,
      alive: true,
    }
    live.set(id, session)
    return session
  })
  vi.spyOn(h.activityMonitor, "track").mockImplementation(async (input) => {
    h.db
      .insert(agentSessions)
      .values({
        sessionId: input.sessionId,
        projectId: input.projectId,
        agentId: input.agentId,
        workspaceId: input.workspaceId,
      })
      .run()
  })
})

afterEach(async () => {
  service.dispose()
  vi.restoreAllMocks()
  await h.dispose()
})

/** Reopen the store and hook folders as a server restart would. */
function startRecording(): void {
  db = runChatMigrations(join(h.dataDir, "chats.db"), resolveChatMigrationsDir(), null).sqlite
  service = new ChatService({
    db: h.db,
    registry: h.activityRegistry,
    hookRoot: join(h.dataDir, "hooks"),
    getDaemonClient: h.context.getDaemonClient,
    claudeConfigDir: async () => h.dataDir,
    agyHomeDir: async () => h.dataDir,
    opencodeDatabase: async () => join(h.dataDir, "opencode.db"),
    logger: console,
  })
  service.start(new ChatRecorder(h.db, db, () => true, service.locate.bind(service)))
  h.context.chat = service
}

/** Create synthetic conversation data, including the original in the provider's folder. */
function example(agentId: string): { chatId: string; origin: ChatOrigin } {
  const id = agentId === "opencode" ? "ses_123456" : randomUUID()
  const transcriptPath =
    agentId === "claude-code"
      ? join(h.dataDir, "projects", "demo", `${id}.jsonl`)
      : agentId === "gemini"
        ? agyTranscriptPath(h.dataDir, id)
        : agentId === "opencode"
          ? `${join(h.dataDir, "opencode.db")}#${id}`
          : join(
              h.dataDir,
              "sessions",
              "2026",
              "12",
              "22",
              `rollout-2026-12-22T00-00-00-${id}.jsonl`,
            )
  if (agentId === "opencode") {
    const source = new Database(join(h.dataDir, "opencode.db"))
    source.exec("CREATE TABLE session_v2(id TEXT PRIMARY KEY)")
    source.prepare("INSERT INTO session_v2 VALUES (?)").run(id)
    source.close()
  } else {
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(transcriptPath, '{"type":"user","message":{"content":"first message"}}\n')
  }
  const origin: ChatOrigin = {
    agentId,
    conversationId: id,
    projectId,
    projectPath: h.repoDir,
    sessionId: "old",
    taskId: null,
    taskRelPath: null,
    workingDir: h.repoDir,
    transcriptPath,
    source: "pi-lab",
    sourceApp: null,
  }
  saveEvents(db, origin, [
    { type: "user", id: "one", text: "first message", at: 1 },
    { type: "tool-call", id: "two", name: "shell", input: { cmd: "date" }, at: 2 },
    { type: "tool-result", id: "two", text: "today", failed: false, at: 3 },
    { type: "assistant", id: "three", text: "answer", at: 4 },
  ])
  return {
    chatId: db.prepare("SELECT id FROM chats WHERE agent_id=?").pluck().get(agentId) as string,
    origin,
  }
}

test("chat search opens the matching message or command after the original is gone", async () => {
  const { chatId, origin } = example("codex")
  unlinkSync(origin.transcriptPath)
  saveEvents(db, origin, [
    { type: "thinking", id: "private", text: "privateprobe", at: 5 },
    {
      type: "tool-call",
      id: "command",
      name: "shell",
      input: { command: ["bash", "-lc", "printf orchardprobe"], description: "hiddenprobe" },
      at: 6,
    },
    { type: "tool-result", id: "command", text: "resultprobe", at: 7, failed: false },
    {
      type: "assistant",
      id: "reply",
      text: "Adjust the learning rate. 模型学习率太高。学習率を調整します。",
      at: 8,
    },
  ])
  const api = h.caller.chat
  const chat = await api.saved({ chatId })
  const work = chat.items.find(
    (item) =>
      item.kind === "work" &&
      item.steps.some((step) => step.kind === "tool" && step.summary.includes("orchardprobe")),
  )
  if (work?.kind !== "work") throw Error("Expected a tool call in the saved chat")
  const step = work.steps.find((step) => step.kind === "tool")
  expect(await api.search({ query: "orchardprobe" })).toEqual([
    expect.objectContaining({
      chatId,
      itemId: step?.id,
      at: 6,
      kind: "tool-call",
      snippet: "printf orchardprobe",
    }),
  ])
  for (const query of ["learning RATE", "学习率", "学習率", "模型", "习", "し", "ます"]) {
    expect(await api.search({ query })).toEqual([
      expect.objectContaining({
        chatId,
        itemId: chat.items.at(-1)?.id,
        kind: "assistant",
        agentLabel: "Codex",
        at: 8,
        title: chat.title,
        projectId,
        snippet: expect.stringContaining("学习率太高。学習率"),
      }),
    ])
  }
  for (const query of [
    "privateprobe",
    "resultprobe",
    "hiddenprobe",
    "学习高",
    "   ",
    "***",
    '" OR *',
  ]) {
    expect(await api.search({ query })).toEqual([])
  }
  expect(await api.search({ query: "date" })).toHaveLength(1)
  saveEvents(db, origin, [
    { type: "tool-call", id: "two", name: "shell", input: { cmd: "newcommand" }, at: 9 },
    { type: "assistant", id: "reply", text: "Updated reply", at: 10 },
  ])
  expect(await api.search({ query: "date" })).toEqual([])
  expect(await api.search({ query: "learning" })).toEqual([])
  expect(await api.search({ query: "newcommand" })).toHaveLength(1)
  await api.deleteSaved({ chatId })
  expect(await api.search({ query: "newcommand" })).toEqual([])
  expect(calls).toHaveLength(0)
})

test.each([
  ["python3", "-c", "print(1234)", "python3", "python3 -c print(1234)"],
  ["customtool", "-lc", "run", "customtool", "customtool -lc run"],
  ["/bin/sh", "-c", "echo result", "result", "echo result"],
  ["/bin/zsh", "-lc", "echo found", "found", "echo found"],
])("chat search shows the same Codex command for %s %s as the saved chat", async (program, flag, script, query, expected) => {
  const { chatId, origin } = example("codex")
  const parser = createCodexTranscriptParser()
  const item = {
    type: "CommandExecution",
    id: "run",
    command: [program, flag, script],
    exit_code: 0,
  }
  const records = [
    {
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: { type: "UserMessage", id: "prompt", content: [{ text: "run" }] },
      },
    },
    {
      type: "response_item",
      payload: {
        type: "function_call",
        call_id: "started",
        name: "exec_command",
        arguments: JSON.stringify({ cmd: expected }),
      },
    },
    { type: "event_msg", payload: { type: "item_completed", item } },
    { type: "event_msg", payload: { type: "task_complete" } },
  ]
  saveEvents(
    db,
    origin,
    records.flatMap((record) => parser.parseLine(JSON.stringify(record))),
  )
  const chat = await h.caller.chat.saved({ chatId })
  const steps = chat.items.flatMap((item) => (item.kind === "work" ? item.steps : []))
  const step = steps.find((step) => step.id === "tool-call:run")
  expect(steps.some((step) => step.id === "tool-call:started")).toBe(false)
  expect(step).toMatchObject({ summary: `shell: ${expected}` })
  expect(await h.caller.chat.search({ query })).toEqual([
    expect.objectContaining({ chatId, itemId: step?.id, snippet: expected }),
  ])
})

test("chat search limits long command snippets to the actual match and skips non-command tool inputs", async () => {
  const { origin } = example("codex")
  saveEvents(db, origin, [
    {
      type: "tool-call",
      id: "command",
      name: "shell_command",
      input: `printf ${"x".repeat(12000)} && echo lastword`,
      at: 10,
    },
    { type: "tool-call", id: "patch", name: "apply_patch", input: "filebody", at: 11 },
    {
      type: "tool-call",
      id: "write",
      name: "Write",
      input: { path: "notes", content: "filebody" },
      at: 12,
    },
  ])
  const results = await h.caller.chat.search({ query: "lastword" })
  expect(results).toHaveLength(1)
  expect(results[0]?.snippet).toContain("lastword")
  expect(results[0]?.snippet.length).toBeLessThanOrEqual(512)
  expect(await h.caller.chat.search({ query: "filebody" })).toEqual([])
})

test("chat search applies project scope before limiting matches and follows re-added folders", async () => {
  const { chatId, origin } = example("claude-code")
  const other = h.db
    .insert(projects)
    .values({ name: "Other", repoPath: join(h.dataDir, "other") })
    .returning()
    .get()
  saveEvents(
    db,
    {
      ...origin,
      agentId: "codex",
      conversationId: randomUUID(),
      projectId: other.id,
      projectPath: other.repoPath,
    },
    [{ type: "user", id: "first", text: "A matching message", at: 9 }],
  )
  const api = h.caller.chat
  expect(await api.search({ query: "message" })).toEqual([
    expect.objectContaining({ agentId: "codex", projectName: "Other", projectId: other.id }),
    expect.objectContaining({ agentId: "claude-code", chatId, projectId }),
  ])
  expect(await api.search({ query: "message", projectId, limit: 1 })).toEqual([
    expect.objectContaining({ chatId, projectId, itemId: "user:one" }),
  ])
  expect(await api.search({ query: "message", offset: 1, limit: 1 })).toEqual([
    expect.objectContaining({ chatId, projectId, itemId: "user:one" }),
  ])
  h.db.delete(projects).where(eq(projects.id, other.id)).run()
  expect(await api.search({ query: "message", limit: 1 })).toEqual([
    expect.objectContaining({ chatId, projectId }),
  ])
  expect(await api.search({ query: "message", projectId: other.id })).toEqual([])
  const replacement = h.db
    .insert(projects)
    .values({ name: "Back", repoPath: other.repoPath })
    .returning()
    .get()
  expect(await api.search({ query: "message", limit: 1 })).toEqual([
    expect.objectContaining({ agentId: "codex", projectId: replacement.id, projectName: "Back" }),
  ])
})

test("chat search reads only one page of message bodies for a common word", async () => {
  const { origin } = example("claude-code")
  saveEvents(
    db,
    origin,
    Array.from({ length: 200 }, (_, i) => ({
      type: "user",
      id: `entry-${i}`,
      text: "Measure the learning rate",
      at: 100 + i,
    })),
  )
  // Count content reads, including snippets. These synthetic messages need no decoding.
  let reads = 0
  db.function("chat_search_text", (_kind: string, text: string, _name: string, _input: Buffer) => {
    reads++
    return text
  })
  const results = await h.caller.chat.search({ query: "measure", offset: 100 })
  expect(results).toHaveLength(50)
  expect(results[0]?.at).toBe(199)
  expect(reads).toBeLessThanOrEqual(50)
})

test("past sessions read the saved chat without a transcript, including work, and follow a re-added project", async () => {
  const { chatId, origin } = example("claude-code")
  unlinkSync(origin.transcriptPath)
  const other = h.db
    .insert(projects)
    .values({ name: "Other", repoPath: join(h.dataDir, "other") })
    .returning()
    .get()
  expect(await h.caller.chat.pastSessions({ projectId: other.id })).toEqual([])
  h.db.delete(projects).where(eq(projects.id, projectId)).run()
  await expect(h.caller.chat.saved({ chatId })).rejects.toMatchObject({ code: "NOT_FOUND" })
  const replacement = (await h.caller.projects.open({ path: h.repoDir })).id
  const list = await h.caller.chat.pastSessions({ projectId: replacement })
  expect(list).toEqual([
    expect.objectContaining({
      chatId,
      agentLabel: "Claude Code",
      title: "first message",
      projectId: replacement,
      lastActivity: 4,
      savedSize: expect.any(Number),
    }),
  ])
  expect(await h.caller.chat.saved({ chatId })).toMatchObject({
    running: false,
    items: [
      { kind: "user", text: "first message" },
      { kind: "work", steps: [{ summary: "shell: date", result: "today" }] },
      { kind: "assistant", text: "answer" },
    ],
  })
  expect(calls).toEqual([])
})

test.each([
  ["claude-code", "--resume"],
  ["codex", "resume"],
  ["gemini", "--conversation"],
  ["opencode", "--session"],
  ["pi", "--session-id"],
  ["omp", "--session-id"],
])("past sessions resume %s once, focus the same terminal and refuse deletion while running", async (agent, flag) => {
  const { chatId, origin } = example(agent)
  const api = h.caller.chat
  expect(await api.continueSaved({ chatId })).toEqual({ status: "confirm", mode: "resume" })
  expect(calls).toHaveLength(0)
  const confirm = { chatId, confirm: true, confirmedMode: "resume" as const }
  const [first, second] = await Promise.all([
    api.continueSaved(confirm),
    api.continueSaved(confirm),
  ])
  if (first.status === "confirm" || second.status === "confirm") throw Error("Expected a launch")
  expect(first.sessionId).toBe(second.sessionId)
  expect(calls).toHaveLength(1)
  expect(calls[0]?.[calls[0].indexOf(flag) + 1]).toBe(origin.conversationId)
  expect(await api.pastSessions({ projectId })).toEqual([])
  expect(await api.continueSaved({ chatId })).toMatchObject({
    status: "live",
    sessionId: first.sessionId,
  })
  await expect(api.deleteSaved({ chatId })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
  expect(calls).toHaveLength(1)
})

test.each([
  "server restart",
  "daemon upgrade",
])("past sessions protect a chat while a %s resumes it", async (recovery) => {
  const { chatId, origin } = example("claude-code")
  const workspace = await getOrCreateBranchWorkspace(h.db, projectId)
  const row = h.db
    .insert(agentSessions)
    .values({
      sessionId: "old",
      agentId: origin.agentId,
      workspaceId: workspace.id,
      conversationId: origin.conversationId,
      projectId,
      state: "exited",
      endReason: recovery === "server restart" ? "gone" : "restarted",
    })
    .returning()
    .get()
  vi.spyOn(h.client, "list").mockImplementation(async () => [...live.values()])
  // Hold the restart after its duplicate check but before its spawn.
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const resolveCommand = h.context.resolveAgentExecutable
  const lookup = vi
    .spyOn(h.context, "resolveAgentExecutable")
    .mockImplementationOnce(async (command) => {
      await blocked
      return resolveCommand(command)
    })
  const restart =
    recovery === "server restart"
      ? agentRestarts.restartAll(h.context)
      : restartAgentRecorded(h.context, row)
  await expect.poll(() => lookup.mock.calls.length).toBe(1)
  const action =
    recovery === "server restart"
      ? h.caller.chat.continueSaved({ chatId, confirm: true, confirmedMode: "resume" })
      : h.caller.chat.deleteSaved({ chatId })
  const outcomes = Promise.allSettled([restart, action])
  await new Promise<void>((resolve) => setImmediate(resolve))
  release()
  const [restarted, result] = await outcomes
  expect(restarted.status).toBe("fulfilled")
  expect(calls).toHaveLength(1)
  expect(calls[0]).toContain(origin.conversationId)
  if (recovery === "server restart")
    expect(result).toMatchObject({ status: "fulfilled", value: { status: "live" } })
  else expect(result).toMatchObject({ status: "rejected", reason: { code: "PRECONDITION_FAILED" } })
  expect((await h.caller.chat.saved({ chatId })).running).toBe(true)
})

test("past sessions delete only the copy, block automatic reimport and allow a later explicit resume", async () => {
  const { chatId, origin } = example("claude-code")
  const content = readFileSync(origin.transcriptPath, "utf8")
  await h.caller.chat.deleteSaved({ chatId })
  expect(readFileSync(origin.transcriptPath, "utf8")).toBe(content)
  saveEvents(db, origin, [{ type: "user", id: "one", text: "first message", at: 1 }])
  expect(await h.caller.chat.pastSessions({ projectId })).toEqual([])
  await expect(h.caller.chat.saved({ chatId })).rejects.toMatchObject({ code: "NOT_FOUND" })
  const hook = service.prepareLaunch("claude-code")
  if (!hook) throw Error("Missing hook")
  h.db
    .insert(agentSessions)
    .values({
      sessionId: "new",
      projectId,
      agentId: "claude-code",
      conversationId: origin.conversationId,
    })
    .run()
  const event = {
    hook_event_name: "SessionStart",
    source: "resume",
    session_id: origin.conversationId,
    transcript_path: origin.transcriptPath,
  }
  writeFileSync(join(h.dataDir, "hooks", hook.key, "event.json"), JSON.stringify(event))
  service.launched(hook.key, "new", h.repoDir)
  await expect.poll(() => db.prepare("SELECT count(*) FROM chats").pluck().get()).toBe(1)
  expect(existsSync(origin.transcriptPath)).toBe(true)
})

test.each([
  "pi",
  "omp",
])("%s offers saved history when the original worktree is gone", async (agentId) => {
  const { chatId } = example(agentId)
  db.prepare("UPDATE chats SET working_dir=? WHERE id=?").run(join(h.dataDir, "gone"), chatId)
  const api = h.caller.chat
  expect(await api.continueSaved({ chatId })).toMatchObject({ status: "confirm", mode: "new" })
  expect(calls).toHaveLength(0)
})

test("past sessions ask again before starting a new session if the original disappears", async () => {
  const { chatId, origin } = example("claude-code")
  const api = h.caller.chat
  expect(await api.continueSaved({ chatId })).toMatchObject({ mode: "resume" })
  unlinkSync(origin.transcriptPath)
  expect(await api.continueSaved({ chatId, confirm: true, confirmedMode: "resume" })).toEqual({
    status: "confirm",
    mode: "new",
  })
  expect(await api.continueSaved({ chatId, confirm: true })).toEqual({
    status: "confirm",
    mode: "new",
  })
  expect(calls).toEqual([])
  const result = await api.continueSaved({ chatId, confirm: true, confirmedMode: "new" })
  expect(result.status).toBe("started")
  expect(calls[0]).not.toContain("--resume")
  expect(calls[0]).toContain("--session-id")
  const folder = join(h.dataDir, "hooks")
  const history = join(folder, readdirSync(folder)[0] ?? "", "history.txt")
  expect(statSync(history).mode & 0o777).toBe(0o600)
  expect(readFileSync(history, "utf8")).toContain("first message")
  expect(readFileSync(history, "utf8")).not.toContain("today")
  expect(calls[0]?.join(" ")).not.toContain("first message")
  service.dispose()
  startRecording()
  expect(existsSync(history)).toBe(true)
  service.dispose()
  h.db.update(agentSessions).set({ state: "exited" }).run()
  startRecording()
  expect(existsSync(history)).toBe(false)
})

test("past sessions wait for an unresponsive daemon before resuming or deleting", async () => {
  const { chatId, origin } = example("codex")
  h.db
    .insert(agentSessions)
    .values({
      sessionId: "old",
      agentId: "codex",
      projectId,
      state: "exited",
      conversationId: origin.conversationId,
    })
    .run()
  h.context.sessionState = async () => "unknown"
  await expect(
    h.caller.chat.continueSaved({ chatId, confirm: true, confirmedMode: "resume" }),
  ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
  await expect(h.caller.chat.deleteSaved({ chatId })).rejects.toMatchObject({
    code: "PRECONDITION_FAILED",
  })
  expect(calls).toHaveLength(0)
})

test("past sessions focus the live terminal when a previous daemon is unreachable", async () => {
  const { chatId, origin } = example("codex")
  const workspace = await getOrCreateBranchWorkspace(h.db, projectId)
  const common = {
    agentId: origin.agentId,
    conversationId: origin.conversationId,
    projectId,
    workspaceId: workspace.id,
  }
  h.db
    .insert(agentSessions)
    .values([
      { ...common, sessionId: "old", state: "exited", endReason: "gone" },
      { ...common, sessionId: "present", state: "working" },
    ])
    .run()
  saveEvents(db, { ...origin, sessionId: "present" }, [
    { type: "user", id: "four", text: "next question", at: 10 },
  ])
  h.context.sessionState = async (id) => (id === "present" ? "alive" : "unknown")
  expect(await h.caller.chat.pastSessions({ projectId })).toEqual([])
  expect(await h.caller.chat.continueSaved({ chatId })).toMatchObject({
    status: "live",
    sessionId: "present",
  })
  await expect(h.caller.chat.deleteSaved({ chatId })).rejects.toMatchObject({
    code: "PRECONDITION_FAILED",
  })
  expect(calls).toHaveLength(0)
})

test("past sessions keep the agent title when the file is removed", async () => {
  const id = randomUUID()
  const path = join(h.dataDir, `${id}.jsonl`)
  writeFileSync(
    path,
    [
      JSON.stringify({ type: "user", message: { content: "first message" } }),
      JSON.stringify({ type: "custom-title", customTitle: "A project question", sessionId: id }),
      "",
    ].join("\n"),
  )
  const hooks = service.prepareLaunch("claude-code")
  if (!hooks) throw Error("Missing hook")
  h.db
    .insert(agentSessions)
    .values({
      sessionId: "title",
      projectId,
      agentId: "claude-code",
      conversationId: id,
      state: "exited",
    })
    .run()
  writeFileSync(
    join(h.dataDir, "hooks", hooks.key, "event.json"),
    JSON.stringify({ hook_event_name: "Stop", session_id: id, transcript_path: path }),
  )
  service.launched(hooks.key, "title", h.repoDir)
  await expect
    .poll(() => db.prepare("SELECT title FROM chats").pluck().get(), { timeout: 600 })
    .toBe("A project question")
  unlinkSync(path)
  expect((await h.caller.chat.pastSessions({ projectId }))[0]?.title).toBe("A project question")
})

test("a failed agy launch discards the private MCP file immediately", async () => {
  const tools = new AgentChatSearch(h.activityRegistry, () => h.context)
  h.context.agentChatSearch = tools
  h.context.getAgentLaunchEnvironment = async () => ({
    GEMINI_HOME: join(h.dataDir, "synthetic-home"),
  })
  await h.caller.settings.updateEditor({ agentChatSearchEnabled: true })
  vi.mocked(h.client.spawn).mockRejectedValueOnce(new Error("test spawn failed"))
  await expect(
    h.caller.sessions.start({ projectId, agentId: "gemini", origin: "project" }),
  ).rejects.toThrow("test spawn failed")
  tools.dispose()
  const launch = vi.mocked(h.client.spawn).mock.calls.at(-1)?.[0]
  const hooks = launch?.env?.PI_LAB_HOOK_DIR
  if (!hooks) throw Error("Missing private folder")
  expect(launch?.args).toContain(join(hooks, "agy"))
  expect(existsSync(join(hooks, "agy"))).toBe(false)
})

test("launches cannot inherit chat access or reuse another workspace's private folder", async () => {
  const tools = new AgentChatSearch(h.activityRegistry, () => h.context)
  h.context.agentChatSearch = tools
  const outer = join(h.dataDir, "outer")
  mkdirSync(outer)
  h.context.getAgentLaunchEnvironment = async () => ({
    GEMINI_HOME: join(h.dataDir, "synthetic-home"),
    PI_LAB_CHAT_TOKEN: "outer-token",
    PI_LAB_HOOK_DIR: outer,
  })
  await h.caller.sessions.start({ projectId, agentId: "claude-code", origin: "project" })
  const off = vi.mocked(h.client.spawn).mock.calls.at(-1)?.[0]
  await h.caller.settings.updateEditor({ agentChatSearchEnabled: true })
  const workspace = await getOrCreateBranchWorkspace(h.db, projectId)
  await h.caller.workspaces.launchAgent({ workspaceId: workspace.id, agentId: "gemini" })
  const agy = vi.mocked(h.client.spawn).mock.calls.at(-1)?.[0]
  tools.dispose()
  expect(readdirSync(outer)).toEqual([])
  expect(agy?.args).toContain(join(agy?.env?.PI_LAB_HOOK_DIR ?? "", "agy"))
  for (const launch of [off, agy]) {
    expect(launch?.env?.PI_LAB_CHAT_TOKEN).toBeUndefined()
    expect(launch?.unsetEnv).toContain("PI_LAB_CHAT_TOKEN")
  }
})

test("Continue with checks the target and edited text, including when a start is retried", async () => {
  const { chatId } = example("claude-code")
  const target = { chatId, agentId: "codex", model: null }
  const preview = await h.caller.chat.handoffPreview(target)
  expect(preview.text).toContain("first message")
  expect(preview.text).not.toContain("today")
  const input = {
    ...target,
    workspaceMode: "main" as const,
    text: "an edited excerpt",
    launchId: randomUUID(),
  }
  await expect(h.caller.chat.continueWith({ ...input, agentId: "claude-code" })).rejects.toThrow(
    /different agent/i,
  )
  await expect(
    h.caller.chat.continueWith({ ...input, text: "x".repeat(preview.maxBytes + 1) }),
  ).rejects.toThrow(/too long|shorten/i)
  await expect(h.caller.chat.continueWith({ ...input, text: "  " })).rejects.toThrow()
  expect(calls).toHaveLength(0)
  const started = await h.caller.chat.continueWith(input)
  expect(await h.caller.chat.continueWith(input)).toEqual(started)
  expect(calls).toHaveLength(1)
  expect(calls.flat().join(" ")).not.toContain(input.text)
  const { context_path: path } = db
    .prepare("SELECT context_path FROM chat_handoffs WHERE session_id=?")
    .get(started.sessionId) as { context_path: string }
  expect(readFileSync(path, "utf8")).toContain("today")
  expect(readFileSync(path, "utf8")).toContain("first message")
  const next = {
    ...example("codex").origin,
    conversationId: randomUUID(),
    sessionId: started.sessionId,
  }
  saveEvents(db, next, [{ type: "user", id: "a", at: 6, text: "question" }])
  const source = await h.caller.chat.saved({ chatId })
  expect(source.continuedTo).toEqual([expect.objectContaining({ agentId: "codex" })])
  const reset = { ...next, conversationId: randomUUID() }
  saveEvents(db, reset, [{ type: "user", id: "b", at: 8, text: "after clear" }])
  expect((await h.caller.chat.saved({ chatId })).continuedTo).toHaveLength(1)
})

test("A rejected Continue with launch leaves no text file or link", async () => {
  const { chatId } = example("codex")
  vi.mocked(h.client.spawn).mockRejectedValueOnce(new Error("test spawn failed"))
  await expect(
    h.caller.chat.continueWith({
      chatId,
      agentId: "claude-code",
      text: "edited",
      workspaceMode: "main",
      launchId: randomUUID(),
    }),
  ).rejects.toThrow("test spawn failed")
  expect(db.prepare("SELECT * FROM chat_handoffs").all()).toEqual([])
  const folder = join(h.dataDir, "hooks")
  expect(
    readdirSync(folder, { recursive: true }).filter((file) => file.toString().endsWith(".txt")),
  ).toEqual([])
})

test("A target that exits during attach leaves no private files or pending chat link", async () => {
  const { chatId } = example("codex")
  vi.mocked(h.activityMonitor.track).mockImplementationOnce(async (input) => {
    h.db
      .insert(agentSessions)
      .values({
        sessionId: input.sessionId,
        projectId: input.projectId,
        agentId: input.agentId,
        workspaceId: input.workspaceId,
        state: "exited",
      })
      .run()
  })
  const { sessionId } = await h.caller.chat.continueWith({
    chatId,
    agentId: "claude-code",
    text: "private opening text",
    workspaceMode: "main",
    launchId: randomUUID(),
  })
  await expect
    .poll(() =>
      readdirSync(join(h.dataDir, "hooks"), { recursive: true }).filter((file) =>
        file.toString().endsWith(".txt"),
      ),
    )
    .toEqual([])
  expect(
    db.prepare("SELECT * FROM chat_handoffs WHERE session_id=?").get(sessionId),
  ).toBeUndefined()
})

test("A first turn written after StopFailure still offers Continue with without a new hook", async () => {
  const id = randomUUID()
  const sessionId = "late"
  const path = join(h.dataDir, `${id}.jsonl`)
  writeFileSync(path, "")
  h.db
    .insert(agentSessions)
    .values({ sessionId, projectId, agentId: "claude-code", conversationId: id })
    .run()
  const hooks = service.prepareLaunch("claude-code")
  if (!hooks) throw Error("Missing hook")
  const filename = join(h.dataDir, "hooks", hooks.key, "event.json")
  writeFileSync(
    filename,
    JSON.stringify({
      hook_event_name: "StopFailure",
      error: "rate_limit",
      session_id: id,
      transcript_path: path,
    }),
  )
  const seen: string[] = []
  const stream = await h.caller.chat.sessionHistory({ sessionId })
  const sub = stream.subscribe({
    next: (history) => {
      if (history?.usageLimit) seen.push(history.chat.title)
    },
  })
  try {
    service.launched(hooks.key, sessionId, h.repoDir)
    await expect.poll(() => service.usageLimit(sessionId)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 100))
    writeFileSync(
      path,
      `${JSON.stringify({ type: "user", message: { content: "Compare all groups" } })}\n`,
    )
    await expect.poll(() => seen, { timeout: 3000 }).toEqual(["Compare all groups"])
  } finally {
    sub.unsubscribe()
  }
})

test("Continue with in the LaTeX editor keeps the launch view and paper folder", async () => {
  const { chatId } = example("codex")
  const dir = join(h.dataDir, "paper")
  mkdirSync(dir)
  writeFileSync(join(dir, "main.tex"), "\\documentclass{article}\n")
  await h.caller.paper.link({ projectId, dir, rootChoice: null })
  await h.caller.chat.continueWith({
    chatId,
    agentId: "claude-code",
    origin: "latex",
    text: "previous results",
    workspaceMode: "main",
    launchId: randomUUID(),
  })
  expect(h.activityMonitor.track).toHaveBeenCalledWith(expect.objectContaining({ origin: "latex" }))
  expect(calls[0]).toContain(dir)
})

test("task chats follow the project folder and distinguish files that reuse an id", async () => {
  const { origin, chatId } = example("codex")
  const task = { taskId: "controls", relPath: "notes/TODO.md" }
  saveEvents(db, { ...origin, taskRelPath: task.relPath, taskId: task.taskId }, [
    { type: "user", id: "run", text: "Collect control samples", at: 5 },
  ])
  unlinkSync(origin.transcriptPath)
  h.db.delete(projects).where(eq(projects.id, projectId)).run()
  const replacement = (await h.caller.projects.open({ path: h.repoDir })).id
  const query = { projectId: replacement, ...task }
  expect(await h.caller.chat.taskChats({ ...query, relPath: "TODO.md" })).toEqual([])
  expect(await h.caller.chat.taskChats(query)).toEqual([
    expect.objectContaining({ chatId, projectId: replacement }),
  ])
  expect(await h.caller.chat.chatTasks({ chatId })).toEqual([task])
})

test("experiment chats respect grouped results, repeated sessions and the configured table", async () => {
  const one = example("claude-code")
  const two = example("codex")
  const id = `claude-code:${one.origin.conversationId}`
  const next = `codex:${two.origin.conversationId}`
  const relPath = "research/runs.md"
  mkdirSync(join(h.repoDir, "research"))
  writeFileSync(
    join(h.repoDir, relPath),
    [
      "| id | question | PI Lab session | status |",
      "| --- | --- | --- | --- |",
      `| same | A | ${id} | COMPLETED |`,
      `| first/same | B | ${next} | RUNNING |`,
      `| sample | A \\| B | \`${id}\`, ${next} | COMPLETED |`,
      "",
      "| PI Lab session | ID |",
      "| --- | --- |",
      `| ${next} | sample |`,
      `| ${id} | validation |`,
    ].join("\n"),
  )
  const experiments = ["first/same", "second/same", "sample", "final/validation"]
  const api = h.caller.chat
  const rows = await api.experimentChats({ projectId, relPath, experiments })
  expect(
    rows.map(({ source, experiment, chat }) => [source, experiment, chat.agentId].join(" ")).sort(),
  ).toEqual([
    "recorded final/validation claude-code",
    "recorded first/same codex",
    "recorded sample claude-code",
    "recorded sample codex",
  ])
  await expect(
    api.experimentChats({ projectId, relPath: "../outside.md", experiments }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" })
  await expect(
    api.changeExperimentChat({ chatId: one.chatId, experiment: "sample", replacement: null }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" })
  await h.caller.science.experiments.saveSetup({
    projectId,
    runsFile: relPath,
    resultsFolder: null,
    structure: null,
  })
  expect(await api.experimentChats({ projectId, relPath: "EXPERIMENTS.md", experiments })).toEqual(
    rows,
  )
})

test("experiment chats prefer a recorded session over a guess and corrections cannot cross projects", async () => {
  const { origin, chatId } = example("codex")
  const recorded = example("claude-code")
  const away = h.db
    .insert(projects)
    .values({ name: "Other", repoPath: join(h.dataDir, "away") })
    .returning()
    .get()
  saveEvents(
    db,
    { ...origin, projectId: away.id, projectPath: away.repoPath, conversationId: randomUUID() },
    [{ type: "user", id: "title", text: "Other project", at: 1 }],
  )
  const api = h.caller.chat
  const elsewhere = (await api.experimentChoices({ projectId: away.id }))[0]
  if (!elsewhere) throw Error("Missing chat in another project")
  saveEvents(db, origin, [
    {
      type: "tool-call",
      id: "launch",
      name: "exec_command",
      input: { cmd: "python3 run_experiment.py --experiment trial" },
      at: 8,
    },
    { type: "tool-result", id: "launch", text: "ok", failed: false, at: 9 },
  ])
  const input = { projectId, relPath: "EXPERIMENTS.md", experiments: ["trial"] }
  const before = await api.experimentChats(input)
  expect(before).toEqual([
    { experiment: "trial", source: "found", chat: expect.objectContaining({ chatId }) },
  ])
  await expect(
    api.changeExperimentChat({ experiment: "trial", chatId, replacement: elsewhere.chatId }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" })
  expect(await api.experimentChats(input)).toEqual(before)
  const registry = join(h.repoDir, input.relPath)
  writeFileSync(registry, "| id | PI Lab session |\n|---|---|\n| trial | codex:unknown |\n")
  expect(await api.experimentChats(input)).toEqual([])
  writeFileSync(
    registry,
    `| id | PI Lab session |\n|---|---|\n| trial | claude-code:${recorded.origin.conversationId} |\n`,
  )
  expect(await api.experimentChats(input)).toEqual([
    {
      experiment: "trial",
      source: "recorded",
      chat: expect.objectContaining({ chatId: recorded.chatId }),
    },
  ])
})

test("the session reference follows a main conversation reset and ignores child hooks", async () => {
  const { origin } = example("claude-code")
  h.db
    .insert(agentSessions)
    .values({
      sessionId: "current",
      projectId,
      agentId: origin.agentId,
      conversationId: origin.conversationId,
    })
    .run()
  const hooks = service.prepareLaunch(origin.agentId)
  if (!hooks) throw Error("Missing hook")
  const folder = join(h.dataDir, "hooks", hooks.key)
  const event = (name: string, id: string, child: boolean) =>
    writeFileSync(
      join(folder, `${name}.json`),
      JSON.stringify({
        hook_event_name: "SessionStart",
        session_id: id,
        transcript_path: origin.transcriptPath,
        ...(child ? { agent_id: "subagent" } : {}),
      }),
    )
  event("first", origin.conversationId, false)
  service.launched(hooks.key, "current", h.repoDir)
  const ref = () => readFileSync(join(folder, "chat-reference"), "utf8")
  expect(ref()).toBe(`claude-code:${origin.conversationId}`)
  const nextId = randomUUID()
  event("clear", nextId, false)
  await expect.poll(ref).toBe(`claude-code:${nextId}`)
  event("child", randomUUID(), true)
  await expect.poll(() => existsSync(join(folder, "child.json"))).toBe(false)
  expect(ref()).toBe(`claude-code:${nextId}`)
})

test("a rejected experiment chat stays removed when a registry entry arrives later", async () => {
  const { chatId, origin } = example("claude-code")
  const alternate = example("codex")
  saveEvents(db, origin, [
    {
      type: "tool-call",
      id: "launch",
      name: "Bash",
      input: { command: "uv run train.py --experiment trial" },
      at: 8,
    },
    { type: "tool-result", id: "launch", text: "ok", failed: false, at: 9 },
  ])
  const input = { projectId, relPath: "EXPERIMENTS.md", experiments: ["trial"] }
  const api = h.caller.chat
  expect(await api.experimentChats(input)).toHaveLength(1)
  await api.changeExperimentChat({ chatId, experiment: "trial", replacement: alternate.chatId })
  writeFileSync(
    join(h.repoDir, input.relPath),
    `| id | PI Lab session |\n|---|---|\n| trial | claude-code:${origin.conversationId} |\n`,
  )
  expect(await api.experimentChats(input)).toEqual([
    {
      experiment: "trial",
      source: "manual",
      chat: expect.objectContaining({ chatId: alternate.chatId }),
    },
  ])
  await api.changeExperimentChat({
    chatId: alternate.chatId,
    experiment: "trial",
    replacement: null,
  })
  expect(await api.experimentChats(input)).toEqual([])
})

test("an experiment guess becomes ambiguous when another group adds the same run name", async () => {
  const { chatId, origin } = example("codex")
  saveEvents(db, origin, [
    {
      type: "tool-call",
      id: "run",
      name: "exec_command",
      input: { cmd: "python3 train.py --experiment same" },
      at: 7,
    },
    { type: "tool-result", id: "run", text: "ok", failed: false, at: 8 },
  ])
  const api = h.caller.chat
  const input = { projectId, relPath: "EXPERIMENTS.md", experiments: ["earlier/same"] }
  const chat = expect.objectContaining({ chatId })
  expect(await api.experimentChats(input)).toEqual([
    { experiment: "earlier/same", source: "found", chat },
  ])
  const both = { ...input, experiments: ["earlier/same", "later/same"] }
  writeFileSync(
    join(h.repoDir, input.relPath),
    `| id | PI Lab session |\n|---|---|\n| later/same | codex:${origin.conversationId} |\n`,
  )
  expect(await api.experimentChats(both)).toEqual([
    { experiment: "later/same", source: "recorded", chat },
  ])
})

test("a declined Codex command cannot link its chat to an experiment", async () => {
  const { origin } = example("codex")
  const parser = createCodexTranscriptParser()
  const item = {
    type: "CommandExecution",
    id: "skip",
    status: "declined",
    exit_code: null,
    command: ["/bin/zsh", "-lc", "python train.py --experiment controls"],
    aggregated_output: "",
  }
  saveEvents(
    db,
    origin,
    parser.parseLine(
      JSON.stringify({ type: "event_msg", payload: { type: "item_completed", item } }),
    ),
  )
  expect(
    await h.caller.chat.experimentChats({
      projectId,
      relPath: "EXPERIMENTS.md",
      experiments: ["controls"],
    }),
  ).toEqual([])
})

test("clean up uses calendar months, rejects a stale period and leaves deletion markers", async () => {
  const { chatId, origin } = example("codex")
  const api = h.caller.chat
  const now = new Date(2028, 2, 31, 14, 45).getTime()
  vi.spyOn(Date, "now").mockReturnValue(now)
  const activity = db.prepare("UPDATE chats SET last_activity=? WHERE id=?")
  const boundary = new Date(2028, 1, 29, 14, 45).getTime()
  activity.run(boundary, chatId)
  expect(await api.storage()).toMatchObject({ eligibleCount: 0, period: "month" })
  activity.run(boundary - 1, chatId)
  expect(await api.storage()).toMatchObject({ eligibleCount: 1 })
  await h.caller.settings.updateEditor({ chatCleanupPeriod: "quarter" })
  await expect(api.cleanUp({ period: "month" })).rejects.toMatchObject({
    code: "PRECONDITION_FAILED",
  })
  expect(await api.cleanUp({ period: "quarter" })).toMatchObject({ deleted: 0 })
  await h.caller.settings.updateEditor({ chatCleanupPeriod: "week" })
  expect(await api.cleanUp({ period: "week" })).toMatchObject({ deleted: 1, skipped: 0 })
  saveEvents(db, origin, [{ type: "user", id: "one", at: 1, text: "old" }])
  expect(await api.pastSessions({ projectId })).toEqual([])
  expect(await api.search({ query: "answer" })).toEqual([])
  expect(existsSync(origin.transcriptPath)).toBe(true)
})

test("clean up rechecks both daemon ownership and activity before removing a chat", async () => {
  const { chatId, origin } = example("claude-code")
  const api = h.caller.chat
  const input = { period: "month" as const }
  for (const state of ["unknown", "alive"] as const) {
    h.context.sessionState = async () => state
    expect(await api.cleanUp(input)).toMatchObject({ deleted: 0, skipped: 1 })
    expect((await api.saved({ chatId })).items).toHaveLength(3)
  }
  h.context.sessionState = async () => {
    saveEvents(db, origin, [{ type: "user", id: "latest", text: "new today", at: Date.now() }])
    return "gone"
  }
  expect(await api.cleanUp(input)).toMatchObject({ deleted: 0 })
  expect((await api.saved({ chatId })).items.at(-1)).toMatchObject({ text: "new today" })
})

test("removed chats are accessible from Settings only until the project returns, including during deletion", async () => {
  const { chatId } = example("codex")
  const api = h.caller.chat
  expect(await api.removedChats()).toEqual([])
  await expect(api.removedChat({ chatId })).rejects.toMatchObject({ code: "NOT_FOUND" })
  h.db.delete(projects).where(eq(projects.id, projectId)).run()
  expect(await api.storage()).toMatchObject({ removedCount: 1 })
  expect(await api.removedChats()).toMatchObject([
    { chatId, title: "first message", agentLabel: "Codex" },
  ])
  expect(await api.removedChat({ chatId })).toHaveLength(3)
  h.context.sessionState = async () => "alive"
  await expect(api.deleteRemoved({ chatId })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
  h.context.sessionState = async () => {
    h.db.insert(projects).values({ name: "Back", repoPath: h.repoDir }).run()
    return "gone"
  }
  await expect(api.deleteRemoved({ chatId })).rejects.toMatchObject({ code: "NOT_FOUND" })
  expect(await api.removedChats()).toEqual([])
  expect((await api.saved({ chatId })).items).toHaveLength(3)
})

test("clean up offers count only eligible data, once per machine across concurrent clients", async () => {
  const { chatId } = example("claude-code")
  const api = h.caller.chat
  const when = new Date(2028, 0, 31, 12).getTime()
  const time = vi.spyOn(Date, "now").mockReturnValue(when)
  db.prepare("UPDATE chats SET saved_size=500000000 WHERE id=?").run(chatId)
  h.context.sessionState = async () => "unknown"
  expect(await api.cleanupOffer()).toBeNull()
  h.context.sessionState = async () => "gone"
  const offers = await Promise.all([api.cleanupOffer(), api.cleanupOffer()])
  expect(offers.filter(Boolean)).toHaveLength(1)
  time.mockReturnValue(new Date(2028, 1, 29, 11, 59).getTime())
  expect(await api.cleanupOffer()).toBeNull()
  time.mockReturnValue(new Date(2028, 1, 29, 12).getTime())
  expect(await api.cleanupOffer()).toMatchObject({ eligibleBytes: 500_000_000 })
  await api.dismissCleanup()
  time.mockReturnValue(new Date(2030, 0, 1).getTime())
  expect(await api.cleanupOffer()).toBeNull()
  expect((await api.saved({ chatId })).items).toHaveLength(3)
})

test("the tool output limit belongs to a chat, survives replay and keeps Unicode and full inputs", () => {
  const { origin } = example("codex")
  const long = "🫐".repeat(24_000)
  const full = { ...origin, limitToolOutput: true }
  const limited = { ...full, conversationId: "limited" }
  const call = {
    type: "tool-call" as const,
    id: "attachment",
    at: 1,
    name: "Read",
    input: { path: long },
  }
  const result = {
    type: "tool-result" as const,
    id: "attachment",
    at: 2,
    text: long,
    failed: false,
  }
  saveEvents(db, full, [call, result])
  saveEvents(db, limited, [call])
  saveEvents(db, { ...limited, limitToolOutput: false }, [call, result])
  const bodies = db
    .prepare<[], { input: Buffer; result: Buffer }>(
      "SELECT tool_input AS input,tool_result AS result FROM chat_items WHERE id='tool-call:attachment' ORDER BY rowid",
    )
    .all()
  const [oldChat, newChat] = bodies
  if (!oldChat || !newChat) throw Error("Expected both tool results")
  expect(gunzipSync(oldChat.result).toString()).toBe(long)
  expect(JSON.parse(gunzipSync(newChat.input).toString())).toEqual(call.input)
  const data = gunzipSync(newChat.result)
  expect(data.length).toBeLessThanOrEqual(65_536)
  expect(data.toString()).toContain("64 KiB")
  expect(data.toString()).not.toContain("\uFFFD")
})

test("a reminder rechecks the first chat when activity changes during the last daemon lookup", async () => {
  const first = example("codex")
  const other = example("claude-code")
  db.prepare("UPDATE chats SET last_activity=1,saved_size=300000000 WHERE id=?").run(first.chatId)
  db.prepare("UPDATE chats SET last_activity=2,saved_size=200000000 WHERE id=?").run(other.chatId)
  let checks = 0
  h.context.sessionState = async () => {
    if (++checks === 2)
      saveEvents(db, first.origin, [
        { type: "user", id: "again", text: "active today", at: Date.now() },
      ])
    return "gone"
  }
  expect(await h.caller.chat.cleanupOffer()).toBeNull()
  expect((await h.caller.chat.storage()).eligibleBytes).toBe(200_000_000)
  db.prepare("UPDATE chats SET last_activity=1").run()
  expect(await h.caller.chat.cleanupOffer()).toMatchObject({ eligibleCount: 2 })
})

test.each([
  [false, 1511, 1511],
  [true, 1511, 1511],
  [false, 5600, 5600],
  [false, 1511, 1049088],
] as const)("clean up packs mixed pages and keeps results and search, retry %s with %i deleted and %i retained bytes", async (retry, size, keptSize) => {
  const stale = example("codex")
  const current = example("claude-code")
  const length = keptSize > 1_000_000 ? 128 : 2048
  const output = Buffer.alloc(size)
  const retained = Buffer.alloc(keptSize)
  gzipSync("retained tool output").copy(retained)
  gzipSync("inactive tool output").copy(output)
  const add = db.prepare(
    "INSERT INTO chat_items(chat_id,id,position,kind,at,tool_name,tool_result,size) VALUES(?,?,?,'tool-call',?,'Read',?,?)",
  )
  db.transaction(() => {
    for (let i = 0; i < length; i++) {
      add.run(stale.chatId, `tool:${i}`, i + 4, 10, output, output.length)
      add.run(current.chatId, `tool:${i}`, i + 4, 10, retained, retained.length)
    }
  })()
  const update = db.prepare("UPDATE chats SET saved_size=saved_size+? WHERE id=?")
  update.run(output.length * length, stale.chatId)
  update.run(retained.length * length, current.chatId)
  db.prepare("UPDATE chats SET last_activity=? WHERE id=?").run(Date.now(), current.chatId)
  db.pragma("wal_checkpoint(TRUNCATE)")
  const before = await h.caller.chat.storage()
  if (retry) {
    const reader = new Database(db.name, { readonly: true })
    try {
      reader.exec("BEGIN; SELECT * FROM chats")
      await expect(h.caller.chat.cleanUp({ period: "month" })).rejects.toThrow(/busy/)
    } finally {
      reader.close()
    }
    service.dispose()
    startRecording()
    expect(await h.caller.chat.storage()).toMatchObject({ eligibleCount: 0, reclaimPending: true })
  }
  const result = await h.caller.chat.cleanUp({ period: "month" })
  expect(result.deleted).toBe(retry ? 0 : 1)
  const after = await h.caller.chat.storage()
  expect(before.bytes - after.bytes).toBeGreaterThanOrEqual(output.length * length)
  expect(after.reclaimPending).toBe(false)
  expect((await h.caller.chat.search({ query: "answer" })).map((row) => row.chatId)).toEqual([
    current.chatId,
  ])
  expect(
    db
      .prepare("SELECT count(*) FROM chat_items WHERE chat_id=? AND position>=4 AND tool_result=?")
      .pluck()
      .get(current.chatId, retained),
  ).toBe(length)
  db.prepare("INSERT INTO chat_search(chat_search,rank) VALUES('integrity-check',1)").run()
})

test("No project imports appear in All projects and require a destination for Continue", async () => {
  const { chatId } = example("codex")
  db.prepare("DELETE FROM chat_sessions").run()
  db.prepare(
    "UPDATE chats SET project_id=NULL,project_path='',source='import',source_app=?,working_dir=?",
  ).run("Codex in the ChatGPT app", join(h.dataDir, "scratch"))
  const api = h.caller.chat
  expect(await api.search({ query: "first" })).toMatchObject([
    { chatId, projectId: "", projectName: "No project", sourceApp: "Codex in the ChatGPT app" },
  ])
  expect(await api.search({ query: "first", projectId })).toEqual([])
  expect(await api.removedChats()).toEqual([])
  expect(await api.unassigned()).toMatchObject([{ chatId }])
  expect(await api.saved({ chatId })).toMatchObject({ projectId: "", title: "first message" })
  await expect(api.continueSaved({ chatId })).rejects.toThrow(/project/i)
  await expect(api.continueSaved({ chatId, destinationProjectId: "unknown" })).rejects.toThrow(
    /project/i,
  )
  expect(live.size).toBe(0)
  const request = { chatId, destinationProjectId: projectId }
  expect(await api.continueSaved(request)).toMatchObject({ status: "confirm", mode: "resume" })
  expect(await api.unassigned()).toHaveLength(1)
  const result = await api.continueSaved({
    ...request,
    confirm: true,
    confirmedMode: "resume",
    launchId: randomUUID(),
  })
  if (result.status !== "started") throw Error("Session did not start")
  expect(live.get(result.sessionId)?.cwd).toBe(h.repoDir)
  expect(await api.unassigned()).toHaveLength(0)
  expect(await api.saved({ chatId })).toMatchObject({
    projectId,
    sourceApp: "Codex in the ChatGPT app",
  })
})

test("A cross-agent handoff of No project history starts only in the project the user chose", async () => {
  const { chatId } = example("codex")
  db.prepare(
    "UPDATE chats SET project_id=NULL,project_path='',source='import',source_app='Codex'",
  ).run()
  const input = {
    chatId,
    agentId: "claude-code",
    workspaceMode: "main" as const,
    text: "Check this",
  }
  await expect(h.caller.chat.continueWith({ ...input, launchId: randomUUID() })).rejects.toThrow(
    /project/i,
  )
  expect(live.size).toBe(0)
  const result = await h.caller.chat.continueWith({
    ...input,
    destinationProjectId: projectId,
    launchId: randomUUID(),
  })
  expect(live.get(result.sessionId)?.cwd).toBe(h.repoDir)
  expect(await h.caller.chat.unassigned()).toMatchObject([{ chatId }])
})

test("Resuming a saved chat cannot redirect a project launch or follow a working folder outside it", async () => {
  const { chatId } = example("codex")
  db.prepare("UPDATE chats SET working_dir=?").run(h.dataDir)
  const request = { chatId, confirm: true, confirmedMode: "resume" as const }
  await expect(
    h.caller.chat.continueSaved({
      ...request,
      destinationProjectId: "other",
      launchId: randomUUID(),
    }),
  ).rejects.toThrow(/project/i)
  expect(live.size).toBe(0)
  const result = await h.caller.chat.continueSaved({ ...request, launchId: randomUUID() })
  if (result.status !== "started") throw Error("Missing launch")
  expect(live.get(result.sessionId)?.cwd).toBe(h.repoDir)
})

test("Replaying a shortened Codex import keeps the complete input and output after an Extension status", async () => {
  const { chatId, origin } = example("codex")
  const rows = [
    {
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: { type: "Extension", id: "choice", kind: "prompt" },
      },
    },
    {
      type: "response_item",
      payload: {
        type: "function_call",
        call_id: "choice",
        name: "request_user_input_async",
        arguments: '{"option":"yes"}',
      },
    },
    {
      type: "response_item",
      payload: { type: "function_call_output", call_id: "choice", output: "confirmed" },
    },
  ]
  for (const lines of [rows, rows.slice(0, 1)]) {
    const parser = createCodexTranscriptParser()
    saveEvents(
      db,
      { ...origin, source: "import" },
      lines.flatMap((row) => parser.parseLine(JSON.stringify(row))),
    )
    const step = db
      .prepare(
        "SELECT tool_name,tool_input,tool_result FROM chat_items WHERE chat_id=? AND id='tool-call:choice'",
      )
      .get(chatId) as { tool_name: string; tool_input: Buffer; tool_result: Buffer }
    expect([
      step.tool_name,
      gunzipSync(step.tool_input).toString(),
      gunzipSync(step.tool_result).toString(),
    ]).toEqual(["request_user_input_async", '{"option":"yes"}', "confirmed"])
  }
})

test("A No project continuation can open both chats only while its new project is present", async () => {
  const source = example("codex")
  db.prepare("UPDATE chats SET project_id=NULL,project_path='',source='import'").run()
  const target = example("claude-code")
  db.prepare("UPDATE chats SET continued_from=? WHERE id=?").run(source.chatId, target.chatId)
  const saved = (chatId: string) => h.caller.chat.saved({ chatId })
  expect((await saved(source.chatId)).continuedTo).toMatchObject([
    { chatId: target.chatId, projectId },
  ])
  expect((await saved(target.chatId)).continuedFrom).toMatchObject({
    chatId: source.chatId,
    projectId: "",
  })
  h.db.delete(projects).where(eq(projects.id, projectId)).run()
  expect((await saved(source.chatId)).continuedTo).toEqual([])
  await expect(saved(target.chatId)).rejects.toMatchObject({ code: "NOT_FOUND" })
})

test("agy and OpenCode show only files written by the selected child or root", async () => {
  for (const agentId of ["gemini", "opencode"]) {
    h.db
      .insert(agentSessions)
      .values({ projectId, sessionId: agentId, agentId, conversationId: "root" })
      .run()
  }
  const db = new Database(join(h.dataDir, "opencode.db"))
  db.exec(`CREATE TABLE session_v2(id TEXT PRIMARY KEY,parent_id TEXT,title TEXT);
    CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INT,time_created INT,data TEXT);
    CREATE TABLE session_part(message_id TEXT,ordinal INT,type TEXT,time_created INT,data TEXT);
    INSERT INTO session_v2 VALUES('root',NULL,'Parent'),('blue','root','Blue'),('red','other','Red')`)
  for (const id of ["root", "blue"]) {
    writeFileSync(join(h.repoDir, `${id}.md`), id)
    db.prepare("INSERT INTO session_message VALUES(?,?,'assistant',1,1,?)").run(
      id,
      id,
      JSON.stringify({ time: { completed: 2 } }),
    )
    const part = db.prepare("INSERT INTO session_part VALUES(?,?,?,1,?)")
    part.run(
      id,
      0,
      "tool",
      JSON.stringify({
        name: "write",
        state: { input: { filePath: `${id}.md` }, status: "completed" },
      }),
    )
    part.run(
      id,
      1,
      "tool",
      JSON.stringify({
        name: "write",
        state: { input: { filePath: "failed.md" }, status: "failed" },
      }),
    )
    part.run(id, 2, "text", JSON.stringify({ text: id }))
    const path = agyTranscriptPath(h.dataDir, id)
    mkdirSync(dirname(path), { recursive: true })
    const rows = [
      { type: "PLANNER_RESPONSE", tool_calls: [{ name: "swarm" }] },
      {
        type: "GENERIC",
        status: "DONE",
        content: JSON.stringify({ status: "added", name: "Blue", conversation_id: "blue" }),
      },
      {
        type: "PLANNER_RESPONSE",
        source: "MODEL",
        step_index: 2,
        content: id,
        tool_calls: [
          { name: "write_file", args: { Path: JSON.stringify(join(h.repoDir, `${id}.md`)) } },
          { name: "write_to_file", args: { TargetFile: "failed.md" } },
          { name: "write_to_file", args: { TargetFile: "pending.md" } },
        ],
      },
      { type: "GENERIC", status: "DONE", content: "Saved", created_at: 2 },
      { type: "GENERIC", status: "ERROR", content: "Failed" },
    ]
    writeFileSync(path, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`)
  }
  db.close()
  for (const name of ["failed.md", "pending.md"]) writeFileSync(join(h.repoDir, name), "")
  const children = await h.caller.sessions.subagents({ projectId })
  expect(children).toHaveLength(2)
  for (const sessionId of ["gemini", "opencode"]) {
    const scope = { projectId, sessionId, childId: `${sessionId}:blue` }
    expect(children.find((c) => c.id === scope.childId)).toMatchObject({
      name: "Blue",
      savedHistory: true,
    })
    expect(await h.caller.sessions.threadTranscript(scope)).toMatchObject([
      { type: "assistant", text: "blue" },
    ])
    expect(await h.caller.sessions.threadArtifacts(scope)).toMatchObject([{ relPath: "blue.md" }])
    expect(await h.caller.sessions.threadArtifacts({ ...scope, childId: null })).toMatchObject([
      { relPath: "root.md" },
    ])
    expect(
      await h.caller.sessions.threadArtifacts({ ...scope, childId: `${sessionId}:red` }),
    ).toEqual([])
    await expect(
      h.caller.sessions.threadArtifactPreview({
        ...scope,
        relPath: "root.md",
        dataset: null,
        load: false,
      }),
    ).rejects.toThrow("Thread artifact no longer available")
  }
})

test.each([
  "pi",
  "omp",
] as const)("%s shows successful writes in terminal and structured chat", async (agentId) => {
  const { origin } = example(agentId)
  const sessionId = agentId
  const { conversationId, transcriptPath } = origin
  h.db.insert(agentSessions).values({ projectId, sessionId, agentId, conversationId }).run()
  const read = () => h.caller.sessions.threadArtifacts({ projectId, sessionId, childId: null })
  for (const name of ["terminal.md", "chat.md", "denied.md"])
    writeFileSync(join(h.repoDir, name), "")
  const rows = ["terminal.md", "denied.md"].flatMap((path) => [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: path, name: "write", arguments: { path } }],
    },
    { role: "toolResult", toolCallId: path, isError: path === "denied.md", content: [] },
  ])
  writeFileSync(
    transcriptPath,
    rows.map((message) => `${JSON.stringify({ type: "message", message })}\n`).join(""),
  )
  expect(await read()).toMatchObject([{ relPath: "terminal.md" }])

  // Stand in for a running structured agent. Its completed call is in the journal only.
  const journal = new Journal(db, origin)
  journal.record({
    type: "tool-call",
    id: "write",
    name: "write",
    input: { path: "chat.md" },
    at: 10,
  })
  journal.record({ type: "tool-result", id: "write", failed: false, text: "Saved", at: 11 })
  h.context.structured = new StructuredChats(db, () => {})
  vi.spyOn(h.context.structured, "has").mockReturnValue(true)
  vi.spyOn(h.context.structured, "read")
  vi.mocked(h.context.structured.read, { partial: true }).mockReturnValue({
    page: journal.read(null),
  })
  expect(await read()).toMatchObject([{ relPath: "chat.md" }])
})

test("Codex started by OpenCode does not report into the OpenCode tab", () => {
  const launch = service.prepareLaunch("opencode")
  const hook = hookGroups("codex").SessionStart?.[0]?.hooks[0]?.command
  if (!launch || !hook) throw Error("Missing launch or hook")
  const output = execFileSync("/bin/sh", ["-c", hook], {
    input: "{}",
    env: { ...launch.env, PI_LAB_SESSION_START: "private" },
    encoding: "utf8",
  })
  expect(output).toBe("")
})
