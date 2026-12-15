import { type PiLabDatabase, serviceCredentials } from "@pi-lab/local-db"
import { PROVIDER_PRESETS, type ProviderChoice, providerKeyId } from "@pi-lab/shared"
import { eq, like } from "drizzle-orm"
import type { CredentialCipher } from "../setup/credentials"
import type { HttpFetch } from "../trpc/context"

/**
 * Model provider keys and model lists, shared by every agent that can run on
 * another provider's model. Keys are stored encrypted in `service_credentials`
 * as `provider:<key id>` (`providerKeyId`: the preset id, or for Custom
 * `custom:<address>`, so a Custom key only goes to its address), so the server's secret
 * handling (Keychain protection, re-encryption of older formats) covers them.
 * Keys never leave the server: the renderer sees only which providers have one.
 */

const PREFIX = "provider:"

/** Encrypt and save (or replace) the key saved under one key id. */
export function saveProviderKey(
  db: PiLabDatabase,
  cipher: CredentialCipher,
  keyId: string,
  apiKey: string,
): void {
  const encryptedValue = cipher.encrypt(apiKey)
  const updatedAt = Date.now()
  db.insert(serviceCredentials)
    .values({ service: `${PREFIX}${keyId}`, encryptedValue, updatedAt })
    .onConflictDoUpdate({
      target: serviceCredentials.service,
      set: { encryptedValue, updatedAt },
    })
    .run()
}

/** Delete the key saved under one key id (nothing happens when there is none). */
export function removeProviderKey(db: PiLabDatabase, keyId: string): void {
  db.delete(serviceCredentials)
    .where(eq(serviceCredentials.service, `${PREFIX}${keyId}`))
    .run()
}

/** The decrypted key saved under one key id, or null when none is saved. Server only. */
export function readProviderKey(
  db: PiLabDatabase,
  cipher: CredentialCipher,
  keyId: string,
): string | null {
  const row = db
    .select({ encryptedValue: serviceCredentials.encryptedValue })
    .from(serviceCredentials)
    .where(eq(serviceCredentials.service, `${PREFIX}${keyId}`))
    .get()
  return row ? cipher.decrypt(row.encryptedValue) : null
}

/** The decrypted key for an agent's provider choice, or null when none is saved. Server only. */
export function readChoiceKey(
  db: PiLabDatabase,
  cipher: CredentialCipher,
  choice: ProviderChoice,
): string | null {
  const keyId = choice.provider ? providerKeyId(choice.provider, choice.providerUrl) : null
  return keyId === null ? null : readProviderKey(db, cipher, keyId)
}

/**
 * Whether a key is saved, by key id (presence only, never the key): every
 * preset id, plus `custom:<address>` for each Custom address with a key.
 */
export function savedProviderKeys(db: PiLabDatabase): Record<string, boolean> {
  const saved = db
    .select({ service: serviceCredentials.service })
    .from(serviceCredentials)
    .where(like(serviceCredentials.service, `${PREFIX}%`))
    .all()
    .map((row) => row.service.slice(PREFIX.length))
  return {
    ...Object.fromEntries(PROVIDER_PRESETS.map((preset) => [preset.id, false])),
    ...Object.fromEntries(saved.map((keyId) => [keyId, true])),
    // An unaddressed Custom key (saved before keys were tied to an address) is never used.
    custom: false,
  }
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

/** Whether a key is saved for an agent's provider choice (presence only). */
export function readChoiceKeySaved(db: PiLabDatabase, choice: ProviderChoice): boolean {
  const keyId = choice.provider ? providerKeyId(choice.provider, choice.providerUrl) : null
  return keyId !== null && (savedProviderKeys(db)[keyId] ?? false)
}
