type ModelOption = { id: string; label: string }

/** Filter native model menus only. Keep aliases, custom IDs and unversioned names. */
export function currentModels<T extends ModelOption>(agentId: string, models: T[]): T[] {
  if (agentId === "gemini") {
    const claude = /\b(?:claude|opus|sonnet|haiku|fable)\b/i
    return models.filter(({ id, label }) => !claude.test(id) && !claude.test(label))
  }
  if (agentId !== "claude-code" && agentId !== "codex") return models

  // The CLI may give an alias (e.g. "opus") with the version only in its display name.
  const codex = agentId === "codex"
  const version = codex
    ? /\bgpt[- ]?(\d{1,2})\b/i
    : /\b(?:claude|opus|sonnet|haiku|fable)[- ](\d{1,2})\b/i
  const majors = models.map(({ id, label }) =>
    Number((version.exec(id) ?? version.exec(label))?.[1] ?? 0),
  )
  const latest = Math.max(codex ? 6 : 5, ...majors)
  return models.filter((_, i) => !majors[i] || majors[i] === latest)
}
