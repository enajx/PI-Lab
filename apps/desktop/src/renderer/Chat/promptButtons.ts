import type { ChatPrompt, MenuAction } from "../../shared/clientApi"

/**
 * One answer button of a prompt. `action` is sent with `terminal.chooseOption`
 * for the menu on the agent's screen; `needsText` asks for typed text first
 * (an option such as "Tell Claude what to change").
 */
export interface PromptButton {
  label: string
  /** The menu option it picks; empty for a cancel button. */
  option: string
  primary: boolean
  needsText: boolean
  /** Presses Escape instead of picking an option. */
  cancel: boolean
}

const ALWAYS = /don't ask again|always|for this (?:session|conversation)|in the future/i
/** Options that change the agent's mode (bypass, auto-accept): always shown in the agent's words. */
const MODE_CHANGE = /switch to|bypass|auto-accept|auto-approve|auto mode|\bmode\b/i

/**
 * The buttons of a prompt card or bar, from the agent's own menu options:
 * a permission gets Allow, Always and Deny; a plan's no option is Keep
 * planning; every other option keeps the agent's own words. An option that
 * changes the agent's mode (bypass permissions, auto-accept) is never renamed,
 * so the user sees what it does. The buttons keep the order of the agent's menu.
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
  const plain = yes.filter((option) => !MODE_CHANGE.test(option.label))
  if (prompt.kind === "permission") {
    const allow = plain.find((option) => !ALWAYS.test(option.label))
    const always = plain.find((option) => option !== allow && ALWAYS.test(option.label))
    if (allow) named.set(allow.key, "Allow")
    if (always) named.set(always.key, "Always")
    if (no) named.set(no.key, "Deny")
  } else if (prompt.kind === "plan") {
    // Approve options keep the agent's words: they say which mode the agent goes on in.
    // A no option that takes typed feedback (Claude's "Tell Claude what to
    // change") keeps its words too; Keep planning is then Escape.
    if (no && !no.freeText) named.set(no.key, "Keep planning")
  }
  // In the agent's own order, as the terminal shows them.
  const buttons = options.map(
    (option): PromptButton => ({
      label: named.get(option.key) ?? option.label,
      option: option.key,
      primary: named.has(option.key) || (prompt.kind === "plan" && yes.includes(option)),
      needsText: option.freeText,
      cancel: false,
    }),
  )
  if (prompt.kind === "plan" && no?.freeText) {
    buttons.push({
      label: "Keep planning",
      option: "",
      primary: true,
      needsText: false,
      cancel: true,
    })
  }
  return buttons
}

/** The action that answers with `button` (typed `text` for an option that takes it). */
export function buttonAction(button: PromptButton, text: string | null): MenuAction {
  if (button.cancel) return { kind: "cancel" }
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
