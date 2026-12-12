import { describe, expect, test } from "vitest"
import { waitForText } from "./chatService"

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
