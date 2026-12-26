import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import {
  asRecord,
  asString,
  createLineId,
  jsonObject,
  type TranscriptEvent,
  type TranscriptParser,
  timeOf,
} from "./events"

/** Pi and Oh My Pi store each project under sessions, with one timestamp_id.jsonl per chat. */
export function findPiTranscript(root: string, conversationId: string): string | null {
  if (!existsSync(root)) return null
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue
    const dir = join(root, project.name)
    const file = readdirSync(dir).find((name) => name.endsWith(`_${conversationId}.jsonl`))
    if (file) return join(dir, file)
  }
  return null
}

/** Only user-visible text, never images, instructions or provider metadata. */
function messageText(content: unknown): string {
  if (!Array.isArray(content)) return asString(content) ?? ""
  return content
    .map(asRecord)
    .flatMap((block) =>
      block?.type === "text" && typeof block.text === "string" ? [block.text] : [],
    )
    .join("\n")
}

/** Parse the version 3 JSONL messages used by both Pi and Oh My Pi. */
export function createPiTranscriptParser(): TranscriptParser {
  const lineId = createLineId()
  let title: string | null = null
  return {
    get title() {
      return title
    },
    parseLine(line) {
      const entry = jsonObject(line)
      if (entry?.type === "title") title = asString(entry.title)
      if (entry?.type === "session_info") title = asString(entry.name)
      if (entry?.type !== "message") return []
      const message = asRecord(entry.message)
      if (!message) return []
      const at = timeOf(
        entry.timestamp,
        typeof message.timestamp === "number" ? message.timestamp : 0,
      )
      const id = asString(entry.id) ?? lineId(line)
      const content = message.content
      if (message.role === "user") {
        const text = messageText(content)
        return text ? [{ type: "user", id, text, at }] : []
      }
      if (message.role === "toolResult" && typeof message.toolCallId === "string") {
        return [
          {
            type: "tool-result",
            id: message.toolCallId,
            text: messageText(content),
            failed: message.isError === true,
            at,
          },
        ]
      }
      if (message.role !== "assistant") return []
      const events: TranscriptEvent[] = []
      const blocks = Array.isArray(content) ? content : [{ type: "text", text: content }]
      for (const [index, block] of blocks.map(asRecord).entries()) {
        const partId = `${id}:${index}`
        if (block?.type === "text" && typeof block.text === "string" && block.text)
          events.push({ type: "assistant", id: partId, text: block.text, at })
        if (block?.type === "thinking" && typeof block.thinking === "string" && block.thinking)
          events.push({ type: "thinking", id: partId, text: block.thinking, at })
        if (
          block?.type === "toolCall" &&
          typeof block.id === "string" &&
          typeof block.name === "string"
        )
          events.push({
            type: "tool-call",
            id: block.id,
            name: block.name,
            input: block.arguments,
            at,
          })
      }
      if (message.stopReason && message.stopReason !== "toolUse")
        events.push({ type: "turn-end", at })
      return events
    },
  }
}
