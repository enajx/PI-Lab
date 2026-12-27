import { expect, test } from "vitest"
import { isReactionEmoji } from "../../shared/chatReactions"

test("a reaction accepts one emoji including flags, keycaps and skin tones", () => {
  for (const emoji of ["👀", "🫣", "🇳🇴", "🧑🏿‍💻", "1️⃣", "❤️", "❤", "🤷‍♀️"])
    expect(isReactionEmoji(emoji), emoji).toBe(true)
  for (const other of ["", "1", "x", "no", "✨✨", "✅ yes", "🏳️‍", null, 1])
    expect(isReactionEmoji(other)).toBe(false)
})
