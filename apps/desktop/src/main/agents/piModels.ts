import { stripVTControlCharacters } from "node:util"
import { z } from "zod"

/** Ask Pi's CLI for the models available through its own login, without loading project extensions. */
export function piModelArgs(agentId: "pi" | "omp"): string[] {
  return agentId === "pi"
    ? ["--no-extensions", "--list-models"]
    : ["models", "--no-extensions", "--json"]
}

/** Both the picker and setup status read the same CLI catalog. */
export function parsePiModels(
  agentId: "pi" | "omp",
  stdout: string,
): { id: string; label: string }[] {
  if (agentId === "omp") {
    const { models } = z
      .object({ models: z.array(z.object({ selector: z.string() })) })
      .parse(JSON.parse(stdout))
    return models.map(({ selector }) => ({ id: selector, label: selector }))
  }
  // Pi prints a table. The provider prefix distinguishes identical model ids across accounts.
  const lines = stripVTControlCharacters(stdout).split("\n")
  const header = lines.findIndex((line) => /^provider\s+model\s+context\b/.test(line))
  if (header < 0) return []
  return lines.slice(header + 1).flatMap((line) => {
    const [provider, model, context] = line.trim().split(/\s+/)
    if (!provider || !model || !context || !/^\d/.test(context)) return []
    const id = `${provider}/${model}`
    return [{ id, label: id }]
  })
}
