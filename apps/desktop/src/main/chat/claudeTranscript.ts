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
 * Claude Code's transcript, `<config>/projects/<folder>/<session id>.jsonl`
 * (format read from real files and from Orca's decoder, 2026-12-12). Each
 * line is one record; `user` and `assistant` records carry `message.content`
 * (a string, or blocks: `text`, `thinking`, `tool_use`, `tool_result`). An
 * assistant message is written as one record per block. Records the chat
 * does not show (snapshots, titles, summaries, ...) give no events.
 *
 * Feedback the user typed at a permission or plan menu is a user message too:
 * Claude Code writes it as `userFeedback` on the rejected tool use's record
 * (2.1.332), and in the tool result's text after "the user said:".
 *
 * Not a user message: records marked `isMeta`, `isSynthetic` or
 * `isCompactSummary`, task notifications, sidechains (subagents), and text
 * Claude Code wraps in its own tags (slash commands, their output, `!`
 * commands, system reminders).
 */
export function createClaudeTranscriptParser(options?: {
  includeSidechain: boolean
}): TranscriptParser {
  const lineId = createLineId()
  let custom: string | null = null
  let generated: string | null = null
  return {
    get title() {
      return custom || generated
    },
    parseLine(line: string): TranscriptEvent[] {
      const record = jsonObject(line)
      if (record === null) return []
      const at = timeOf(record.timestamp, Date.now())
      const type = record.type
      if (type === "custom-title") custom = asString(record.customTitle)
      if (type === "ai-title") generated = asString(record.aiTitle)
      if (type === "system") {
        return record.subtype === "turn_duration" ? [{ type: "turn-end", at }] : []
      }
      if (
        (type !== "user" && type !== "assistant") ||
        (record.isSidechain === true && !options?.includeSidechain)
      )
        return []
      const message = asRecord(record.message)
      if (message === null) return []
      const id = asString(record.uuid) ?? asString(message.id) ?? lineId(line)
      const content = message.content
      const injected =
        record.isMeta === true ||
        record.isSynthetic === true ||
        record.isCompactSummary === true ||
        asRecord(record.origin)?.kind === "task-notification"

      if (typeof content === "string") {
        if (type === "assistant") return content.trim() ? [{ type, id, text: content, at }] : []
        return !injected && isTypedText(content) ? [{ type: "user", id, text: content, at }] : []
      }
      if (!Array.isArray(content)) return []
      const events: TranscriptEvent[] = []
      let feedbackShown = false
      for (const [index, part] of content.entries()) {
        const block = asRecord(part)
        if (block === null) continue
        const blockId = `${id}:${index}`
        if (block.type === "text") {
          const text = asString(block.text) ?? ""
          if (type === "assistant" && text.trim()) {
            events.push({ type: "assistant", id: blockId, text, at })
          } else if (type === "user" && !injected && isTypedText(text)) {
            events.push({ type: "user", id: blockId, text, at })
          } else if (type === "user" && text.startsWith("[Request interrupted by user")) {
            events.push({ type: "turn-end", at })
          }
        } else if (block.type === "thinking" && type === "assistant") {
          const text = asString(block.thinking) ?? ""
          if (text.trim()) events.push({ type: "thinking", id: blockId, text, at })
        } else if (block.type === "tool_use") {
          events.push({
            type: "tool-call",
            id: asString(block.id) ?? blockId,
            name: asString(block.name) ?? "tool",
            input: block.input ?? null,
            at,
          })
        } else if (block.type === "tool_result") {
          const text = resultText(block.content)
          events.push({
            type: "tool-result",
            id: asString(block.tool_use_id) ?? blockId,
            text,
            failed: block.is_error === true,
            at,
          })
          // Words the user typed at a permission or plan menu ("Tell Claude what
          // to change"): Claude keeps them with the rejected tool use.
          const feedback =
            (feedbackShown ? null : asString(record.userFeedback)?.trim()) || saidInRejection(text)
          if (feedback) {
            feedbackShown = true
            events.push({ type: "user", id: `${blockId}:feedback`, text: feedback, at })
          }
        }
      }
      return events
    },
  }
}

/** Text the user typed, not a message Claude Code made from a command or a reminder. */
function isTypedText(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0) return false
  if (trimmed.startsWith("[Request interrupted by user")) return false
  return !/^<(command-name|command-message|command-args|local-command-|bash-input|bash-stdout|bash-stderr|system-reminder|task-notification|user-memory-input)/.test(
    trimmed,
  )
}

/**
 * The user's words in a rejected tool use's result ("…To tell you how to
 * proceed, the user said:\n<words>"), for Claude Code versions that do not
 * write `userFeedback`.
 */
function saidInRejection(text: string): string | null {
  const match = /To tell you how to proceed, the user said:\n([\s\S]+)$/.exec(text)
  return match?.[1]?.trim() || null
}

/** A tool result's text: a string, or the text of its parts. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => {
      const block = asRecord(part)
      return asString(block?.type === "tool_reference" ? block.tool_name : block?.text) ?? ""
    })
    .filter((text) => text.length > 0)
    .join("\n")
}
