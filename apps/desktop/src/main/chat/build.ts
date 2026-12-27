import { chatCommandLine } from "@pi-lab/local-db/chat-command-line"
import { asRecord, asString } from "../../shared/chatValues"
import type { ChatItem, ChatWorkStep } from "../../shared/clientApi"
import type { TranscriptEvent } from "./events"
import type { Reaction } from "./structured/protocol"

/** A reaction can arrive long after its message, including across a compaction boundary. */
export function attachReactions(
  items: ChatItem[],
  reactions: Reaction[],
  source: "saved" | "live",
): ChatItem[] {
  if (!reactions.length) return items
  const byTarget = new Map<string, string[]>()
  for (const { target, emoji } of reactions) {
    const list = byTarget.get(target) ?? []
    list.push(emoji)
    byTarget.set(target, list)
  }
  for (const item of items) {
    if (item.kind !== "assistant" && item.kind !== "user") continue
    // The live journal strips the role prefix from ids. Past sessions retain it for search.
    const emojis = byTarget.get(source === "saved" ? item.id : `${item.kind}:${item.id}`)
    if (emojis) item.reactions = emojis
  }
  return items
}

/** Longest tool result kept per step (the chat shows a short result, not whole files). */
const RESULT_LIMIT = 2_000
/** Longest one-line summary of a tool's input. */
const SUMMARY_LIMIT = 200

/**
 * Builds the chat items from transcript events, in order: user messages and
 * text replies as they are, and the agent's steps between two texts grouped
 * into one `work` item. A work item starts at the message before it (the
 * agent was working from then on) and ends at its last step.
 */
export class ChatBuilder {
  readonly #items: ChatItem[] = []
  /** Tool call id → its step, to add the result when it comes. */
  readonly #tools = new Map<string, Extract<ChatWorkStep, { kind: "tool" }>>()
  #lastAt: number | null = null
  /** The last tool call that has no result yet (what a permission prompt is about). */
  #pending: { name: string; input: unknown; summary: string } | null = null

  add(events: readonly TranscriptEvent[]): void {
    for (const event of events) this.#add(event)
  }

  /** The items; `waits` are the times the agent waited for the user (left out of `workedMs`). */
  items(waits: readonly Wait[]): ChatItem[] {
    return this.#items.map((item) =>
      item.kind === "work"
        ? {
            ...item,
            workedMs: workedMs(item.startedAt, item.endedAt, waits),
            steps: item.steps.map((step) => ({ ...step })),
          }
        : item,
    )
  }

  /** The tool call still waiting for its result, if any. */
  pendingTool(): { name: string; input: unknown; summary: string } | null {
    return this.#pending
  }

  #add(event: TranscriptEvent): void {
    switch (event.type) {
      case "user":
      case "assistant":
        this.#items.push({ kind: event.type, id: event.id, text: event.text, at: event.at })
        this.#lastAt = event.at
        return
      case "turn-end":
        this.#pending = null
        return
      case "thinking":
        this.#work(event.at).steps.push({ kind: "thinking", id: event.id, text: event.text })
        return
      case "tool-call": {
        const summary = toolSummary(event.name, event.input)
        const previous = this.#tools.get(event.id)
        if (previous) {
          previous.summary = summary
          previous.name = event.name
          return
        }
        const step: Extract<ChatWorkStep, { kind: "tool" }> = {
          kind: "tool",
          id: event.id,
          name: event.name,
          summary,
          result: null,
          failed: false,
        }
        this.#work(event.at).steps.push(step)
        this.#tools.set(event.id, step)
        this.#pending = { name: event.name, input: event.input, summary }
        return
      }
      case "tool-result": {
        const step = this.#tools.get(event.id)
        if (step) {
          step.result = shorten(event.text, RESULT_LIMIT)
          step.failed = event.failed
          if (event.text || event.failed) this.#tools.delete(event.id)
        }
        this.#pending = null
        const last = this.#items.at(-1)
        if (last?.kind === "work") last.endedAt = Math.max(last.endedAt, event.at)
        return
      }
    }
  }

  /** The open work item, or a new one after a text. */
  #work(at: number): Extract<ChatItem, { kind: "work" }> {
    const last = this.#items.at(-1)
    if (last?.kind === "work") {
      last.endedAt = Math.max(last.endedAt, at)
      return last
    }
    const item: Extract<ChatItem, { kind: "work" }> = {
      kind: "work",
      id: `work-${this.#items.length}`,
      startedAt: this.#lastAt ?? at,
      endedAt: at,
      workedMs: 0,
      steps: [],
    }
    this.#items.push(item)
    return item
  }
}

/** A time the agent waited for the user; `end` null while it still waits. */
export interface Wait {
  start: number
  end: number | null
}

/** Milliseconds from `start` to `end` that fall in no wait. */
export function workedMs(start: number, end: number, waits: readonly Wait[]): number {
  let waited = 0
  for (const wait of waits) {
    const from = Math.max(start, wait.start)
    const to = Math.min(end, wait.end ?? end)
    if (to > from) waited += to - from
  }
  return Math.max(0, end - start - waited)
}

function shorten(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/**
 * One line that says what a tool call does, from the usual input fields of
 * Claude Code and Codex tools (command, file path, pattern, URL, ...).
 */
export function toolSummary(name: string, input: unknown): string {
  const record = asRecord(input)
  const text = (() => {
    if (typeof input === "string") {
      const files = [...input.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(
        (match) => match[1],
      )
      return files.length > 0 ? files.join(", ") : input
    }
    if (record === null) return ""
    const command = record.command ?? record.cmd
    if (Array.isArray(command)) return chatCommandLine(command)
    for (const key of [
      "command",
      "cmd",
      "file_path",
      "path",
      "notebook_path",
      "pattern",
      "url",
      "query",
      "description",
      "prompt",
    ]) {
      const value = asString(record[key])
      if (value) return value
    }
    return ""
  })()
  const line = text.replace(/\s+/g, " ").trim()
  return shorten(line.length > 0 ? `${name}: ${line}` : name, SUMMARY_LIMIT)
}
