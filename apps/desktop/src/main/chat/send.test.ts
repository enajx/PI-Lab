import { describe, expect, test } from "vitest"
import { inputLineText, typedCount, waitForText } from "./chatService"

describe("waiting for a sent text to show in the agent's input line", () => {
  test("a line that keeps changing around the text (a blinking mark) does not hold Enter to the cap", async () => {
    let reads = 0
    const lines = [
      "› Summarize notes▌",
      "› Summarize notes",
      "› Summarize notes▌",
      "› Summarize notes",
    ]
    const started = Date.now()
    await waitForText(async () => lines[reads++ % lines.length] ?? null, "Summarize notes", {
      pollMs: 10,
      maxWaitMs: 2_000,
    })
    expect(Date.now() - started).toBeLessThan(500)
    expect(reads).toBe(2)
  })

  test("text still arriving: waits until it shows in full", async () => {
    const lines = ["› Summ", "› Summarize no", "› Summarize notes", "› Summarize notes"]
    let reads = 0
    await waitForText(async () => lines[Math.min(reads++, 3)] ?? null, "Summarize notes", {
      pollMs: 10,
      maxWaitMs: 2_000,
    })
    expect(reads).toBe(4)
  })

  test("text that never shows: gives up at the cap", async () => {
    const started = Date.now()
    await waitForText(async () => "› something else", "Summarize notes", {
      pollMs: 10,
      maxWaitMs: 200,
    })
    expect(Date.now() - started).toBeGreaterThanOrEqual(200)
  })
})

describe("OpenCode's input box", () => {
  // Screens of OpenCode 2.5.1's TUI (read with a headless terminal; folder replaced).
  const typed = [
    "",
    "                       ┃",
    "                       ┃  hello there typed",
    "                       ┃",
    "                       ┃  Build auto · Big Pickle OpenCode",
    "                       ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀",
    "                       /repo                     shift+tab agents  ctrl+p commands",
  ].join("\n")
  const afterReply = [
    "  ┃",
    "  ┃  Reply with exactly: TUI-OK",
    "  ┃",
    "",
    "     TUI-OK",
    "",
    "  ┃",
    "  ┃",
    "  ┃",
    "  ┃  Build auto · Flint 1.1 (free) OpenRouter",
    "  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀",
    "  /repo                                9.2K (4%) · $0.00  ctrl+p commands",
  ].join("\n")

  test("the text typed in the box, without OpenCode's status line or an earlier message", () => {
    expect(inputLineText(typed)).toBe("hello there typed")
    expect(inputLineText(afterReply)).toBe("")
  })
})

describe("characters typed in the terminal (an unsent draft)", () => {
  test("the terminal's answers to an agent's queries are not typed text (OpenCode's start-up queries)", () => {
    // xterm's replies to OpenCode 2.5.1's queries: colors (OSC 10/11), modes
    // (DECRQM), a capability (XTGETTCAP), cursor position, device attributes.
    const replies = [
      "\u001b]10;rgb:1e1e/1e1e/1e1e\u0007",
      "\u001b]11;rgb:ffff/ffff/ffff\u001b\\",
      "\u001b[?2026;2$y",
      "\u001bP1+r4d73=1b5d35323b\u001b\\",
      "\u001b[12;40R",
      "\u001b[?1;2c",
    ].join("")
    expect(typedCount(0, replies)).toBe(0)
    expect(typedCount(0, `ab${replies}c`)).toBe(3)
    expect(typedCount(3, "\r")).toBe(0)
    expect(typedCount(3, "\u007f")).toBe(2)
  })
})

test("Pi and Oh My Pi drafts exclude the model and earlier replies", () => {
  const border = "─".repeat(40)
  expect(
    inputLineText(`Ready\n${border}\nNew question\n${border}\n/project\n1%  model`, "pi"),
  ).toBe("New question")
  expect(inputLineText(`${border}\n\n${border}\n/project\n1%  model`, "pi")).toBe("")
  expect(inputLineText("Ready\n π > Synthetic\n╰─ New question\n\n", "omp")).toBe("New question")
})
