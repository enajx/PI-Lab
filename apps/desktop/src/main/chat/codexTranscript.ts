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
 *
 * Codex 0.177 (read from a real rollout, 2026-12-12) writes `event_msg`
 * `item_completed` instead: `item.type` `UserMessage` and `AgentMessage`
 * (`content: [{text}]`) for texts, `CommandExecution` (`command`,
 * `aggregated_output`, `exit_code`) for commands, `Reasoning` for thinking.
 * Its `response_item` tool calls are code-mode scripts
 * (`text(await tools.exec_command({...}))`), so once a rollout has
 * `item_completed` events its `response_item` calls are left out.
 */
export function createCodexTranscriptParser(): TranscriptParser {
  let line = 0
  /** The rollout uses `item_completed` events (Codex 0.177 and later). */
  let items = false
  return {
    parseLine(text: string): TranscriptEvent[] {
      line += 1
      const record = jsonObject(text)
      if (record === null) return []
      const at = timeOf(record.timestamp, Date.now())
      const payload = asRecord(record.payload)
      if (payload === null) return []
      const id = `line-${line}`
      if (record.type === "event_msg" && payload.type === "item_completed") {
        items = true
        return completedItem(asRecord(payload.item), id, at)
      }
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
      if (record.type !== "response_item" || items) return []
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

/** The text parts of an item's `content` (`text` or `Text` parts). */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => asString(asRecord(part)?.text) ?? "")
    .filter((part) => part.length > 0)
    .join("\n")
}

/** Events of one Codex 0.177 `item_completed` item. */
function completedItem(
  item: Record<string, unknown> | null,
  id: string,
  at: number,
): TranscriptEvent[] {
  if (item === null) return []
  const itemId = asString(item.id) ?? id
  switch (item.type) {
    case "UserMessage": {
      const text = contentText(item.content)
      return text.trim() ? [{ type: "user", id: itemId, text, at }] : []
    }
    case "AgentMessage": {
      const text = contentText(item.content)
      return text.trim() ? [{ type: "assistant", id: itemId, text, at }] : []
    }
    case "Reasoning": {
      const text = contentText(item.summary) || contentText(item.content)
      return text.trim() ? [{ type: "thinking", id: itemId, text, at }] : []
    }
    case "CommandExecution": {
      const command = Array.isArray(item.command) ? item.command.map(String) : []
      return [
        { type: "tool-call", id: itemId, name: "shell", input: { command }, at },
        {
          type: "tool-result",
          id: itemId,
          text: asString(item.aggregated_output) ?? "",
          failed: typeof item.exit_code === "number" && item.exit_code !== 0,
          at,
        },
      ]
    }
    default:
      return []
  }
}
