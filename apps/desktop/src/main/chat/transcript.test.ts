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
