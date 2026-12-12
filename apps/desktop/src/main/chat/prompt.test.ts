import { readFileSync } from "node:fs"
import { describe, expect, test } from "vitest"
import { parseTerminalMenu } from "../activity/terminalMenu"
import type { AgentActivityRecord } from "../activity/types"
import { chatPrompt, chatState } from "./prompt"

function menu(name: string) {
  const text = readFileSync(
    new URL(`../activity/__fixtures__/menus/${name}.txt`, import.meta.url),
    "utf8",
  )
  const parsed = parseTerminalMenu(text, 80)
  if (parsed === null) throw new Error(`no menu in ${name}`)
  return parsed.menu
}

const record = (fields: Partial<AgentActivityRecord>) =>
  ({
    state: "working",
    waitingReason: null,
    lastQualifyingOutputAt: null,
    ...fields,
  }) as AgentActivityRecord

describe("chat prompts", () => {
  test("Claude's folder trust prompt is a question with its own options, asked once", () => {
    const prompt = chatPrompt(menu("claude-trust"), null, null)
    expect(prompt.kind).toBe("question")
    expect(prompt.title).toContain("Quick safety check")
    expect(prompt.detail).toBeNull()
  })

  test("agy's sign-in menu is a question with agy's own options", () => {
    const prompt = chatPrompt(menu("agy-sign-in"), null, null)
    expect(prompt.kind).toBe("question")
    expect(prompt.title).toBe("You are currently not signed in. Select login method:")
    expect(chatState(record({ state: "working" }), true, false)).toBe("waiting")
  })

  test("a permission names the tool and shows what it runs", () => {
    const prompt = chatPrompt(
      menu("claude-permission-bash"),
      { name: "Bash", input: { command: "ls -la > listing.txt" } },
      null,
    )
    expect(prompt).toMatchObject({
      kind: "permission",
      title: "Allow Bash?",
      detail: "Bash: ls -la > listing.txt",
    })
  })

  test("a permission menu with no known tool still asks once", () => {
    const prompt = chatPrompt(menu("codex-approval-command"), null, null)
    expect(prompt.kind).toBe("permission")
    expect(prompt.title).toBe("Would you like to run the following command?")
    expect(prompt.detail).toBeNull()
  })
})

describe("chat state", () => {
  test("a menu on screen means the agent waits, whatever the activity record says", () => {
    expect(chatState(record({ state: "working" }), true, false)).toBe("waiting")
  })

  test("no Working before any sign of work (no hook, output or message yet)", () => {
    expect(chatState(record({ state: "working" }), false, false)).toBe("starting")
    expect(chatState(record({ state: "working" }), false, true)).toBe("working")
    expect(chatState(record({ state: "working", lastQualifyingOutputAt: 5 }), false, false)).toBe(
      "working",
    )
  })

  test("a new agent at its prompt, before its first turn, is ready, not done", () => {
    expect(
      chatState(record({ state: "waiting", waitingReason: "initial-prompt" }), false, false),
    ).toBe("ready")
    expect(chatState(record({ state: "waiting", waitingReason: "idle" }), false, false)).toBe(
      "ready",
    )
  })

  test("done, waiting and exited", () => {
    expect(
      chatState(record({ state: "waiting", waitingReason: "turn-complete" }), false, true),
    ).toBe("done")
    expect(chatState(record({ state: "waiting", waitingReason: "permission" }), false, true)).toBe(
      "waiting",
    )
    expect(chatState(null, false, true)).toBe("exited")
  })
})
