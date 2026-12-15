import { homedir } from "node:os"
import {
  agentCredentials,
  agentSettings,
  getAgentSettingsOrDefaults,
  getSettingsOrDefaults,
  type NotificationSound,
  type PiLabDatabase,
  SETTINGS_ROW_ID,
  settings,
} from "@pi-lab/local-db"
import { providerChoiceReady } from "@pi-lab/shared"
import { z } from "zod"
import { agyHomeDir, agyHooksFile, agyHooksInstalled, installAgyHooks } from "../../chat/agyHooks"
import { savedProviderKeys } from "../../providers/providers"
import { shellCredentialVariables } from "../../setup/apiKeyEnvironment"
import type { CredentialCipher } from "../../setup/credentials"
import {
  detectGitHub,
  detectHarnesses,
  type GitHubSetupStatus,
  type HarnessSetupStatus,
  type SetupHarnessId,
} from "../../setup/status"
import { detectLocalZotero, type LocalZoteroState, liveSetupPathExists } from "../../setup/zotero"
import { type AppContext, DEFAULT_SETUP_PROBE } from "../context"
import { writeAgentSettings } from "../settings/settings"
import { publicProcedure, router } from "../trpc"

export interface SetupEnvironmentStatus {
  harnesses: HarnessSetupStatus[]
  github: GitHubSetupStatus
  zotero: LocalZoteroState
  apiConfigured: Record<SetupHarnessId, boolean>
}

/** The coding agent rows of the setup wizard: CLI status and whether an API key is saved. */
export interface SetupHarnessesStatus {
  harnesses: HarnessSetupStatus[]
  apiConfigured: Record<SetupHarnessId, boolean>
}

/** What the status probes need: executable lookup, the probe and the agent launch environment. */
async function probeDependencies(ctx: AppContext) {
  return {
    resolveExecutable: ctx.resolveAgentExecutable,
    probe: ctx.setupProbe ?? DEFAULT_SETUP_PROBE,
    environment: await ctx.getAgentLaunchEnvironment(),
  }
}

/**
 * Which agents have a saved API key (presence only, never the key). For
 * OpenCode: whether its provider choice is ready (provider, address, model,
 * and a key when the provider needs one).
 */
function apiConfigured(ctx: AppContext): Record<SetupHarnessId, boolean> {
  const opencode = getAgentSettingsOrDefaults(ctx.db).launchDefaults.opencode ?? {}
  const credentials = ctx.db
    .select({ agentId: agentCredentials.agentId })
    .from(agentCredentials)
    .all()
  const configured = new Set(credentials.map((credential) => credential.agentId))
  return {
    "claude-code": configured.has("claude-code"),
    codex: configured.has("codex"),
    gemini: configured.has("gemini"),
    opencode: providerChoiceReady(
      opencode,
      opencode.provider ? (savedProviderKeys(ctx.db)[opencode.provider] ?? false) : false,
    ),
  }
}

async function checkHarnesses(ctx: AppContext): Promise<SetupHarnessesStatus> {
  const settings = getAgentSettingsOrDefaults(ctx.db)
  const harnesses = await detectHarnesses(
    ctx.agentCatalog,
    settings.executableOverrides,
    await probeDependencies(ctx),
  )
  return { harnesses, apiConfigured: apiConfigured(ctx) }
}

async function checkGitHub(ctx: AppContext): Promise<GitHubSetupStatus> {
  return detectGitHub(await probeDependencies(ctx))
}

function checkZotero(ctx: AppContext): Promise<LocalZoteroState> {
  return detectLocalZotero(ctx.httpFetch, process.platform, homedir(), liveSetupPathExists)
}

const completeInput = z.object({
  sound: z.enum(["chime", "pulse", "success", "alert", "silent"]),
})

const apiKeyInput = z.object({
  agentId: z.enum(["claude-code", "codex", "gemini"]),
  apiKey: z.string().trim().min(1).max(16_384),
})

/** Encrypt and upsert a provider API key without returning it to the renderer. */
export function saveApiCredential(
  db: PiLabDatabase,
  cipher: CredentialCipher,
  agentId: SetupHarnessId,
  apiKey: string,
): void {
  db.insert(agentCredentials)
    .values({
      agentId,
      encryptedValue: cipher.encrypt(apiKey),
      updatedAt: Date.now(),
    })
    .onConflictDoUpdate({
      target: agentCredentials.agentId,
      set: { encryptedValue: cipher.encrypt(apiKey), updatedAt: Date.now() },
    })
    .run()
}

export function persistSetupCompletion(db: PiLabDatabase, sound: NotificationSound): void {
  const currentSettings = getSettingsOrDefaults(db)
  const currentAgents = getAgentSettingsOrDefaults(db)
  const notifications = {
    ...currentSettings.notifications,
    agentTurnCompletion: { ...currentSettings.notifications.agentTurnCompletion, sound },
    terminalCompletion: { ...currentSettings.notifications.terminalCompletion, sound },
    workflowCompletion: { ...currentSettings.notifications.workflowCompletion, sound },
  }
  const agents = { ...currentAgents, setupCompleted: true }
  const updatedAt = Date.now()
  db.transaction((transaction) => {
    transaction
      .insert(settings)
      .values({ id: SETTINGS_ROW_ID, notifications, updatedAt })
      .onConflictDoUpdate({
        target: settings.id,
        set: { notifications, updatedAt },
      })
      .run()
    transaction
      .insert(agentSettings)
      .values({ id: SETTINGS_ROW_ID, ...agents, updatedAt })
      .onConflictDoUpdate({
        target: agentSettings.id,
        set: { ...agents, updatedAt },
      })
      .run()
  })
}

export const setupRouter = router({
  /** Local-only, bounded status probes; raw command output never crosses this boundary. */
  environment: publicProcedure.query(async ({ ctx }): Promise<SetupEnvironmentStatus> => {
    const [harnesses, github, zotero] = await Promise.all([
      checkHarnesses(ctx),
      checkGitHub(ctx),
      checkZotero(ctx),
    ])
    return { ...harnesses, github, zotero }
  }),

  /**
   * The same checks one row at a time, so the setup wizard shows each row's
   * result when its own check finishes.
   */
  harnesses: publicProcedure.query(({ ctx }) => checkHarnesses(ctx)),
  github: publicProcedure.query(({ ctx }) => checkGitHub(ctx)),
  zotero: publicProcedure.query(({ ctx }) => checkZotero(ctx)),
  /**
   * Agents on Subscription whose login shell has key or routing variables that
   * Subscription removes, not dismissed. Names only, never values. Reads the
   * login shell again, so a key added to or removed from the startup file shows.
   */
  shellKeyWarnings: publicProcedure.query(async ({ ctx }) => {
    const shellEnvironment = await ctx.refreshAgentLaunchEnvironment()
    const launchDefaults = getAgentSettingsOrDefaults(ctx.db).launchDefaults
    return ctx.agentCatalog.flatMap((agent) => {
      const settings = launchDefaults[agent.id]
      if ((settings?.authMethod ?? "subscription") !== "subscription") return []
      if (settings?.shellKeyWarningDismissed) return []
      const variables = shellCredentialVariables(agent.id, shellEnvironment)
      return variables.length > 0 ? [{ agentId: agent.id, variables }] : []
    })
  }),
  /**
   * agy (Antigravity) hooks for its chat view: whether PI Lab's entry is in
   * agy's user-level hooks file, and that file's path (see `chat/agyHooks.ts`).
   */
  agyHooks: publicProcedure
    .output(z.strictObject({ installed: z.boolean(), file: z.string() }))
    .query(async ({ ctx }) => {
      const file = agyHooksFile(agyHomeDir(await ctx.getAgentLaunchEnvironment()))
      return { installed: await agyHooksInstalled(file), file }
    }),

  /** Add PI Lab's entry to agy's user-level hooks file, keeping the user's own entries. */
  installAgyHooks: publicProcedure.mutation(async ({ ctx }) => {
    const file = agyHooksFile(agyHomeDir(await ctx.getAgentLaunchEnvironment()))
    await installAgyHooks(file)
    return { installed: true as const, file }
  }),
  /** Saved-key presence per agent, without running the CLI checks. */
  apiKeys: publicProcedure.query(({ ctx }) => apiConfigured(ctx)),

  /** Store a key encrypted by Electron safeStorage; never return key material over tRPC. */
  saveApiKey: publicProcedure.input(apiKeyInput).mutation(({ ctx, input }) => {
    saveApiCredential(ctx.db, ctx.credentialCipher, input.agentId, input.apiKey)
    return { configured: true }
  }),

  /** Finish applies the completion sound and marker atomically. */
  complete: publicProcedure.input(completeInput).mutation(({ ctx, input }): { completed: true } => {
    persistSetupCompletion(ctx.db, input.sound)
    return { completed: true }
  }),

  /** Skip records only that the first-launch surface has been seen. */
  skip: publicProcedure.mutation(({ ctx }): { completed: true } => {
    writeAgentSettings(ctx.db, { setupCompleted: true })
    return { completed: true }
  }),
})
