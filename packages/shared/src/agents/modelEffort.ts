/** Effort names from lowest to highest. */
const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
/** These are also used in model names, such as gpt-5.1-codex-max. */
const ALSO_NAMES = ["max", "ultra"]
const SUFFIX = new RegExp(`^(.+?)(?:[\\s_:-]+\\(?|\\()(${LEVELS.join("|")})\\)?$`, "i")

type ModelOption = { id: string; label: string; description?: string }
/** One model. `efforts` holds the original model id for each level, or is empty. */
export type ModelGroup = ModelOption & { efforts: { level: string; id: string }[] }

/** Split "Neon (High)" or "neon-high" into its base name and effort. */
function splitEffort(name: string): { base: string; level: string } | null {
  const [, base, level] = SUFFIX.exec(name) ?? []
  return base && level ? { base, level: level.toLowerCase() } : null
}

/**
 * Some catalogs list a model once per effort. Turn those entries into one model
 * with its levels, in the order the catalog first names each model.
 */
export function groupModels(models: readonly ModelOption[]): ModelGroup[] {
  const entries = models.map((model) => {
    const { id, label } = model
    const byId = splitEffort(id)
    const byLabel = splitEffort(label)
    return {
      model,
      key: (byId ?? byLabel)?.base ?? id,
      level: (byId ?? byLabel)?.level,
      base: byLabel?.base ?? label,
    }
  })
  const groups = new Map<string, ModelGroup>()
  for (const { model, key, base } of entries) {
    const members = entries.filter((entry) => entry.key === key)
    const levels = new Set(members.map((entry) => entry.level))
    const split =
      levels.size === members.length &&
      !levels.has(undefined) &&
      members.some(({ level }) => level && !ALSO_NAMES.includes(level))
    if (!split) groups.set(model.id, { ...model, efforts: [] })
    else if (!groups.has(key))
      groups.set(key, {
        id: model.id,
        label: base,
        efforts: members
          .flatMap(({ level, model }) => (level ? [{ level, id: model.id }] : []))
          .sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level)),
      })
  }
  return [...groups.values()]
}

/** Find the model that an original id belongs to. */
export function findModel(groups: readonly ModelGroup[], id: string): ModelGroup | undefined {
  return groups.find((group) => group.id === id || group.efforts.some((e) => e.id === id))
}

/** The original id for a model at this effort, or at medium when it lacks that level. */
export function modelAtEffort(group: ModelGroup, effort: string | null): string {
  const { efforts } = group
  const at = (level: string | null) => efforts.find((e) => e.level === level)
  return (at(effort) ?? at("medium") ?? efforts[0])?.id ?? group.id
}

/** True when the model id already sets the effort, so no other effort may be sent. */
export function modelSetsEffort(agentId: string, model: string): boolean {
  const level = splitEffort(model)?.level
  return level !== undefined && (agentId === "gemini" || !ALSO_NAMES.includes(level))
}
