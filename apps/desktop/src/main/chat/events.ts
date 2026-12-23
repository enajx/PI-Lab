import { createHash } from "node:crypto"

/**
 * The neutral events a transcript parser produces, one provider-free shape
 * for every agent. `chat/build.ts` turns them into the chat items a client
 * shows. Times are epoch milliseconds.
 */
export type TranscriptEvent =
  /** A message the user sent. */
  | { type: "user"; id: string; text: string; at: number }
  /** A text reply of the agent. */
  | { type: "assistant"; id: string; text: string; at: number }
  /** A tool call. A status alone may precede the actual input and result. */
  | { type: "tool-call"; id: string; name: string; input: unknown; at: number; statusOnly?: true }
  /** The result of the tool call `id`. */
  | {
      type: "tool-result"
      id: string
      text: string
      failed: boolean
      at: number
      statusOnly?: true
    }
  | { type: "thinking"; id: string; text: string; at: number }
  /** The agent's turn ended (finished or interrupted). */
  | { type: "turn-end"; at: number }

/** A parser for one provider's transcript lines (JSON Lines, one object per line). */
export interface TranscriptParser {
  /** Latest title from the agent. It is metadata, never a chat message. */
  readonly title?: string | null
  /** The events in one transcript line (none for lines the chat does not show). */
  parseLine(line: string): TranscriptEvent[]
}

/** Epoch milliseconds of an ISO timestamp; `fallback` when it is missing or bad. */
export function timeOf(value: unknown, fallback: number): number {
  if (typeof value !== "string") return fallback
  const at = Date.parse(value)
  return Number.isFinite(at) ? at : fallback
}

/**
 * Parse one JSON line into an object, or null when it is not a JSON object.
 * Transcripts are written by another program in a format it does not
 * document, so a bad line is skipped (the caller counts it) instead of
 * stopping the chat view.
 */
export function jsonObject(line: string): Record<string, unknown> | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith("{")) return null
  let value: unknown
  try {
    value = JSON.parse(trimmed)
  } catch {
    return null
  }
  return asRecord(value)
}

/** `value` as a record, or null. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** `value` as a string, or null. */
export function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

/** Ids for legacy records survive a removed prefix. Equal lines are distinct within a file. */
export function createLineId(): (line: string) => string {
  const counts = new Map<string, number>()
  return (line) => {
    const hash = createHash("sha256").update(line).digest("hex")
    const occurrence = (counts.get(hash) ?? 0) + 1
    counts.set(hash, occurrence)
    return `line-${hash}-${occurrence}`
  }
}
