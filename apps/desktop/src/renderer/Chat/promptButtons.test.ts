import { describe, expect, test } from "vitest"
import type { ChatPrompt } from "../../shared/clientApi"
import { promptButtons, workDuration } from "./promptButtons"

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
  test("a Claude Code permission: Allow, Always, Deny, then the other options", () => {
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
      ["Deny", "4"],
      ["Yes, and switch to auto mode", "3"],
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

  test("a Claude Code plan whose Keep planning takes typed text", () => {
    const buttons = promptButtons(
      prompt(
        "plan",
        [
          "Yes, and switch to BYPASS PERMISSIONS",
          "Yes, manually approve edits",
          "Tell Claude what to change",
        ],
        ["Tell Claude what to change"],
      ),
    )
    expect(buttons.map((button) => [button.label, button.needsText])).toEqual([
      ["Approve", false],
      ["Keep planning", true],
      ["Yes, manually approve edits", false],
    ])
  })

  test("work durations", () => {
    expect(workDuration(134_000)).toBe("2m 14s")
    expect(workDuration(45_400)).toBe("45s")
    expect(workDuration(3_780_000)).toBe("1h 3m")
  })
})
