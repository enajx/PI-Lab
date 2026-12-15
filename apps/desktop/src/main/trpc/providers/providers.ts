import { getProviderPreset, providerAgentBaseUrl, providerKeyId } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import {
  fetchProviderModels,
  readProviderKey,
  removeProviderKey,
  savedProviderKeys,
  saveProviderKey,
} from "../../providers/providers"
import { publicProcedure, router } from "../trpc"

const providerId = z
  .string()
  .refine((id) => getProviderPreset(id) !== undefined, "Unknown provider")

const providerUrl = z.string().max(2048).optional()

/** Where the key of a provider (and for Custom, its address) is saved; fails for Custom with no address. */
function keyIdOf(input: { providerId: string; providerUrl?: string | undefined }): string {
  const keyId = providerKeyId(input.providerId, input.providerUrl)
  if (keyId === null) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Enter the provider's address first." })
  }
  return keyId
}

/** Model providers (OpenRouter, DeepSeek, ...): saved keys and model lists. Keys never leave the server. */
export const providersRouter = router({
  /** Which key ids have a saved key (presence only): see `savedProviderKeys`. */
  keys: publicProcedure.query(({ ctx }) => savedProviderKeys(ctx.db)),

  /** Encrypt and save a provider's key; a Custom key is saved for the address given. */
  saveKey: publicProcedure
    .input(z.object({ providerId, providerUrl, apiKey: z.string().trim().min(1).max(16_384) }))
    .mutation(({ ctx, input }) => {
      saveProviderKey(ctx.db, ctx.credentialCipher, keyIdOf(input), input.apiKey)
      return { configured: true as const }
    }),

  /** Delete a provider's saved key (for Custom, the key of the address given). */
  removeKey: publicProcedure
    .input(z.object({ providerId, providerUrl }))
    .mutation(({ ctx, input }) => {
      removeProviderKey(ctx.db, keyIdOf(input))
      return { configured: false as const }
    }),

  /**
   * The provider's model ids, read by the server with the saved key: from the
   * OpenAI-style `<address>/models`, or for Claude Code's Custom address
   * (Anthropic-style) from `<address>/v1/models`. Fails with the reason (no
   * address, the provider's answer).
   */
  models: publicProcedure
    .input(z.object({ agentId: z.string(), providerId, providerUrl }))
    .query(async ({ ctx, input }) => {
      const custom = input.providerId === "custom"
      // Presets list their models at the OpenAI-style address, whatever the agent.
      const address = custom
        ? providerAgentBaseUrl(input.agentId, "custom", input.providerUrl)
        : getProviderPreset(input.providerId)?.baseUrl
      if (!address) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Enter the provider's address first.",
        })
      }
      const listUrl = custom && input.agentId === "claude-code" ? `${address}/v1` : address
      const apiKey = readProviderKey(ctx.db, ctx.credentialCipher, keyIdOf(input))
      return fetchProviderModels(ctx.httpFetch, listUrl, apiKey).catch((error: unknown) => {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: `Could not read the model list: ${error instanceof Error ? error.message : String(error)}`,
        })
      })
    }),
})
