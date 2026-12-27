import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"

export const defaultReactionShortcuts = DEFAULT_EDITOR_SETTINGS.chatReactionShortcuts
export const reactionDescription =
  "Optionally react to the user's latest message with any single emoji."

// Unicode's emoji sequences include flags, skin tones, keycaps and joined families.
// biome-ignore lint/complexity/useRegexLiterals: Both runtimes support the v flag, but the ES2022 build target rejects it on literals.
const emojiPattern = new RegExp("^\\p{RGI_Emoji}$", "v")

/** Also accept text-presentation symbols such as a heart without the variation selector. */
export function isReactionEmoji(value: unknown): value is string {
  return (
    typeof value === "string" && (emojiPattern.test(value) || emojiPattern.test(`${value}\uFE0F`))
  )
}
