type ModelOption = { id: string; label: string }

/** Keep aliases and unversioned options. Some CLIs report the version only in the display name. */
function latestGeneration<T extends ModelOption>(
  models: T[],
  version: RegExp,
  minimum: number,
): T[] {
  const majors = models.map(({ id, label }) =>
    Number((version.exec(id) ?? version.exec(label))?.[1] ?? 0),
  )
  const latest = Math.max(minimum, ...majors)
  return models.filter((_, i) => !majors[i] || majors[i] === latest)
}

/** Only native catalogs have a shared version scheme. Keep third-party and local models intact. */
export function currentModels<T extends ModelOption>(agentId: string, models: T[]): T[] {
  switch (agentId) {
    case "claude-code":
      return latestGeneration(models, /\b(?:claude|opus|sonnet|haiku|fable)[- ](\d{1,2})\b/i, 5)
    case "codex":
      return latestGeneration(models, /\bgpt[- ]?(\d{1,2})\b/i, 6)
    case "gemini": {
      const claude = /\b(?:claude|opus|sonnet|haiku|fable)\b/i
      const native = models.filter(({ id, label }) => !claude.test(id) && !claude.test(label))
      return latestGeneration(native, /\bgemini[- ]?(\d{1,2})\b/i, 0)
    }
    default:
      return models
  }
}
