/**
 * Model providers an agent can use with a key saved in PI Lab, for people who
 * buy API credits instead of a subscription. Shared by every agent that can
 * run on another provider's model: OpenCode, and Pi, Oh My Pi, Claude Code and Codex through
 * their "Other provider" sign-in choice. Each preset has the provider's
 * OpenAI-style address (the PI Lab server reads the model list from
 * `<address>/models`) and, when the provider documents one, its Anthropic-style
 * address for Claude Code. "custom" takes the address the user enters.
 */

export interface ProviderPreset {
  /** Stable id, saved in an agent's launch defaults (`provider`). */
  id: string
  label: string
  /** OpenAI-style API address, or null for "custom" (the user enters it). */
  baseUrl: string | null
  /** False for providers that take no key (a local Ollama). */
  needsKey: boolean
  /**
   * Anthropic-style address for Claude Code (`ANTHROPIC_BASE_URL`), or null
   * when the provider documents none (then it is not offered for Claude Code).
   */
  anthropicBaseUrl: string | null
  /**
   * True when the provider answers the OpenAI Responses API at
   * `<baseUrl>/responses`, the only API Codex uses for a custom model provider
   * (checked with Codex 0.177). Not offered for Codex otherwise.
   */
  responsesApi: boolean
}

// Anthropic-style addresses and Responses API support from each provider's
// docs (2026-12-15): openrouter.ai/docs (Claude Code integration, Responses
// API), api-docs.deepseek.com (Anthropic API, Codex), docs.z.ai (Claude Code;
// its Responses API is only on the Coding Plan address, not this one),
// platform.kimi.ai (Claude Code, Responses API), docs.ollama.com (Claude Code,
// Codex).
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    needsKey: true,
    anthropicBaseUrl: "https://openrouter.ai/api",
    responsesApi: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    needsKey: true,
    anthropicBaseUrl: "https://api.deepseek.com/anthropic",
    responsesApi: true,
  },
  {
    id: "zai",
    label: "GLM / Z.ai",
    baseUrl: "https://api.z.ai/api/paas/v4",
    needsKey: true,
    anthropicBaseUrl: "https://api.z.ai/api/anthropic",
    responsesApi: false,
  },
  {
    id: "kimi",
    label: "Kimi (Moonshot)",
    baseUrl: "https://api.moonshot.ai/v1",
    needsKey: true,
    anthropicBaseUrl: "https://api.moonshot.ai/anthropic",
    responsesApi: true,
  },
  {
    id: "ollama",
    label: "Local (Ollama)",
    baseUrl: "http://localhost:11434/v1",
    needsKey: false,
    anthropicBaseUrl: "http://localhost:11434",
    responsesApi: true,
  },
  {
    id: "custom",
    label: "Custom",
    baseUrl: null,
    needsKey: false,
    anthropicBaseUrl: null,
    responsesApi: false,
  },
] as const

export function getProviderPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((preset) => preset.id === id)
}

/** The address the user entered for "custom": trimmed, without a trailing slash; null when empty. */
export function customProviderUrl(customUrl: string | undefined): string | null {
  const url = (customUrl ?? "").trim().replace(/\/+$/, "")
  return url.length > 0 ? url : null
}

/**
 * The provider's API address: the preset's, or for "custom" the address the
 * user entered (trimmed, without a trailing slash). Null when there is none.
 */
export function providerBaseUrl(id: string, customUrl: string | undefined): string | null {
  const preset = getProviderPreset(id)
  if (!preset) return null
  if (preset.id === "custom") return customProviderUrl(customUrl)
  return preset.baseUrl
}

/** Agents with an "Other provider" sign-in choice (`authMethod: "other-provider"`). */
export const OTHER_PROVIDER_AGENT_IDS: readonly string[] = ["claude-code", "codex", "pi", "omp"]

/**
 * The presets an agent can use: Claude Code needs an Anthropic-style address,
 * Codex the Responses API; Pi, Oh My Pi and OpenCode take them all. Custom is always offered
 * (the user enters an address of the right style).
 */
export function providerPresetsFor(agentId: string): readonly ProviderPreset[] {
  return PROVIDER_PRESETS.filter(
    (preset) =>
      preset.id === "custom" ||
      (agentId === "claude-code"
        ? preset.anthropicBaseUrl !== null
        : agentId === "codex"
          ? preset.responsesApi
          : true),
  )
}

/**
 * The address an agent sends requests to: for Claude Code the Anthropic-style
 * one, for other agents the OpenAI-style one; for "custom" the address entered.
 * Null when there is none or the preset does not work with the agent.
 */
export function providerAgentBaseUrl(
  agentId: string,
  id: string,
  customUrl: string | undefined,
): string | null {
  if (!providerPresetsFor(agentId).some((preset) => preset.id === id)) return null
  if (id === "custom") return customProviderUrl(customUrl)
  if (agentId === "claude-code") return getProviderPreset(id)?.anthropicBaseUrl ?? null
  return providerBaseUrl(id, customUrl)
}

/**
 * Where a provider's key is saved: the preset id, or for "custom" the id with
 * the address, so a key is only ever sent to the address it was saved for.
 * Null for "custom" with no address.
 */
export function providerKeyId(id: string, customUrl: string | undefined): string | null {
  if (id !== "custom") return id
  const url = customProviderUrl(customUrl)
  return url === null ? null : `custom:${url}`
}

/** An agent's saved provider choice (its launch defaults). */
export interface ProviderChoice {
  provider?: string
  providerUrl?: string
  model?: string
}

/**
 * True when a launch of the agent can use the choice: a provider the agent
 * can use, with an address, a model, and a saved key when the provider needs one.
 */
export function providerChoiceReady(
  agentId: string,
  choice: ProviderChoice,
  keySaved: boolean,
): boolean {
  const preset = choice.provider ? getProviderPreset(choice.provider) : undefined
  if (!preset) return false
  if (providerAgentBaseUrl(agentId, preset.id, choice.providerUrl) === null) return false
  if (!choice.model?.trim()) return false
  return keySaved || !preset.needsKey
}

/**
 * The variable that holds a provider key PI Lab passes to an agent (OpenCode's
 * inline config and Codex's `env_key` name it; its value is only in the environment).
 */
export const PROVIDER_KEY_VARIABLE = "PI_LAB_PROVIDER_API_KEY"

/**
 * Codex's `-c` overrides for "Other provider": a custom model provider
 * `pi-lab` at the provider's OpenAI-style address that reads its key from
 * {@link PROVIDER_KEY_VARIABLE}, made the session's provider. Empty when the
 * choice has no address Codex can use (the launch then fails on the server
 * with a message). Codex uses the Responses API (`<address>/responses`).
 */
export function codexProviderArgs(choice: ProviderChoice): string[] {
  const preset = choice.provider ? getProviderPreset(choice.provider) : undefined
  const baseUrl = preset ? providerAgentBaseUrl("codex", preset.id, choice.providerUrl) : null
  if (!preset || baseUrl === null) return []
  // JSON strings are valid TOML basic strings.
  const provider = `{ name = ${JSON.stringify(`${preset.label} (PI Lab)`)}, base_url = ${JSON.stringify(baseUrl)}, env_key = ${JSON.stringify(PROVIDER_KEY_VARIABLE)} }`
  return ["-c", `model_providers.pi-lab=${provider}`, "-c", 'model_provider="pi-lab"']
}
