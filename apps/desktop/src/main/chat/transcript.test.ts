import { readFileSync } from "node:fs"
import { describe, expect, test } from "vitest"
import { ChatBuilder, workedMs } from "./build"
import { createClaudeTranscriptParser } from "./claudeTranscript"
import { createCodexTranscriptParser } from "./codexTranscript"
import type { TranscriptParser } from "./events"

const T0 = Date.parse("2026-12-12T10:00:00.000Z")
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString()

function build(parser: TranscriptParser, records: unknown[]) {
  const builder = new ChatBuilder()
  for (const record of records) builder.add(parser.parseLine(JSON.stringify(record)))
  return builder
}

describe("Claude Code transcript", () => {
  const claude = (type: string, seconds: number, content: unknown, extra = {}) => ({
    type,
    uuid: `u-${seconds}`,
    timestamp: at(seconds),
    message: { role: type, content },
    ...extra,
  })

  test("typed messages and replies show; work between them is one item with its length", () => {
    const builder = build(createClaudeTranscriptParser(), [
      { type: "file-history-snapshot", snapshot: {} },
      claude("user", 0, "Plot the results"),
      claude("user", 0, "<command-name>/clear</command-name>"),
      claude("user", 0, "Caveat: injected", { isMeta: true }),
      claude("assistant", 2, [{ type: "thinking", thinking: "Read first." }]),
      claude("assistant", 3, [
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls -la" } },
      ]),
      claude("user", 134, [{ type: "tool_result", tool_use_id: "t1", content: "a.csv" }]),
      claude("assistant", 134, [{ type: "text", text: "Done: **one** file." }]),
      { type: "system", subtype: "turn_duration", timestamp: at(134) },
    ])
    expect(builder.items([])).toEqual([
      { kind: "user", id: "u-0", text: "Plot the results", at: T0 },
      {
        kind: "work",
        id: "work-1",
        startedAt: T0,
        endedAt: T0 + 134_000,
        workedMs: 134_000,
        steps: [
          { kind: "thinking", id: "u-2:0", text: "Read first." },
          {
            kind: "tool",
            id: "t1",
            name: "Bash",
            summary: "Bash: ls -la",
            result: "a.csv",
            failed: false,
          },
        ],
      },
      { kind: "assistant", id: "u-134:0", text: "Done: **one** file.", at: T0 + 134_000 },
    ])
    expect(builder.pendingTool()).toBeNull()
  })

  test("a tool call without its result is what a prompt is about", () => {
    const builder = build(createClaudeTranscriptParser(), [
      claude("assistant", 1, [
        { type: "tool_use", id: "p", name: "ExitPlanMode", input: { plan: "1. Read" } },
      ]),
    ])
    expect(builder.pendingTool()).toMatchObject({
      name: "ExitPlanMode",
      input: { plan: "1. Read" },
    })
  })

  test("feedback typed at a permission or plan menu shows as the user's message", () => {
    // Shaped like Claude Code 2.1.332: a rejected tool use that carries the user's words.
    const said =
      "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\nName the file hello.txt instead"
    const builder = build(createClaudeTranscriptParser(), [
      claude("assistant", 1, [
        { type: "tool_use", id: "p", name: "ExitPlanMode", input: { plan: "1. Write hi.txt" } },
      ]),
      claude(
        "user",
        5,
        [{ type: "tool_result", tool_use_id: "p", content: said, is_error: true }],
        {
          toolDenialKind: "user-rejected",
          userFeedback: "Name the file hello.txt instead",
        },
      ),
      // Older Claude Code: only the tool result text holds the words.
      claude("user", 9, [{ type: "tool_result", tool_use_id: "q", content: said, is_error: true }]),
    ])
    const users = builder.items([]).filter((item) => item.kind === "user")
    expect(users.map((item) => item.kind === "user" && item.text)).toEqual([
      "Name the file hello.txt instead",
      "Name the file hello.txt instead",
    ])
  })

  test("a bad line is skipped", () => {
    expect(createClaudeTranscriptParser().parseLine("{not json")).toEqual([])
  })
})

describe("Codex rollout", () => {
  const line = (seconds: number, type: string, payload: unknown) => ({
    timestamp: at(seconds),
    type,
    payload,
  })

  test("texts from event messages, work from response items", () => {
    const builder = build(createCodexTranscriptParser(), [
      line(0, "session_meta", { id: "s", cwd: "/x" }),
      line(0, "response_item", {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "<environment_context>…" }],
      }),
      line(0, "event_msg", { type: "user_message", message: "Run the tests" }),
      line(5, "response_item", {
        type: "function_call",
        name: "shell",
        arguments: JSON.stringify({ command: ["bash", "-lc", "pytest -q"] }),
        call_id: "c1",
      }),
      line(65, "response_item", {
        type: "function_call_output",
        call_id: "c1",
        output: JSON.stringify({ output: "3 passed", metadata: { exit_code: 0 } }),
      }),
      line(66, "event_msg", { type: "agent_message", message: "All 3 tests pass." }),
      line(66, "event_msg", { type: "task_complete" }),
    ])
    const items = builder.items([])
    expect(items.map((item) => item.kind)).toEqual(["user", "work", "assistant"])
    expect(items[1]).toMatchObject({
      startedAt: T0,
      endedAt: T0 + 65_000,
      steps: [{ summary: "shell: pytest -q", result: "3 passed" }],
    })
    expect(items[2]).toMatchObject({ text: "All 3 tests pass." })
  })
})

describe("work length", () => {
  test("time spent waiting for the user's answer is not work", () => {
    // A 1 s command that waited 103 s for its permission answer.
    const waits = [{ start: T0 + 1_000, end: T0 + 104_000 }]
    expect(workedMs(T0, T0 + 105_000, waits)).toBe(2_000)
  })

  test("waits outside the stretch, or still open, count only their overlap", () => {
    expect(workedMs(T0, T0 + 10_000, [{ start: T0 - 5_000, end: T0 + 2_000 }])).toBe(8_000)
    expect(workedMs(T0, T0 + 10_000, [{ start: T0 + 6_000, end: null }])).toBe(6_000)
    expect(workedMs(T0, T0 + 10_000, [])).toBe(10_000)
  })
})

describe("Codex 0.177 rollout (item_completed events)", () => {
  // Lines from a real Codex 0.177.3 session (folder renamed).
  const lines = readFileSync(
    new URL("./__fixtures__/codex-rollout-0.177.jsonl", import.meta.url),
    "utf8",
  )
    .split("\n")
    .filter((line) => line.length > 0)

  test("messages, replies, and the command with its result; no code-mode call text", () => {
    const parser = createCodexTranscriptParser()
    const builder = new ChatBuilder()
    for (const line of lines) builder.add(parser.parseLine(line))
    const items = builder.items([])
    expect(
      items.map((item) => (item.kind === "work" ? "work" : `${item.kind}: ${item.text}`)),
    ).toEqual([
      "user: Reply with just the word hello",
      "assistant: hello",
      "user: Create a file named note.txt containing hi",
      "assistant: I’ll create `note.txt` in the workspace and verify its contents.",
      "work",
      "assistant: Created `note.txt` containing `hi`.",
    ])
    const work = items[4]
    if (work?.kind !== "work") throw new Error("no work item")
    expect(work.steps).toHaveLength(1)
    expect(work.steps[0]).toMatchObject({
      kind: "tool",
      summary: "shell: printf '%s' hi > note.txt && od -An -tx1 note.txt",
      failed: false,
    })
    expect(work.steps[0]?.kind === "tool" && work.steps[0].result?.trim()).toBe("68  69")
  })
})

describe("saving transcript events", () => {
  test("Claude records without ids get distinct, repeatable ids", () => {
    const parse = () => {
      const parser = createClaudeTranscriptParser()
      const line = JSON.stringify({ type: "user", timestamp: at(0), message: { content: "Again" } })
      return [parser.parseLine(line), parser.parseLine(line)]
    }
    const events = parse()
    expect(events[0]).not.toEqual(events[1])
    expect(parse()).toEqual(events)
  })

  test("Codex keeps main chat steps, long results and plain calls once, without images or child chats", () => {
    const parser = createCodexTranscriptParser()
    const completed = (item: unknown) => ({
      type: "event_msg",
      payload: { type: "item_completed", item },
    })
    const response = (payload: unknown) => ({ type: "response_item", payload })
    const long = "z".repeat(65537)
    const events = [
      completed({ type: "Reasoning", id: "r", summary_text: ["Read first."] }),
      completed({
        type: "McpToolCall",
        id: "m",
        server: "db",
        tool: "query",
        arguments: { q: "select" },
        result: {
          content: [
            { type: "text", text: long },
            { type: "image", data: "image bytes" },
          ],
          isError: true,
        },
      }),
      completed({ type: "ImageView", id: "i", path: "plot.png" }),
      completed({ type: "Extension", id: "e", kind: "inspect" }),
      completed({
        type: "CollabAgentToolCall",
        id: "c",
        tool: "wait_agent",
        agents_states: { a: { message: "child text" } },
      }),
      completed({ type: "SubAgentActivity", id: "s", kind: "start", message: "child text" }),
      response({
        type: "function_call",
        call_id: "q",
        name: "request_user_input_async",
        arguments: '{"prompt":"Ready?"}',
      }),
      response({
        type: "function_call_output",
        call_id: "q",
        output: [
          { type: "input_text", text: long },
          { type: "input_image", image_url: "image bytes" },
        ],
      }),
      response({
        type: "function_call",
        call_id: "a",
        name: "send_message",
        arguments: '{"message":"Hi"}',
      }),
      completed({ type: "SubAgentActivity", id: "a", kind: "send" }),
      response({ type: "function_call_output", call_id: "a", output: "ok" }),
      response({
        type: "function_call",
        call_id: "f",
        name: "exec_command",
        arguments: '{"cmd":"ls"}',
      }),
      completed({
        type: "CommandExecution",
        id: "x",
        command: ["ls"],
        cwd: "/tmp",
        aggregated_output: "notes",
        exit_code: 1,
      }),
      response({ type: "function_call_output", call_id: "f", output: "notes" }),
    ].flatMap((line) => parser.parseLine(JSON.stringify(line)))
    expect(events[0]).toMatchObject({ type: "thinking", text: "Read first." })
    expect(events.filter((e) => e.type === "tool-call")).toMatchObject([
      { id: "m", name: "query", input: { q: "select" } },
      { id: "i", input: { path: "plot.png" } },
      { id: "e", name: "inspect" },
      { id: "c", name: "wait_agent" },
      { id: "s", name: "SubAgentActivity" },
      { id: "q", name: "request_user_input_async", input: { prompt: "Ready?" } },
      { id: "a", name: "send_message" },
      { id: "x", name: "shell", input: { command: ["ls"], cwd: "/tmp" } },
    ])
    expect(events.filter((e) => e.type === "tool-result")).toMatchObject([
      { id: "m", text: long, failed: true },
      { id: "i" },
      { id: "e" },
      { id: "c" },
      { id: "s" },
      { id: "q", text: long },
      { id: "a", text: "ok" },
      { id: "x", text: "notes", failed: true },
    ])
    expect(JSON.stringify(events)).not.toMatch(/image bytes|child text/)
  })
})

test("Codex preserves JSON results and structured MCP replies", () => {
  const parser = createCodexTranscriptParser()
  const output = '{"output":"part","more":"rest"}'
  const events = [
    {
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          id: "m",
          type: "McpToolCall",
          tool: "get",
          result: { structuredContent: { ok: true } },
        },
      },
    },
    {
      type: "response_item",
      payload: { type: "function_call", name: "lookup", call_id: "a", arguments: "{}" },
    },
    { type: "response_item", payload: { type: "function_call_output", call_id: "a", output } },
  ].flatMap((line) => parser.parseLine(JSON.stringify(line)))
  expect(events.filter((e) => e.type === "tool-result")).toMatchObject([
    { id: "m", text: '{"ok":true}' },
    { id: "a", text: output },
  ])
})

describe("replaying shortened transcripts", () => {
  for (const format of ["Claude", "Codex"]) {
    test(`${format} keeps old lines and distinct repeats when the beginning changes`, () => {
      const saved = new Map<string, string>()
      const replay = (messages: string[]) => {
        const parser =
          format === "Claude" ? createClaudeTranscriptParser() : createCodexTranscriptParser()
        for (const message of messages) {
          const line =
            format === "Claude"
              ? { type: "user", message: { content: message } }
              : { type: "event_msg", payload: { type: "user_message", message } }
          for (const event of parser.parseLine(JSON.stringify(line))) {
            if (event.type === "user") saved.set(event.id, event.text)
          }
        }
      }
      replay(["old", "repeat", "repeat", "last"])
      replay(["repeat", "repeat", "last"])
      replay(["last", "new"])
      replay(["last", "new"])
      expect([...saved.values()]).toEqual(["old", "repeat", "repeat", "last", "new"])
    })
  }
})

test("Codex emits one step for each call regardless of which form arrives first", () => {
  const completed = (item: unknown) => ({
    type: "event_msg",
    payload: { type: "item_completed", item },
  })
  const call = (call_id: string, name: string) => ({
    type: "response_item",
    payload: { type: "function_call", call_id, name, arguments: '{"cmd":"ls"}' },
  })
  const result = (call_id: string) => ({
    type: "response_item",
    payload: { type: "function_call_output", call_id, output: "ok" },
  })
  const parser = createCodexTranscriptParser()
  const events = [
    call("a", "exec_command"),
    completed({ type: "CommandExecution", id: "a", command: ["ls"], aggregated_output: "ok" }),
    completed({
      type: "McpToolCall",
      id: "b",
      tool: "get",
      result: { content: [{ type: "text", text: "ok" }] },
    }),
    call("b", "get"),
    result("b"),
    completed({ type: "CommandExecution", id: "c", command: ["ls"], aggregated_output: "ok" }),
    call("c", "exec_command"),
    result("c"),
  ].flatMap((line) => parser.parseLine(JSON.stringify(line)))
  expect(events.filter((event) => event.type === "tool-call").map((event) => event.id)).toEqual([
    "a",
    "b",
    "c",
  ])
  expect(events.filter((event) => event.type === "tool-result")).toMatchObject([
    { id: "a", text: "ok" },
    { id: "b", text: "ok" },
    { id: "c", text: "ok" },
  ])
})

test("Codex keeps a plain command without a completed step and its failure status", () => {
  const parser = createCodexTranscriptParser()
  const events = [
    {
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: { type: "UserMessage", id: "u", content: [{ text: "run" }] },
      },
    },
    {
      type: "response_item",
      payload: {
        type: "function_call",
        call_id: "cmd",
        name: "exec_command",
        arguments: '{"cmd":"false"}',
      },
    },
    {
      type: "response_item",
      payload: {
        type: "function_call_output",
        call_id: "cmd",
        output: JSON.stringify({ output: "error", metadata: { exit_code: 1 } }),
      },
    },
  ].flatMap((line) => parser.parseLine(JSON.stringify(line)))
  expect(events.slice(1)).toMatchObject([
    { type: "tool-call", id: "cmd", input: { cmd: "false" } },
    { type: "tool-result", id: "cmd", text: "error", failed: true },
  ])
})

test("Codex fills a status-only Extension with the later function input and result once", () => {
  const parser = createCodexTranscriptParser()
  const builder = new ChatBuilder()
  for (const line of [
    {
      type: "event_msg",
      payload: { type: "item_completed", item: { type: "Extension", kind: "inspect", id: "tool" } },
    },
    {
      type: "response_item",
      payload: {
        type: "function_call",
        call_id: "tool",
        name: "inspect",
        arguments: '{"path":"notes.md"}',
      },
    },
    {
      type: "response_item",
      payload: { type: "function_call_output", call_id: "tool", output: "contents" },
    },
  ])
    builder.add(parser.parseLine(JSON.stringify(line)))
  expect(builder.items([])).toMatchObject([
    { kind: "work", steps: [{ summary: "inspect: notes.md", result: "contents" }] },
  ])
})

test("Codex records a wrapped shell command once and keeps interrupted commands", () => {
  const parser = createCodexTranscriptParser()
  const call = (call_id: string) => ({
    type: "response_item",
    payload: { type: "function_call", call_id, name: "exec_command", arguments: '{"cmd":"ls"}' },
  })
  const events = [
    {
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: { type: "UserMessage", id: "u", content: [{ text: "run" }] },
      },
    },
    call("first"),
    {
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "CommandExecution",
          id: "wrapped",
          command: ["/bin/zsh", "-lc", "ls"],
          aggregated_output: "file",
        },
      },
    },
    {
      type: "response_item",
      payload: { type: "function_call_output", call_id: "first", output: "file" },
    },
    call("other"),
    { type: "event_msg", payload: { type: "turn_aborted" } },
  ].flatMap((line) => parser.parseLine(JSON.stringify(line)))
  expect(events.filter((event) => event.type === "tool-call").map((event) => event.id)).toEqual([
    "wrapped",
    "other",
  ])
})

test("saved titles follow explicit agent renames, including after the last reply", () => {
  const claude = createClaudeTranscriptParser()
  claude.parseLine(JSON.stringify({ type: "ai-title", aiTitle: "Generated name" }))
  expect(claude.title).toBe("Generated name")
  claude.parseLine(JSON.stringify({ type: "custom-title", customTitle: "My name" }))
  claude.parseLine(JSON.stringify({ type: "ai-title", aiTitle: "Another guess" }))
  expect(claude.title).toBe("My name")
  const codex = createCodexTranscriptParser()
  codex.parseLine(JSON.stringify({ type: "session_meta", payload: { thread_name: "First name" } }))
  expect(codex.title).toBe("First name")
  codex.parseLine(
    JSON.stringify({
      type: "event_msg",
      payload: { type: "thread_name_updated", thread_name: "Second name" },
    }),
  )
  expect(codex.title).toBe("Second name")
})

test("Codex keeps a standalone custom call and its result but shows only the steps of a script running tools", () => {
  const parser = createCodexTranscriptParser()
  const completed = (item: unknown) => ({
    type: "event_msg",
    payload: { type: "item_completed", item },
  })
  const custom = (id: string, body: string) => ({
    type: "response_item",
    payload: { type: "custom_tool_call", name: "exec", input: body, call_id: id },
  })
  const result = (id: string, text: string) => ({
    type: "response_item",
    payload: {
      type: "custom_tool_call_output",
      call_id: id,
      output: [
        { type: "text", text },
        { type: "image", url: "image bytes" },
      ],
    },
  })
  const events = [
    completed({ type: "UserMessage", id: "question", content: [{ text: "How warm?" }] }),
    custom("a", "text(2+3)"),
    result("a", "5"),
    custom("b", "text(await tools.thermometer())"),
    completed({
      type: "McpToolCall",
      id: "real",
      tool: "thermometer",
      result: { content: [{ text: "10 C" }] },
    }),
    result("b", "10 C"),
    custom("c", "text(2+4)"),
    result("c", "6"),
  ].flatMap((row) => parser.parseLine(JSON.stringify(row)))
  expect(events.map((e) => (e.type === "turn-end" ? e.type : e.id))).toEqual([
    "question",
    "a",
    "a",
    "real",
    "real",
    "c",
    "c",
  ])
  expect(events[1]).toMatchObject({ type: "tool-call", name: "exec", input: "text(2+3)" })
  expect(events[2]).toMatchObject({ type: "tool-result", text: "5" })
  expect(JSON.stringify(events)).not.toContain("image bytes")
})

test("Claude tool references in desktop results retain the named tool and leave images out", () => {
  const parser = createClaudeTranscriptParser()
  const events = parser.parseLine(
    JSON.stringify({
      type: "user",
      uuid: "turn",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "ref",
            content: [
              { type: "tool_reference", tool_name: "analyze" },
              { type: "image", source: "image bytes" },
            ],
          },
        ],
      },
    }),
  )
  expect(events).toMatchObject([{ type: "tool-result", id: "ref", text: "analyze" }])
})
