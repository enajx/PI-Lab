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
import { agyTranscriptPath } from "../../chat/agyHooks"
import { ChatRecorder } from "../../chat/chatRecorder"
import { ChatService } from "../../chat/chatService"
import { type ChatOrigin, saveEvents } from "../../chat/chatStore"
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
