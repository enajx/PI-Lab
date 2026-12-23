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
