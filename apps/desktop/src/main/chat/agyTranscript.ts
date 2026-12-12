import { asString, jsonObject, type TranscriptEvent, type TranscriptParser, timeOf } from "./events"

/**
 * agy's (Antigravity CLI) transcript,
 * `<agy home>/antigravity-cli/brain/<conversation id>/.system_generated/logs/transcript.jsonl`
 * (format from Orca's decoder, `transcript-line-decoders-antigravity.ts`,
 * 2026-12-12). Each line is a step `{step_index, source, type, content,
 * created_at}`. Only the words of the conversation are shown: the user's
 * request (source `USER_EXPLICIT` or `USER`, type `USER_INPUT` or `REQUEST`,
 * inside `<USER_REQUEST>` tags) and the model's reply (source `MODEL`, type
 * `PLANNER_RESPONSE`). Tool steps carry no content, so agy chats have no work
 * lines.
 */
export function createAgyTranscriptParser(): TranscriptParser {
  return {
    parseLine(line: string): TranscriptEvent[] {
      const record = jsonObject(line)
      if (record === null) return []
      const step =
        typeof record.step_index === "number" ? String(record.step_index) : record.step_index
      if (typeof step !== "string" || !/^\d+$/.test(step)) return []
      const at = stepTime(record.created_at)
      const content = asString(record.content) ?? ""
      const id = `step:${step}`
      if (
        (record.source === "USER_EXPLICIT" || record.source === "USER") &&
        (record.type === "USER_INPUT" || record.type === "REQUEST")
      ) {
        const text = userRequest(content)
        return text ? [{ type: "user", id, text, at }] : []
      }
      if (record.source === "MODEL" && record.type === "PLANNER_RESPONSE" && content.trim()) {
        return [{ type: "assistant", id, text: content, at }]
      }
      return []
    },
  }
}

/** Epoch ms of a step time: an ISO string, or a number in seconds or milliseconds. */
function stepTime(value: unknown): number {
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value
  return timeOf(value, Date.now())
}

/** The text inside `<USER_REQUEST>` tags, else the whole content. */
function userRequest(content: string): string {
  const start = content.indexOf("<USER_REQUEST>")
  const end = content.lastIndexOf("</USER_REQUEST>")
  const text =
    start >= 0 && end > start ? content.slice(start + "<USER_REQUEST>".length, end) : content
  return text.replace(/\r\n?/g, "\n").trim()
}
