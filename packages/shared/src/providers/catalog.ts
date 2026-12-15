/**
 * Model providers an agent can use with a key saved in PI Lab, for people who
 * buy API credits instead of a subscription. Shared by every agent that can
 * run on another provider's model (OpenCode first). Each preset has the
 * provider's OpenAI-style address: the PI Lab server reads the model list
 * from `<address>/models`. "custom" takes the address the user enters.
 */

export interface ProviderPreset {
  /** Stable id, saved in an agent's launch defaults (`provider`). */
  id: string
  label: string
  /** OpenAI-style API address, or null for "custom" (the user enters it). */
  baseUrl: string | null
  /** False for providers that take no key (a local Ollama). */
  needsKey: boolean
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    needsKey: true,
  },
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com", needsKey: true },
  { id: "zai", label: "GLM / Z.ai", baseUrl: "https://api.z.ai/api/paas/v4", needsKey: true },
  { id: "kimi", label: "Kimi (Moonshot)", baseUrl: "https://api.moonshot.ai/v1", needsKey: true },
  { id: "ollama", label: "Local (Ollama)", baseUrl: "http://localhost:11434/v1", needsKey: false },
  { id: "custom", label: "Custom", baseUrl: null, needsKey: false },
] as const

export function getProviderPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((preset) => preset.id === id)
}

/**
 * The provider's API address: the preset's, or for "custom" the address the
 * user entered (trimmed, without a trailing slash). Null when there is none.
 */
export function providerBaseUrl(id: string, customUrl: string | undefined): string | null {
  const preset = getProviderPreset(id)
  if (!preset) return null
  if (preset.baseUrl !== null) return preset.baseUrl
  const url = (customUrl ?? "").trim().replace(/\/+$/, "")
  return url.length > 0 ? url : null
}

/** An agent's saved provider choice (its launch defaults). */
export interface ProviderChoice {
  provider?: string
  providerUrl?: string
  model?: string
}

/**
 * True when a launch can use the choice: a known provider with an address, a
 * model, and a saved key when the provider needs one.
 */
export function providerChoiceReady(choice: ProviderChoice, keySaved: boolean): boolean {
  const preset = choice.provider ? getProviderPreset(choice.provider) : undefined
  if (!preset) return false
  if (providerBaseUrl(preset.id, choice.providerUrl) === null) return false
  if (!choice.model?.trim()) return false
  return keySaved || !preset.needsKey
}
