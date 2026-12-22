import { gunzipSync } from "node:zlib"
import type Database from "better-sqlite3"

// The unit separator tells unicode61 to start a new token. Unlike a space,
// it can be taken back out of a snippet without changing real word breaks.
const separator = "\u001f"

/** Match even a single Han character or kana within a sentence without spaces. */
function searchable(text: string): string {
  return text.replace(
    /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]/gu,
    `${separator}$&${separator}`,
  )
}

/** Use the same command for Codex event matching, display and search. Other programs also use -c. */
export function chatCommandLine(command: readonly unknown[]): string {
  const [program, flag, script] = command
  if (
    command.length === 3 &&
    typeof program === "string" &&
    /(?:^|[\\/])(?:bash|dash|fish|ksh|sh|zsh)(?:\.exe)?$/.test(program) &&
    (flag === "-lc" || flag === "-c") &&
    typeof script === "string"
  )
    return script
  return command.filter((part) => typeof part === "string").join(" ")
}

/** Only the command itself is searchable. A tool can have other inputs, such as file contents. */
function commandText(name: string | null, bytes: Buffer): string {
  const input: unknown = JSON.parse(gunzipSync(bytes).toString())
  if (
    typeof input === "string" &&
    /^(bash|shell|shell_command|exec_command|run_command)$/i.test(name ?? "")
  )
    return input
  if (!input || typeof input !== "object") return ""
  const command = "command" in input ? input.command : "cmd" in input ? input.cmd : null
  if (Array.isArray(command)) return chatCommandLine(command)
  return typeof command === "string" ? command : ""
}

/** Used by the journal's backfill and triggers, and by FTS when returning a snippet. */
export function registerChatSearch(sqlite: Database.Database): void {
  sqlite.function(
    "chat_search_text",
    { deterministic: true },
    (kind: string, text: string | null, name: string | null, input: Buffer | null) => {
      if (kind === "user" || kind === "assistant") return searchable(text ?? "")
      if (kind === "tool-call" && input) return searchable(commandText(name, input))
      return ""
    },
  )
}

/** Require each word in the same item. Keep adjacent characters together and quote FTS syntax. */
export function chatSearchQuery(text: string): string {
  return text
    .split(/\s+/u)
    .filter((term) => /[\p{L}\p{N}]/u.test(term))
    .map((term) => `"${searchable(term).replaceAll('"', '""')}"`)
    .join(" AND ")
}

/** A single token can be a very long string. Keep the first match (marked by char(30)) in view. */
export function chatSearchSnippet(text: string): string {
  const marked = text.replaceAll(separator, "").replace(/\s+/g, " ").trim()
  const line = marked.replaceAll("\u001e", "")
  if (line.length <= 512) return line
  const start = Math.max(0, marked.indexOf("\u001e") - 100)
  const end = start + 510
  return (start ? "…" : "") + line.slice(start, end) + (end < line.length ? "…" : "")
}
