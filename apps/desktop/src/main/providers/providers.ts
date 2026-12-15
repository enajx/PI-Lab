import { type PiLabDatabase, serviceCredentials } from "@pi-lab/local-db"
import { PROVIDER_PRESETS } from "@pi-lab/shared"
import { eq, like } from "drizzle-orm"
import type { CredentialCipher } from "../setup/credentials"
import type { HttpFetch } from "../trpc/context"

/**
 * Model provider keys and model lists, shared by every agent that can run on
 * another provider's model (OpenCode first). Keys are stored encrypted in
 * `service_credentials` as `provider:<preset id>`, so the server's secret
 * handling (Keychain protection, re-encryption of older formats) covers them.
 * Keys never leave the server: the renderer sees only which providers have one.
 */

const PREFIX = "provider:"

/** Encrypt and save (or replace) the key for one provider. */
export function saveProviderKey(
  db: PiLabDatabase,
  cipher: CredentialCipher,
  providerId: string,
  apiKey: string,
): void {
  const encryptedValue = cipher.encrypt(apiKey)
  const updatedAt = Date.now()
  db.insert(serviceCredentials)
    .values({ service: `${PREFIX}${providerId}`, encryptedValue, updatedAt })
    .onConflictDoUpdate({
      target: serviceCredentials.service,
      set: { encryptedValue, updatedAt },
    })
    .run()
}

/** The decrypted key for one provider, or null when none is saved. Server only. */
export function readProviderKey(
  db: PiLabDatabase,
  cipher: CredentialCipher,
  providerId: string,
): string | null {
  const row = db
    .select({ encryptedValue: serviceCredentials.encryptedValue })
    .from(serviceCredentials)
    .where(eq(serviceCredentials.service, `${PREFIX}${providerId}`))
    .get()
  return row ? cipher.decrypt(row.encryptedValue) : null
}

/** For each preset: whether a key is saved (presence only, never the key). */
export function savedProviderKeys(db: PiLabDatabase): Record<string, boolean> {
  const saved = new Set(
    db
      .select({ service: serviceCredentials.service })
      .from(serviceCredentials)
      .where(like(serviceCredentials.service, `${PREFIX}%`))
      .all()
      .map((row) => row.service.slice(PREFIX.length)),
  )
  return Object.fromEntries(PROVIDER_PRESETS.map((preset) => [preset.id, saved.has(preset.id)]))
}

/** Longest wait for a provider's model list. */
const MODELS_TIMEOUT_MS = 15_000

/**
 * The provider's model ids, from its OpenAI-style `GET <address>/models`
 * (`{ data: [{ id }] }`), sorted. The key, when there is one, goes in the
 * Authorization header. Throws with the provider's status or the reason when
 * the list cannot be read, so the screen can say why and the user can type
 * the model instead.
 */
export async function fetchProviderModels(
  httpFetch: HttpFetch,
  baseUrl: string,
  apiKey: string | null,
): Promise<string[]> {
  const url = `${baseUrl.replace(/\/+$/, "")}/models`
  const response = await httpFetch(url, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status} ${response.statusText}`.trim())
  }
  const body: unknown = await response.json()
  const data =
    body !== null && typeof body === "object" && Array.isArray((body as { data?: unknown }).data)
      ? ((body as { data: unknown[] }).data as unknown[])
      : null
  if (data === null) throw new Error(`${url} did not return a model list ({"data": [...]})`)
  const ids = data.flatMap((entry) =>
    entry !== null &&
    typeof entry === "object" &&
    typeof (entry as { id?: unknown }).id === "string"
      ? [(entry as { id: string }).id]
      : [],
  )
  return [...new Set(ids)].sort((left, right) => left.localeCompare(right))
}
