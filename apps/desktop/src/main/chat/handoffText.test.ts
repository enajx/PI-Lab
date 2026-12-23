import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveChatMigrationsDir, runChatMigrations } from "@pi-lab/local-db"
import { expect, onTestFinished, test } from "vitest"
import { saveEvents } from "./chatStore"
import type { TranscriptEvent } from "./events"
import { handoffExcerpt, handoffLimit } from "./handoffText"

/** Store synthetic messages with the same positions and role ids as terminal chats. */
function saved(agentId: string, events: TranscriptEvent[]) {
  const dir = mkdtempSync(join(tmpdir(), "pl-handoff-"))
  const { sqlite: db } = runChatMigrations(join(dir, "chats.db"), resolveChatMigrationsDir(), null)
  onTestFinished(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  saveEvents(
    db,
    {
      agentId,
      conversationId: "source",
      sessionId: "terminal",
      projectId: "project",
      projectPath: dir,
      workingDir: dir,
      taskId: null,
      taskRelPath: null,
      transcriptPath: join(dir, "source.jsonl"),
      source: "pi-lab",
      sourceApp: null,
    },
    events,
  )
  const id = db.prepare("SELECT id FROM chats").pluck().get() as string
  return (target: string, model: string | null) => handoffExcerpt(db, id, target, model)
}

test("a complete excerpt keeps repeated turns and source labels, without tools or reasoning", () => {
  const excerpt = saved("claude-code", [
    { type: "user", id: "1", text: "Check again", at: 10 },
    { type: "thinking", id: "2", text: "Private", at: 11 },
    { type: "tool-call", id: "3", name: "Read", input: { file: "data" }, at: 12 },
    { type: "tool-result", id: "3", text: "Output", failed: false, at: 13 },
    { type: "assistant", id: "4", text: "No changes.", at: 14 },
    { type: "user", id: "5", text: "Check again", at: 7 },
  ])
  expect(excerpt("codex", null)).toEqual({
    text: "You: Check again\n\nClaude Code: No changes.\n\nYou: Check again",
    truncated: false,
    maxBytes: 24_000,
  })
})

test("a long chat keeps the first user request and recent turns in saved order", () => {
  const excerpt = saved("codex", [
    { type: "assistant", id: "0", text: "Welcome", at: 0 },
    { type: "user", id: "1", text: "Measure the samples", at: 1 },
    { type: "assistant", id: "2", text: "Old comparison ".repeat(3000), at: 2 },
    { type: "user", id: "3", text: "Which samples?", at: 3 },
    { type: "assistant", id: "4", text: "A and B", at: 4 },
  ])
  const result = excerpt("claude-code", "sonnet")
  expect(result.truncated).toBe(true)
  expect(result.text.startsWith("You: Measure the samples")).toBe(true)
  expect(result.text.endsWith("You: Which samples?\n\nCodex: A and B")).toBe(true)
  expect(result.text).not.toContain("Welcome")
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(result.maxBytes)
})

test("oversized first and last messages keep both ends without cutting a Unicode character", () => {
  const excerpt = saved("gemini", [
    { type: "user", id: "1", text: `Start ${"🍋".repeat(9000)}`, at: 1 },
    { type: "assistant", id: "2", text: "Skip this", at: 2 },
    { type: "assistant", id: "3", text: `${"最近".repeat(8000)} End`, at: 3 },
  ])
  const { text, truncated, maxBytes } = excerpt("opencode", "openai/gpt-4o-mini")
  expect(maxBytes).toBe(12_800)
  expect(truncated).toBe(true)
  expect(text.startsWith("You: Start 🍋")).toBe(true)
  expect(text).toContain("Gemini: ")
  expect(text.endsWith("最近 End")).toBe(true)
  expect(text).not.toMatch(/Skip this|\uFFFD/)
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(maxBytes)
})

test("a single huge request keeps its ending and fits a smaller target model", () => {
  const excerpt = saved("opencode", [
    { type: "user", id: "1", text: `First ${"文".repeat(2000)} final`, at: 1 },
  ])
  const { text, maxBytes, truncated } = excerpt("codex", "gpt-4")
  expect(maxBytes).toBe(819)
  expect(truncated).toBe(true)
  expect(text.startsWith("You: First ")).toBe(true)
  expect(text.endsWith(" final")).toBe(true)
  expect(text).not.toContain("\uFFFD")
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(maxBytes)
})

test("dropping an oversized welcome leaves a complete request exactly once", () => {
  const request = "Count these words. ".repeat(120)
  const excerpt = saved("codex", [
    { type: "assistant", id: "0", text: "Welcome".repeat(500), at: 0 },
    { type: "user", id: "1", text: request, at: 1 },
  ])
  expect(excerpt("opencode", null)).toEqual({
    text: `You: ${request}`,
    truncated: true,
    maxBytes: 3_200,
  })
})

test("the target window limits both the preview and a later edit", () => {
  const excerpt = saved("opencode", [{ type: "assistant", id: "1", text: "OK", at: 1 }])
  expect(excerpt("claude-code", null)).toEqual({
    text: "OpenCode: OK",
    maxBytes: 20_000,
    truncated: false,
  })
  expect(handoffLimit("claude-code", "sonnet[1m]")).toBe(24_000)
  expect(handoffLimit("codex", "gpt-5.3-codex-spark")).toBe(12_800)
  expect(handoffLimit("codex", "gpt-5.6-sol")).toBe(24_000)
  expect(handoffLimit("opencode", "openai/gpt-4.1-mini")).toBe(24_000)
  expect(handoffLimit("gemini", "gemini-3.1-pro-preview")).toBe(24_000)
  expect(handoffLimit("opencode", "custom/unknown")).toBe(3_200)
})
