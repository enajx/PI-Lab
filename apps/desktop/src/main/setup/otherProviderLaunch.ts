import type { AgentSettings, PiLabDatabase } from "@pi-lab/local-db"
import {
  getProviderPreset,
  isPiAgent,
  OTHER_PROVIDER_AGENT_IDS,
  PROVIDER_KEY_VARIABLE,
  providerAgentBaseUrl,
} from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { readChoiceKey } from "../providers/providers"
import type { CredentialCipher } from "./credentials"

/**
 * The variables an agent launch gets with the "Other provider"
 * sign-in choice (`authMethod: "other-provider"`): a provider from the shared
 * presets or Custom, its key saved in PI Lab, and a model.
 *
 * - Claude Code (checked with 2.1.332): `ANTHROPIC_BASE_URL` (the provider's
 *   Anthropic-style address), the key in `ANTHROPIC_AUTH_TOKEN` (sent as a
 *   bearer token), and the model in `ANTHROPIC_MODEL`, the opus / sonnet /
 *   haiku / fable aliases and `CLAUDE_CODE_SUBAGENT_MODEL`, so background
 *   tasks and subagents use the same provider's model.
 * - Codex (checked with 0.177): only the key, in `PI_LAB_PROVIDER_API_KEY`;
 *   the provider itself is passed with `-c` in argv (`buildLaunchArgv`).
 *
 * - Pi and Oh My Pi register the provider and model in a launch extension.
 *
 * A provider with no key (Local Ollama, Custom without a key) gets the
 * stand-in {@link NO_KEY}, since the agents need some token to start without
 * asking for a login. The key is only ever in the environment, never in argv
 * or a written config.
 */

/** Stand-in token for providers that take no key. */
export const NO_KEY = "pi-lab-no-key"

/** Claude Code's model variables, all set to the chosen model. */
const CLAUDE_MODEL_VARIABLES = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
] as const

function fail(message: string): never {
  throw new TRPCError({ code: "PRECONDITION_FAILED", message })
}

/** The variables to set for an "Other provider" launch; fails with a message when the choice cannot work. */
export function otherProviderLaunchVariables(
  db: PiLabDatabase,
  cipher: CredentialCipher,
  agent: { id: string; label: string },
  settings: AgentSettings["launchDefaults"][string] | undefined,
): Record<string, string> {
  if (!OTHER_PROVIDER_AGENT_IDS.includes(agent.id)) {
    fail(`${agent.label} cannot use Other provider.`)
  }
  const where = "Pick one in Settings → Agents & worktrees."
  const preset = settings?.provider ? getProviderPreset(settings.provider) : undefined
  if (!preset)
    fail(`${agent.label} is set to use Other provider, but no provider is picked. ${where}`)
  const baseUrl = providerAgentBaseUrl(agent.id, preset.id, settings?.providerUrl)
  if (baseUrl === null) {
    fail(
      preset.id === "custom"
        ? `${agent.label} is set to use a Custom provider, but its address is empty. Enter it in Settings → Agents & worktrees.`
        : `${preset.label} does not work with ${agent.label}. ${where}`,
    )
  }
  const model = settings?.model?.trim() ?? ""
  if (!model) {
    fail(
      `${agent.label} is set to use ${preset.label}, but no model is set. Pick a model in Settings → Agents & worktrees.`,
    )
  }
  const key = readChoiceKey(db, cipher, settings ?? {})
  if (key === null && preset.needsKey) {
    fail(
      `${agent.label} is set to use ${preset.label}, but no key is saved for ${preset.label}. Add one in Settings → Agents & worktrees.`,
    )
  }
  const token = key ?? NO_KEY
  if (isPiAgent(agent.id)) {
    return {
      PI_LAB_PROVIDER_URL: baseUrl,
      PI_LAB_PROVIDER_MODEL: model,
      [PROVIDER_KEY_VARIABLE]: token,
    }
  }
  if (agent.id === "codex") return { [PROVIDER_KEY_VARIABLE]: token }
  return {
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: token,
    ...Object.fromEntries(CLAUDE_MODEL_VARIABLES.map((name) => [name, model])),
  }
}
