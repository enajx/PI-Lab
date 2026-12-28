/** Keep provider labels and custom ids intact. Format native model slugs only for display. */
export function modelLabel(label: string): string {
  const claude = /^claude-(opus|sonnet|haiku|fable)-(\d{1,2})-(\d{1,2})(?=-|$)/i
  const friendly = label
    .replace(claude, "$1 $2.$3")
    .replace(/^gpt-(\d+\.\d+)-(astra|sol)(?=-|$)/i, "$2 $1")
    .replace(/^gpt-(\d+)/i, "GPT $1")
    .replace(/^gemini-(\d+)/i, "Gemini $1")
  if (friendly === label) return label
  return friendly.replace(/-/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
}

/** Prefer the newest native version. The provider's order breaks ties. */
export function recentModel(
  agentId: string,
  models: readonly { id: string; label: string }[],
): string | null {
  if (!["claude-code", "codex", "gemini"].includes(agentId)) return null
  let best: string | null = null
  let version = 0
  for (const { id, label } of models) {
    if (!id || id === "default" || id === "auto") continue
    const text = `${modelLabel(id)} ${label}`
    const match =
      /\b(?:opus|sonnet|haiku|fable|gpt|astra|sol|gemini)[ -](\d{1,2})(?:\.(\d{1,2}))?\b/i.exec(
        text,
      )
    const rank = match ? Number(match[1]) * 100 + Number(match[2] ?? 0) : 0
    if (rank > version) {
      version = rank
      best = id
    }
  }
  return best
}
