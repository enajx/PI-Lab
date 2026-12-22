import { getAgent } from "@pi-lab/shared"
import type Database from "better-sqlite3"
import { storedChat } from "./savedChats"

/** Estimate one token per UTF-8 byte, capped at 24k or a tenth of the target window. */
export function handoffLimit(agentId: string, model: string | null): number {
  const name = model?.trim().toLowerCase().split("/").at(-1)?.split("#")[0]
  if (!name) {
    if (agentId === "claude-code") return 20_000
    if (agentId === "codex" || agentId === "gemini") return 24_000
  } else {
    if (/^gpt-4(?:-0613)?$/.test(name)) return 819
    if (name === "gpt-3.5-turbo") return 1_638
    if (/^gpt-(4o|4-turbo|5[.\d]*-chat|5\.3-codex-spark)(-|$)/.test(name)) return 12_800
    if (/^gpt-oss-(20|120)b$/.test(name)) return 13_107
    if (/^(gpt-4\.1|gpt-[56]|gemini-[23])([.-]|$)/.test(name)) return 24_000
    if (/^(claude-)?(3-|opus|sonnet|haiku|fable)/.test(name))
      return name.endsWith("[1m]") ? 24_000 : 20_000
  }
  // Custom providers may not publish a window. Assume 32k until we know the model.
  return 3_200
}

interface Message {
  position: number
  kind: "user" | "assistant"
  text: string
}

/** Move a byte cut past the rest of a UTF-8 character before decoding. */
function clip(text: string, size: number, end: boolean): string {
  if (Buffer.byteLength(text) <= size) return text
  const bytes = Buffer.from(text)
  let cut = end ? bytes.length - size : size
  while (((bytes[cut] ?? 0) & 0xc0) === 0x80) cut += end ? 1 : -1
  return end ? bytes.toString("utf8", cut) : bytes.toString("utf8", 0, cut)
}

/** Read only the newest text that may fit, plus the first request for a long chat. */
export function handoffExcerpt(
  db: Database.Database,
  chatId: string,
  agentId: string,
  model: string | null,
): { text: string; truncated: boolean; maxBytes: number } {
  const maxBytes = handoffLimit(agentId, model)
  const source = storedChat(db, chatId)?.agentId
  const label = (source && getAgent(source)?.label) ?? "Assistant"
  const prefix = (row: Message) => (row.kind === "user" ? "You: " : `${label}: `)
  const line = (row: Message) => prefix(row) + row.text
  const messages = `SELECT position,kind,text FROM chat_items WHERE chat_id=?
    AND kind IN ('user','assistant') AND trim(text, char(9,10,13,32))<>''`
  const newest: Message[] = []
  let used = 0
  for (const row of db
    .prepare<[string], Message>(`${messages} ORDER BY position DESC`)
    .iterate(chatId)) {
    used += Buffer.byteLength(line(row)) + (newest.length ? 2 : 0)
    newest.push(row)
    if (used > maxBytes) break
  }
  const last = newest[0]
  const oldest = newest.at(-1)
  if (!last || !oldest || used <= maxBytes)
    return { text: newest.reverse().map(line).join("\n\n"), truncated: false, maxBytes }

  const first =
    db
      .prepare<[string], Message>(`${messages} AND kind='user' ORDER BY position LIMIT 1`)
      .get(chatId) ?? oldest
  if (oldest.position < first.position) {
    const turns = newest.filter((row) => row.position >= first.position)
    return { text: turns.reverse().map(line).join("\n\n"), truncated: true, maxBytes }
  }
  const marker = "\n\n[Some text omitted]\n\n"
  const budget = maxBytes - Buffer.byteLength(marker)
  // Split two oversized messages evenly. Give either end the space the other doesn't use.
  const head = clip(
    line(first),
    Math.max(Math.floor(budget / 2), budget - Buffer.byteLength(line(last))),
    false,
  )
  let remaining = budget - Buffer.byteLength(head)
  const tail: string[] = []
  if (last.position === first.position) tail.push(clip(first.text, remaining, true))
  for (const row of newest) {
    if (row.position <= first.position) break
    const size = Buffer.byteLength(line(row))
    if (size > remaining) {
      if (!tail.length)
        tail.push(prefix(row) + clip(row.text, remaining - Buffer.byteLength(prefix(row)), true))
      break
    }
    tail.push(line(row))
    remaining -= size + 2
  }
  const text = head + marker + tail.reverse().join("\n\n")
  return { text, truncated: true, maxBytes }
}
