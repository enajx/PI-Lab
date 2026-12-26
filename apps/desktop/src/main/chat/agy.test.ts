import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { agyHooksInstalled, agyTranscriptPath, installAgyHooks } from "./agyHooks"
import { createAgyTranscriptParser } from "./agyTranscript"
import { ChatBuilder } from "./build"
import { readHookEvent } from "./hookEvents"
import { hookLaunchArgs } from "./hookLaunch"

describe("agy transcript", () => {
  test("the user's requests and the model's replies; other steps are left out", () => {
    const parser = createAgyTranscriptParser()
    const builder = new ChatBuilder()
    for (const record of [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        content:
          "<USER_REQUEST>\nPlot the results\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>",
        created_at: "2026-12-12T10:00:00Z",
      },
      {
        step_index: "1",
        source: "MODEL",
        type: "TOOL_CALL",
        content: "",
        created_at: "2026-12-12T10:00:01Z",
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        content: "Done: one plot.",
        created_at: "2026-12-12T10:00:05Z",
      },
    ]) {
      builder.add(parser.parseLine(JSON.stringify(record)))
    }
    expect(builder.items([])).toEqual([
      {
        kind: "user",
        id: "step:0",
        text: "Plot the results",
        at: Date.parse("2026-12-12T10:00:00Z"),
      },
      {
        kind: "assistant",
        id: "step:2",
        text: "Done: one plot.",
        at: Date.parse("2026-12-12T10:00:05Z"),
      },
    ])
  })

  test("the CLI transcript of a conversation", () => {
    expect(agyTranscriptPath("/g", "abc")).toBe(
      "/g/antigravity-cli/brain/abc/.system_generated/logs/transcript.jsonl",
    )
  })
})

describe("Claude Code turn that fails", () => {
  test("StopFailure (an API error such as a usage limit) ends the turn and is passed at launch", () => {
    expect(readHookEvent("claude-code", { hook_event_name: "StopFailure" }).state).toEqual({
      state: "done",
    })
    const settings = JSON.parse(hookLaunchArgs("claude-code")[1] ?? "{}")
    expect(Object.keys(settings.hooks)).toContain("StopFailure")
  })
})

describe("agy hooks", () => {
  test("events give the conversation and the state (camelCase payloads)", () => {
    expect(
      readHookEvent("gemini", { hookEventName: "PreInvocation", conversationId: "c1" }),
    ).toMatchObject({
      state: { state: "working" },
      conversationId: "c1",
    })
    expect(readHookEvent("gemini", { hookEventName: "Stop", conversationId: "c1" }).state).toEqual({
      state: "done",
    })
  })

  test("install replaces obsolete grouped hooks, keeps other hooks, and is idempotent", async () => {
    const home = await mkdtemp(join(tmpdir(), "agy-hooks-"))
    const file = join(home, "config", "hooks.json")
    await mkdir(join(home, "config"))
    const mine = { "my-hooks": { Stop: [{ type: "command", command: "echo hi" }] } }
    const grouped = { hooks: [{ type: "command", command: "old" }] }
    await writeFile(file, JSON.stringify({ ...mine, "pi-lab": { Stop: [grouped] } }))
    expect(await agyHooksInstalled(file)).toBe(false)
    await installAgyHooks(file)
    await installAgyHooks(file)
    const written = JSON.parse(await readFile(file, "utf8"))
    expect(written["my-hooks"]).toEqual(mine["my-hooks"])
    expect(written["pi-lab"].Stop[0].command).toContain("PI_LAB_HOOK_DIR")
    expect(await agyHooksInstalled(file)).toBe(true)
  })

  test("install creates the file, and refuses to overwrite a file it cannot read as JSON", async () => {
    const home = await mkdtemp(join(tmpdir(), "agy-hooks-"))
    const file = join(home, "config", "hooks.json")
    await installAgyHooks(file)
    expect(await agyHooksInstalled(file)).toBe(true)
    await writeFile(file, "{ not json")
    await expect(installAgyHooks(file)).rejects.toThrow(/hooks.json/)
    expect(await readFile(file, "utf8")).toBe("{ not json")
  })
})
