import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { AgentSettings, PiLabDatabase } from "@pi-lab/local-db"
import { getProviderPreset, providerBaseUrl } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { OPENCODE_PLUGIN_SOURCE } from "../chat/opencodePlugin"
import { readProviderKey } from "../providers/providers"
import type { CredentialCipher } from "./credentials"

/**
 * What PI Lab puts in an OpenCode launch's environment (checked with OpenCode
 * 2.5.1). OpenCode reads inline config from `OPENCODE_CONFIG_CONTENT`; it is
 * applied over the user's global and project config files, which PI Lab never
 * changes. With `--standalone` (catalog `defaultArgs`) the OpenCode server is
 * a child of this launch, so it sees this environment.
 *
 * - Always: PI Lab's state plugin (`plugins`), a folder in PI Lab's data folder.
 * - "api-key" (a provider and key saved in PI Lab): the provider's address,
 *   the model, and `apiKey: "{env:PI_LAB_PROVIDER_API_KEY}"`; the key itself
 *   is only in `PI_LAB_PROVIDER_API_KEY`. Presets use OpenCode's own provider
 *   (openrouter, deepseek, zai, moonshotai, ollama); Custom is an
 *   OpenAI-compatible provider named `pi-lab-custom`.
 * - "subscription" (OpenCode's own login) and "shell-key": no key from PI Lab,
 *   and the model only when one is set (as `provider/model`).
 */

/** The variable that holds the provider key. Its name, never its value, is in the config. */
export const PROVIDER_KEY_VARIABLE = "PI_LAB_PROVIDER_API_KEY"

/** OpenCode's provider id for each preset. */
const OPENCODE_PROVIDER_IDS: Readonly<Record<string, string>> = {
  openrouter: "openrouter",
  deepseek: "deepseek",
  zai: "zai",
  kimi: "moonshotai",
  ollama: "ollama",
  custom: "pi-lab-custom",
}

/** Write PI Lab's OpenCode plugin (a folder with `index.js`) when it is missing or changed. */
export function ensureOpencodePlugin(userDataDir: string): string {
  const dir = join(userDataDir, "opencode-plugin")
  const file = join(dir, "index.js")
  if (!existsSync(file) || readFileSync(file, "utf8") !== OPENCODE_PLUGIN_SOURCE) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, OPENCODE_PLUGIN_SOURCE)
  }
  return dir
}

function fail(message: string): never {
  throw new TRPCError({ code: "PRECONDITION_FAILED", message })
}

/** The variables an OpenCode launch gets (the inline config, and with "api-key" the key). */
export function opencodeLaunchVariables(
  db: PiLabDatabase,
  cipher: CredentialCipher,
  settings: AgentSettings["launchDefaults"][string] | undefined,
  userDataDir: string,
): Record<string, string> {
  const plugins = [ensureOpencodePlugin(userDataDir)]
  const model = settings?.model?.trim() ?? ""
  if (settings?.authMethod !== "api-key") {
    const config = { plugins, ...(model ? { model } : {}) }
    return { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }
  }
  const preset = settings.provider ? getProviderPreset(settings.provider) : undefined
  if (!preset) {
    fail(
      "OpenCode is set to use a provider and key saved in PI Lab, but no provider is picked. Pick one in Settings → Agents & worktrees.",
    )
  }
  const baseUrl = providerBaseUrl(preset.id, settings.providerUrl)
  if (baseUrl === null) {
    fail(
      "OpenCode is set to use a Custom provider, but its address is empty. Enter it in Settings → Agents & worktrees.",
    )
  }
  if (!model) {
    fail(
      `OpenCode is set to use ${preset.label}, but no model is set. Pick a model in Settings → Agents & worktrees.`,
    )
  }
  const key = readProviderKey(db, cipher, preset.id)
  if (key === null && preset.needsKey) {
    fail(
      `OpenCode is set to use ${preset.label}, but no key is saved for ${preset.label}. Add one in Settings → Agents & worktrees.`,
    )
  }
  const providerId =
    OPENCODE_PROVIDER_IDS[preset.id] ?? fail(`No OpenCode provider for ${preset.label}.`)
  const provider = {
    ...(preset.id === "custom"
      ? { name: "Custom (PI Lab)", package: "@opencode/ai/providers/openai-compatible" }
      : {}),
    settings: {
      baseURL: baseUrl,
      ...(key !== null ? { apiKey: `{env:${PROVIDER_KEY_VARIABLE}}` } : {}),
    },
    // A typed model that is not in OpenCode's catalog still resolves.
    models: { [model]: {} },
  }
  const config = { plugins, model: `${providerId}/${model}`, providers: { [providerId]: provider } }
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    ...(key !== null ? { [PROVIDER_KEY_VARIABLE]: key } : {}),
  }
}
