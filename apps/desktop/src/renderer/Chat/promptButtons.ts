import type { ChatPrompt, MenuAction } from "../../shared/clientApi"

/**
 * One answer button of a prompt. `action` is sent with `terminal.chooseOption`
 * for the menu on the agent's screen; `needsText` asks for typed text first
 * (an option such as "Tell Claude what to change").
 */
export interface PromptButton {
  label: string
  option: string
  primary: boolean
  needsText: boolean
}

const ALWAYS = /don't ask again|always|for this (?:session|conversation)|in the future/i

/**
 * The buttons of a prompt card or bar, from the agent's own menu options:
 * a permission gets Allow, Always and Deny; a plan gets Approve and Keep
 * planning; any other option keeps its own label, so every choice the agent
 * offers stays reachable.
 */
export function promptButtons(prompt: ChatPrompt): PromptButton[] {
  const options = prompt.menu.options
  const named = new Map<string, string>()
  const yes = options.filter((option) => /^yes\b/i.test(option.label))
  const no = options.find(
    (option) =>
      /^no\b/i.test(option.label) ||
      /keep planning|stay in plan|tell \w+ what to change/i.test(option.label),
  )
  if (prompt.kind === "permission") {
    const allow = yes.find((option) => !ALWAYS.test(option.label)) ?? yes[0]
    const always = yes.find((option) => option !== allow && ALWAYS.test(option.label))
    if (allow) named.set(allow.key, "Allow")
    if (always) named.set(always.key, "Always")
    if (no) named.set(no.key, "Deny")
  } else if (prompt.kind === "plan") {
    if (yes[0]) named.set(yes[0].key, "Approve")
    if (no) named.set(no.key, "Keep planning")
  }
  const buttons = options.map(
    (option): PromptButton => ({
      label: named.get(option.key) ?? option.label,
      option: option.key,
      primary: named.has(option.key),
      needsText: option.freeText,
    }),
  )
  // The named answers first, in the order Allow / Always / Deny (Approve / Keep planning).
  return [...buttons.filter((button) => button.primary), ...buttons.filter((b) => !b.primary)]
}

/** The action that answers with `button` (typed `text` for an option that takes it). */
export function buttonAction(button: PromptButton, text: string | null): MenuAction {
  return button.needsText && text !== null
    ? { kind: "text", option: button.option, text }
    : { kind: "choose", option: button.option }
}

/** "2m 14s", "45s", "1h 3m": the length of the agent's work. */
export function workDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`
  return `${seconds}s`
}
