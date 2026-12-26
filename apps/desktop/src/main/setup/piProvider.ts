import { randomUUID } from "node:crypto"
import { rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { PROVIDER_KEY_VARIABLE } from "@pi-lab/shared"

/**
 * Register the selected model for this launch only. Pi resolves "$NAME" as
 * an environment variable and Oh My Pi resolves "NAME". Neither the key nor
 * the user's address or model goes into the extension file.
 */
export async function piProviderExtension(userDataDir: string, id: "pi" | "omp"): Promise<string> {
  const path = join(userDataDir, `${id}-provider.mjs`)
  const variable = id === "pi" ? `$${PROVIDER_KEY_VARIABLE}` : PROVIDER_KEY_VARIABLE
  const source = `export default function (pi) {
  const id = process.env.PI_LAB_PROVIDER_MODEL
  pi.registerProvider("pi-lab", {
    name: "PI Lab",
    baseUrl: process.env.PI_LAB_PROVIDER_URL,
    apiKey: "${variable}",
    api: "openai-completions",
    models: [{
      id,
      name: id,
      reasoning: false,
      input: ["text"],
      supportsTools: true,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 65536,
      maxTokens: 8192,
    }],
  })
}
`
  // Concurrent launches must never see a partially written module.
  const temp = `${path}.${randomUUID()}`
  await writeFile(temp, source, { mode: 0o600 })
  await rename(temp, path)
  return path
}
