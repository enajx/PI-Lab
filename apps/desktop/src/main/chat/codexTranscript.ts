import {
  asRecord,
  asString,
  jsonObject,
  type TranscriptEvent,
  type TranscriptParser,
  timeOf,
} from "./events"

/**
 * Codex's rollout file, `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-...-<id>.jsonl`
 * (format from Orca's decoder and the Codex source, 2026-12-12). Each line is
 * `{timestamp, type, payload}`.
 *
 * - Texts come from `event_msg` `user_message` and `agent_message` (what the
 *   Codex TUI shows); `response_item` messages are left out, since they also
 *   hold the instructions and context Codex adds.
 * - Work comes from `response_item`: `function_call`, `custom_tool_call` and
 *   `local_shell_call`, their `*_output` items, and `reasoning` summaries.
 * - `event_msg` `task_complete` and `turn_aborted` end a turn.
 */
export function createCodexTranscriptParser(): TranscriptParser {
  let line = 0
  return {
    parseLine(text: string): TranscriptEvent[] {
      line += 1
      const record = jsonObject(text)
      if (record === null) return []
      const at = timeOf(record.timestamp, Date.now())
      const payload = asRecord(record.payload)
      if (payload === null) return []
      const id = `line-${line}`
      if (record.type === "event_msg") {
        const message = asString(payload.message) ?? ""
        if (payload.type === "user_message") {
          return message.trim() ? [{ type: "user", id, text: message, at }] : []
        }
        if (payload.type === "agent_message") {
          return message.trim() ? [{ type: "assistant", id, text: message, at }] : []
        }
        if (payload.type === "task_complete" || payload.type === "turn_aborted") {
          return [{ type: "turn-end", at }]
        }
        return []
      }
      if (record.type !== "response_item") return []
      const callId = asString(payload.call_id) ?? asString(payload.id) ?? id
      switch (payload.type) {
        case "function_call":
        case "custom_tool_call":
        case "local_shell_call":
          return [
            {
              type: "tool-call",
              id: callId,
              name: asString(payload.name) ?? "shell",
              input: toolInput(payload),
              at,
            },
          ]
        case "function_call_output":
        case "custom_tool_call_output": {
          const output = payload.output
          const record = asRecord(output)
          const result =
            typeof output === "string"
              ? output
              : (asString(record?.content) ?? asString(record?.output) ?? "")
          return [
            {
              type: "tool-result",
              id: callId,
              text: unwrapOutput(result),
              failed: record?.success === false || payload.is_error === true,
              at,
            },
          ]
        }
        case "reasoning": {
          const summary = Array.isArray(payload.summary)
            ? payload.summary
                .map((part) => asString(asRecord(part)?.text) ?? "")
                .filter((part) => part.length > 0)
                .join("\n\n")
            : (asString(payload.text) ?? "")
          return summary.trim() ? [{ type: "thinking", id, text: summary, at }] : []
        }
        default:
          return []
      }
    },
  }
}

/** A Codex tool call's input: `arguments` (a JSON string), `input` (text) or `action`. */
function toolInput(payload: Record<string, unknown>): unknown {
  const args = asString(payload.arguments)
  if (args !== null) return jsonObject(args) ?? args
  if (payload.input !== undefined) return payload.input
  return payload.action ?? null
}

/**
 * Codex wraps some command outputs as JSON `{output, metadata}`; the chat
 * shows the output text.
 */
function unwrapOutput(text: string): string {
  const wrapped = jsonObject(text)
  const output = wrapped === null ? null : asString(wrapped.output)
  return output ?? text
}
