import { chatCommandLine } from "@pi-lab/local-db"
import {
  asRecord,
  asString,
  createLineId,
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
 * (`text(await tools.exec_command({...}))`). Keep a script when it is the
 * step itself. If it ran tools, show their completed steps only.
 */
export function createCodexTranscriptParser(): TranscriptParser {
  const lineId = createLineId()
  /** The rollout uses `item_completed` events (Codex 0.177 and later). */
  let items = false
  // A plain function may also produce a completed step with the same id.
  const pending = new Set<string>()
  const completed = new Set<string>()
  // Modern rollouts can give a command and its wrapper different ids.
  const commands = new Map<string, Extract<TranscriptEvent, { type: "tool-call" }>>()
  const scripts = new Map<string, Extract<TranscriptEvent, { type: "tool-call" }>>()
  const incomplete = new Set<string>()
  let title: string | null = null
  return {
    get title() {
      return title
    },
    parseLine(text: string): TranscriptEvent[] {
      const record = jsonObject(text)
      if (record === null) return []
      const at = timeOf(record.timestamp, Date.now())
      const payload = asRecord(record.payload)
      if (payload === null) return []
      if (record.type === "session_meta" || payload.type === "thread_name_updated")
        title = asString(payload.thread_name) ?? asString(payload.threadName) ?? title
      if (record.type === "event_msg" && payload.type === "item_completed") {
        items = true
        const item = asRecord(payload.item)
        const events = completedItem(item, asString(item?.id) ?? lineId(text), at)
        const first = events[0]
        if (first?.type === "tool-call") {
          // Calls nested in one code-mode script have their own ids. Its output
          // repeats those steps and can include replies from child sessions.
          scripts.clear()
          if (completed.has(first.id)) return []
          if (item?.type === "CommandExecution") {
            const command = shellScript(item.command)
            for (const [key, call] of commands) {
              const args = asRecord(call.input)
              const raw = args?.cmd ?? args?.command
              const script = shellScript(raw)
              if (key !== first.id && (!script || script !== command)) continue
              commands.delete(key)
              pending.delete(key)
              completed.add(key)
              break
            }
          }
          if (item?.type === "Extension" && item.input == null && item.output == null) {
            incomplete.add(first.id)
            first.statusOnly = true
            const result = events[1]
            if (result?.type === "tool-result") result.statusOnly = true
          }
          if (pending.has(first.id)) {
            // A status-only activity still needs the plain function's output.
            const result = events[1]
            if (result?.type !== "tool-result" || (!result.text && !result.failed)) return []
            pending.delete(first.id)
            completed.add(first.id)
            return [result]
          }
          completed.add(first.id)
        }
        return events
      }
      if (record.type === "event_msg") {
        const message = asString(payload.message) ?? ""
        if (payload.type === "user_message") {
          return message.trim()
            ? [{ type: "user", id: asString(payload.id) ?? lineId(text), text: message, at }]
            : []
        }
        if (payload.type === "agent_message") {
          return message.trim()
            ? [{ type: "assistant", id: asString(payload.id) ?? lineId(text), text: message, at }]
            : []
        }
        if (payload.type === "task_complete" || payload.type === "turn_aborted") {
          const interrupted = [...commands.values(), ...scripts.values()]
          commands.clear()
          scripts.clear()
          return [...interrupted, { type: "turn-end", at }]
        }
        return []
      }
      if (record.type !== "response_item") return []
      const callId = asString(payload.call_id) ?? asString(payload.id) ?? lineId(text)
      if (items) {
        if (payload.type === "custom_tool_call") {
          if (!completed.has(callId))
            scripts.set(callId, {
              type: "tool-call",
              id: callId,
              name: asString(payload.name) ?? "exec",
              input: toolInput(payload),
              at,
            })
          return []
        }
        if (
          payload.type !== "function_call" &&
          (payload.type !== "custom_tool_call_output" || !scripts.has(callId)) &&
          (payload.type !== "function_call_output" || !pending.has(callId))
        )
          return []
      }
      if (payload.type === "function_call") {
        if (incomplete.delete(callId)) completed.delete(callId)
        if (completed.has(callId) || pending.has(callId)) return []
        pending.add(callId)
        if (items && ["exec_command", "shell", "shell_command"].includes(String(payload.name))) {
          commands.set(callId, {
            type: "tool-call",
            id: callId,
            name: "shell",
            input: toolInput(payload),
            at,
          })
          return []
        }
      } else if (payload.type === "function_call_output") {
        pending.delete(callId)
        completed.add(callId)
      }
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
          const command = commands.get(callId) ?? scripts.get(callId)
          commands.delete(callId)
          if (scripts.delete(callId)) completed.add(callId)
          const output = payload.output
          const record = asRecord(output)
          const result =
            typeof output === "string"
              ? output
              : (asString(record?.content) ??
                asString(record?.output) ??
                contentText(record?.content ?? output))
          const wrapper = jsonObject(result)
          const exitCode = asRecord(wrapper?.metadata ?? record?.metadata)?.exit_code
          return [
            ...(command ? [command] : []),
            {
              type: "tool-result",
              id: callId,
              text: wrapper?.metadata ? (asString(wrapper.output) ?? result) : result,
              failed:
                (typeof exitCode === "number" && exitCode !== 0) ||
                record?.success === false ||
                payload.is_error === true,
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
          return summary.trim() ? [{ type: "thinking", id: callId, text: summary, at }] : []
        }
        default:
          return []
      }
    },
  }
}

/** A completed command may wrap the original script in a shell invocation. */
function shellScript(command: unknown): string | null {
  return Array.isArray(command) ? chatCommandLine(command) : asString(command)
}

/** A Codex tool call's input: `arguments` (a JSON string), `input` (text) or `action`. */
function toolInput(payload: Record<string, unknown>): unknown {
  const args = asString(payload.arguments)
  if (args !== null) return jsonObject(args) ?? args
  if (payload.arguments !== undefined) return payload.arguments
  if (payload.input !== undefined) return payload.input
  return payload.action ?? null
}

/** The text parts of an item's `content` (`text` or `Text` parts). */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => asString(part) ?? asString(asRecord(part)?.text) ?? "")
    .filter((part) => part.length > 0)
    .join("\n")
}

/** Events of one Codex 0.177 `item_completed` item. */
function completedItem(
  item: Record<string, unknown> | null,
  itemId: string,
  at: number,
): TranscriptEvent[] {
  if (item === null) return []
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
      const text =
        contentText(item.summary_text) ||
        contentText(item.summary) ||
        contentText(item.raw_content) ||
        contentText(item.content)
      return text.trim() ? [{ type: "thinking", id: itemId, text, at }] : []
    }
    case "CommandExecution":
      return toolStep(
        itemId,
        at,
        "shell",
        { command: item.command, cwd: item.cwd },
        asString(item.aggregated_output) ?? "",
        item.status === "failed" ||
          item.status === "declined" ||
          (typeof item.exit_code === "number" && item.exit_code !== 0),
      )
    case "McpToolCall": {
      const result = asRecord(item.result)
      const text =
        contentText(result?.content) ||
        asString(asRecord(item.error)?.message) ||
        asString(item.error) ||
        asString(item.result) ||
        JSON.stringify(result?.structuredContent ?? result?.structured_content) ||
        ""
      return toolStep(
        itemId,
        at,
        asString(item.tool) ?? "McpToolCall",
        item.arguments ?? null,
        text,
        result?.isError === true || item.status === "failed" || item.error != null,
      )
    }
    case "ImageView":
      return toolStep(itemId, at, "ImageView", { path: item.path }, "", item.status === "failed")
    case "Extension":
      return toolStep(
        itemId,
        at,
        asString(item.kind) ?? "Extension",
        item.input ?? null,
        asString(item.output) ?? "",
        item.status === "failed",
      )
    case "CollabAgentToolCall":
      // Only the parent's action belongs here. Agent states can contain child replies.
      return toolStep(
        itemId,
        at,
        asString(item.tool) ?? "CollabAgentToolCall",
        { prompt: item.prompt, receiver_thread_ids: item.receiver_thread_ids },
        "",
        item.status === "failed",
      )
    case "SubAgentActivity":
      return toolStep(
        itemId,
        at,
        "SubAgentActivity",
        { kind: item.kind },
        "",
        item.status === "failed",
      )
    default:
      return []
  }
}

/** A completed tool contributes one step, with its full text result. */
function toolStep(
  id: string,
  at: number,
  name: string,
  input: unknown,
  text: string,
  failed: boolean,
): TranscriptEvent[] {
  return [
    { type: "tool-call", id, name, input, at },
    { type: "tool-result", id, text, failed, at },
  ]
}
