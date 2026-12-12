import { describe, expect, test } from "vitest"
import type { ChatPrompt } from "../../shared/clientApi"
import { buttonAction, type PromptButton, promptButtons, workDuration } from "./promptButtons"

function prompt(kind: ChatPrompt["kind"], labels: string[], freeText: string[] = []): ChatPrompt {
  return {
    kind,
    title: "t",
    detail: null,
    menu: {
      id: "m",
      question: null,
      multiSelect: false,
      tabs: null,
      options: labels.map((label, index) => ({
        key: String(index + 1),
        label,
        detail: null,
        cursor: index === 0,
        checked: null,
        freeText: freeText.includes(label),
      })),
    },
  }
}

describe("prompt buttons", () => {
  test("a Claude Code permission keeps the agent's order of options", () => {
    const buttons = promptButtons(
      prompt("permission", [
        "Yes",
        "Yes, and always allow access to /tmp from this project",
        "Yes, and switch to auto mode",
        "No",
      ]),
    )
    expect(buttons.map((button) => [button.label, button.option])).toEqual([
      ["Allow", "1"],
      ["Always", "2"],
      ["Yes, and switch to auto mode", "3"],
      ["Deny", "4"],
    ])
  })

  test("a Codex permission", () => {
    const buttons = promptButtons(
      prompt("permission", [
        "Yes, proceed",
        "Yes, and don't ask again for commands that start with `touch`",
        "No, and tell Codex what to do differently",
      ]),
    )
    expect(buttons.map((button) => button.label)).toEqual(["Allow", "Always", "Deny"])
  })

  test("a plan keeps the agent's wording for each approve option; Keep planning is Escape", () => {
    const buttons = promptButtons(
      prompt(
        "plan",
        [
          "Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session",
          "Yes, manually approve edits",
          "Tell Claude what to change",
        ],
        ["Tell Claude what to change"],
      ),
    )
    // Claude's no option takes typed feedback; Keep planning is Escape, which keeps Claude planning.
    expect(buttons.map((button) => [button.label, button.needsText, button.cancel])).toEqual([
      ["Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session", false, false],
      ["Yes, manually approve edits", false, false],
      ["Tell Claude what to change", true, false],
      ["Keep planning", false, true],
    ])
    expect(buttonAction(buttons[3] as PromptButton, null)).toEqual({ kind: "cancel" })
  })

  test("an option that changes the agent's mode is never renamed", () => {
    const buttons = promptButtons(
      prompt("permission", [
        "Yes",
        "Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)",
        "No",
      ]),
    )
    expect(buttons.map((button) => button.label)).toEqual([
      "Allow",
      "Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)",
      "Deny",
    ])
  })

  test("work durations", () => {
    expect(workDuration(134_000)).toBe("2m 14s")
    expect(workDuration(45_400)).toBe("45s")
    expect(workDuration(3_780_000)).toBe("1h 3m")
  })
})
