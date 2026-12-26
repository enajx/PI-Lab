import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agentSessions, projects, runMigrations } from "@pi-lab/local-db"
import { expect, onTestFinished, test } from "vitest"
import { ActivityRegistry, systemActivityClock, systemActivityScheduler } from "../activity"
import { ChatBuilder } from "./build"
import { ChatService, chatSupported, PARSERS } from "./chatService"

test.each([
  "pi",
  "omp",
])("%s terminal records the main turn and reopens its transcript", async (agentId) => {
  expect(chatSupported(agentId)).toBe(true)
  const root = mkdtempSync(join(tmpdir(), "pi-hooks-"))
  const local = runMigrations(join(root, "local.db"))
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
    piSessionsDir: async () => root,
    logger: console,
  })
  onTestFinished(() => {
    service.dispose()
    registry.dispose()
    local.sqlite.close()
    rmSync(root, { recursive: true, force: true })
  })
  local.db.insert(projects).values({ id: "project", repoPath: root, name: "Example" }).run()
  local.db
    .insert(agentSessions)
    .values({ id: "example", agentId, sessionId: "term", projectId: "project" })
    .run()
  registry.register({
    sessionId: "term",
    projectId: "project",
    workspaceId: "workspace",
    agentId,
    workflowRunId: null,
    origin: "project",
    turnArmed: false,
  })
  const states: string[] = []
  registry.subscribe(({ snapshot }) => {
    const session = snapshot.sessions[0]
    if (session) states.push(session.waitingReason ?? session.state)
  })
  const launch = service.prepareLaunch(agentId)
  if (!launch) throw Error("missing hooks")
  expect(launch.args[0]).toBe("--extension")
  const folder = join(root, "--project--")
  mkdirSync(folder)
  const transcript = join(folder, "2026-12-01T10-00-00-000Z_main.jsonl")
  writeFileSync(
    transcript,
    '{"type":"message","id":"reply","message":{"role":"assistant","content":[{"type":"text","text":"Ready"}],"stopReason":"stop"}}\n',
  )
  // Run the extension against a synthetic CLI event source.
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    const handlers = {}
    const extension = await import(process.argv[1])
    extension.default({on: (name, fn) => { handlers[name] = fn }})
    const ctx = {sessionManager:{ getSessionId: () => "main", getSessionFile: () => process.argv[2] }}
    handlers.session_start({reason:"startup"}, ctx)
    handlers.agent_start({}, ctx)
    handlers.tool_approval_requested({toolName:"bash"},ctx)
    handlers.tool_approval_resolved({},ctx)
    handlers.tool_call({toolName:"ask"},ctx)
    handlers.tool_result({},ctx)
    handlers.agent_end({messages:[{role:"assistant",content:[{type:"text",text:"Ready"}]}]},ctx)
    handlers.session_start({}, {agent:{kind:"sub"},sessionManager:{getSessionId:()=>"child",getSessionFile:()=>"child.jsonl"}})
  `,
      launch.args[1] ?? "",
      transcript,
    ],
    { env: launch.env },
  )
  service.launched(launch.key, "term", root)
  expect(states).toEqual([
    "working",
    "initial-prompt",
    "working",
    "permission",
    "working",
    "question",
    "working",
    "turn-complete",
  ])
  expect(service.currentConversation("term")).toBe("main")
  expect(await service.lastMessage("term")).toBe("Ready")
  expect(await service.locate("", agentId, "main")).toBe(transcript)
  expect(await service.locate("", agentId, "empty")).toBeNull()
  if (agentId === "omp") {
    writeFileSync(
      join(root, "hooks", launch.key, "approval.json"),
      JSON.stringify({
        hook_event_name: "PermissionRequest",
        session_id: "main",
        tool_name: "bash",
      }),
    )
    service.start(null)
    await expect(service.send("term", "A separate message", () => {})).rejects.toThrow(
      "terminal view",
    )
  }
})

test("Pi transcripts keep thinking, tool calls and results between messages", () => {
  const parse = PARSERS.pi?.()
  if (!parse) throw Error("missing Pi parser")
  const builder = new ChatBuilder()
  for (const [index, message] of [
    { role: "system", content: "private" },
    { role: "user", content: "Run it" },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Checking" },
        { type: "toolCall", id: "call", name: "bash", arguments: { command: "pwd" } },
      ],
      stopReason: "toolUse",
    },
    {
      role: "toolResult",
      toolCallId: "call",
      isError: false,
      content: [{ type: "text", text: "/project" }],
    },
    { role: "assistant", content: [{ type: "text", text: "Done" }], stopReason: "stop" },
  ].entries()) {
    builder.add(parse.parseLine(JSON.stringify({ type: "message", id: String(index), message })))
  }
  expect(builder.items([])).toMatchObject([
    { kind: "user", text: "Run it" },
    {
      kind: "work",
      steps: [
        { kind: "thinking", text: "Checking" },
        { kind: "tool", name: "bash", result: "/project", failed: false },
      ],
    },
    { kind: "assistant", text: "Done" },
  ])
})
