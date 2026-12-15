import { getProviderPreset, providerBaseUrl } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import {
  fetchProviderModels,
  readProviderKey,
  savedProviderKeys,
  saveProviderKey,
} from "../../providers/providers"
import { publicProcedure, router } from "../trpc"

const providerId = z
  .string()
  .refine((id) => getProviderPreset(id) !== undefined, "Unknown provider")

/** Model providers (OpenRouter, DeepSeek, ...): saved keys and model lists. Keys never leave the server. */
export const providersRouter = router({
  /** Which providers have a saved key (presence only). */
  keys: publicProcedure.query(({ ctx }) => savedProviderKeys(ctx.db)),

  /** Encrypt and save a provider's key. */
  saveKey: publicProcedure
    .input(z.object({ providerId, apiKey: z.string().trim().min(1).max(16_384) }))
    .mutation(({ ctx, input }) => {
      saveProviderKey(ctx.db, ctx.credentialCipher, input.providerId, input.apiKey)
      return { configured: true as const }
    }),

  /**
   * The provider's model ids, read by the server from `<address>/models` with
   * the saved key. Fails with the reason (no address, the provider's answer).
   */
  models: publicProcedure
    .input(z.object({ providerId, providerUrl: z.string().max(2048).optional() }))
    .query(async ({ ctx, input }) => {
      const baseUrl = providerBaseUrl(input.providerId, input.providerUrl)
      if (baseUrl === null) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Enter the provider's address first.",
        })
      }
      const apiKey = readProviderKey(ctx.db, ctx.credentialCipher, input.providerId)
      return fetchProviderModels(ctx.httpFetch, baseUrl, apiKey).catch((error: unknown) => {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: `Could not read the model list: ${error instanceof Error ? error.message : String(error)}`,
        })
      })
    }),
})
