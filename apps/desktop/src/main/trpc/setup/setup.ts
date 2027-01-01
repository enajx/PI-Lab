import { homedir } from "node:os"
import { join } from "node:path"
import {
  agentCredentials,
  agentSettings,
  getAgentSettingsOrDefaults,
  getSettingsOrDefaults,
  type PiLabDatabase,
  SETTINGS_ROW_ID,
  settings,
} from "@pi-lab/local-db"
import { providerChoiceReady, type TerminalAgent } from "@pi-lab/shared"
import { DEFAULT_AGENT_ID } from "@pi-lab/shared/agents/catalog"
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { agyHomeDir, agyHooksFile, agyHooksInstalled, installAgyHooks } from "../../chat/agyHooks"
import {
  installManagedHooks,
  managedHooksStatus,
  removeManagedHooks,
} from "../../chat/managedHooks"
import { readChoiceKeySaved } from "../../providers/providers"
import { isTestMode, testStandInDir } from "../../runtime/env"
import { apiKeyLaunchEnvironment, shellCredentialVariables } from "../../setup/apiKeyEnvironment"
import type { CredentialCipher } from "../../setup/credentials"
import {
  detectGitHub,
  detectHarnesses,
  type GitHubSetupStatus,
  type HarnessSetupStatus,
  LOGIN_ARGS,
  SETUP_HARNESS_IDS,
  type SetupHarnessId,
} from "../../setup/status"
import {
  detectLocalZotero,
  type LocalZoteroState,
  liveSetupPathExists,
  zoteroFolder,
} from "../../setup/zotero"
import { type AppContext, DEFAULT_SETUP_PROBE } from "../context"
import { writeAgentSettings } from "../settings/settings"
import { publicProcedure, router } from "../trpc"

const managedAgent = z.strictObject({ agentId: z.enum(["codex", "claude-code"]) })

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
 * OpenCode and the Pi agents: whether the provider choice is ready (provider, address, model,
 * and a key when the provider needs one).
 */
function apiConfigured(ctx: AppContext): Record<SetupHarnessId, boolean> {
  const { launchDefaults } = getAgentSettingsOrDefaults(ctx.db)
  const ready = (id: "opencode" | "pi" | "omp"): boolean => {
    const choice = launchDefaults[id] ?? {}
    return providerChoiceReady(id, choice, readChoiceKeySaved(ctx.db, choice))
  }
  const credentials = ctx.db
    .select({ agentId: agentCredentials.agentId })
    .from(agentCredentials)
    .all()
  const configured = new Set(credentials.map((credential) => credential.agentId))
  return {
    "claude-code": configured.has("claude-code"),
    codex: configured.has("codex"),
    gemini: configured.has("gemini"),
    opencode: ready("opencode"),
    pi: ready("pi"),
    omp: ready("omp"),
  }
}

/** A desktop app suggests an agent to set up. Never run a CLI bundled inside it. */
async function detectDesktopApp(id: SetupHarnessId): Promise<string | undefined> {
  const names = {
    "claude-code": ["Claude"],
    codex: ["Codex", "ChatGPT"],
    gemini: ["Antigravity", "Antigravity IDE"],
    opencode: ["OpenCode"],
    pi: [],
    omp: [],
  }[id]
  const folders = isTestMode
    ? testStandInDir
      ? [testStandInDir]
      : []
    : process.platform === "darwin"
      ? ["/Applications", join(homedir(), "Applications")]
      : []
  for (const name of names) {
    for (const folder of folders) {
      if (await liveSetupPathExists(join(folder, `${name}.app`))) return name
    }
  }
  return undefined
}

async function checkHarnesses(ctx: AppContext): Promise<SetupHarnessesStatus> {
  const settings = getAgentSettingsOrDefaults(ctx.db)
  const dependencies = await probeDependencies(ctx)
  const harnesses = await detectHarnesses(
    ctx.agentCatalog,
    settings.executableOverrides,
    dependencies,
  )
  const savedKeys = apiConfigured(ctx)
  await Promise.all(
    harnesses.map(async (agent) => {
      const id = agent.id
      agent.shellConfigured = shellCredentialVariables(id, dependencies.environment).length > 0
      // PI Lab writes the built-in default even if the user skips setup.
      agent.configured = Boolean(
        savedKeys[id] ||
          settings.executableOverrides[id]?.trim() ||
          (settings.defaultAgentId === id && id !== DEFAULT_AGENT_ID) ||
          Object.values(settings.launchDefaults[id] ?? {}).some(Boolean),
      )
      if (agent.state === "missing") agent.desktopApp = await detectDesktopApp(id)
    }),
  )
  return { harnesses, apiConfigured: savedKeys }
}

async function checkGitHub(ctx: AppContext): Promise<GitHubSetupStatus> {
  return detectGitHub(await probeDependencies(ctx))
}

async function checkZotero(ctx: AppContext): Promise<LocalZoteroState> {
  return detectLocalZotero(
    ctx.httpFetch,
    process.platform,
    homedir(),
    await zoteroFolder(),
    liveSetupPathExists,
  )
}

const completeInput = z.object({
  structuredChat: z.boolean().optional(),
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

function persistSetupCompletion(
  db: PiLabDatabase,
  { structuredChat }: z.infer<typeof completeInput>,
): void {
  const currentSettings = getSettingsOrDefaults(db)
  const currentAgents = getAgentSettingsOrDefaults(db)
  if (structuredChat && !currentSettings.editor.saveAgentChats) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Turn on chat saving in Agents & worktrees to use structured chat.",
    })
  }
  const editorPatch =
    structuredChat === undefined ? {} : { editor: { ...currentSettings.editor, structuredChat } }
  const agents = { ...currentAgents, setupCompleted: true }
  const updatedAt = Date.now()
  db.transaction((transaction) => {
    transaction
      .insert(settings)
      .values({ id: SETTINGS_ROW_ID, ...editorPatch, updatedAt })
      .onConflictDoUpdate({
        target: settings.id,
        set: { ...editorPatch, updatedAt },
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

const agentRunInput = z.object({
  agentId: z.enum(SETUP_HARNESS_IDS),
  kind: z.enum(["sign-in", "install"]),
})

/** The catalog entry of a setup agent, or a NOT_FOUND error. */
function setupAgent(ctx: AppContext, agentId: SetupHarnessId): TerminalAgent {
  const agent = ctx.agentCatalog.find((entry) => entry.id === agentId)
  if (!agent) throw new TRPCError({ code: "NOT_FOUND", message: `Unknown agent ${agentId}` })
  return agent
}

/**
 * The program a Sign in or Install run starts: the agent's own login command
 * (its executable as the status check resolves it), or the catalog's first
 * install command in `/bin/sh -c`. `display` is the command line shown to the user.
 */
async function agentRunCommand(
  ctx: AppContext,
  agent: TerminalAgent & { id: SetupHarnessId },
  kind: "sign-in" | "install",
): Promise<{ command: string; args: string[]; display: string }> {
  if (kind === "install") {
    const install = agent.installCommands?.[0]
    if (!install) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `PI Lab has no install command for ${agent.label}`,
      })
    }
    return { command: "/bin/sh", args: ["-c", install], display: install }
  }
  const override = getAgentSettingsOrDefaults(ctx.db).executableOverrides[agent.id]
  const candidate = override?.trim() || agent.command
  const executable = await ctx.resolveAgentExecutable(candidate)
  if (!executable) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${agent.label} is not installed (PI Lab cannot find ${candidate})`,
    })
  }
  const args = LOGIN_ARGS[agent.id]
  return { command: executable, args, display: [executable, ...args].join(" ") }
}

export const setupRouter = router({
  /** Probe the selected machine using its own executable override and sign-in method. */
  agentReadiness: publicProcedure
    .input(agentRunInput.pick({ agentId: true }))
    .query(async ({ ctx, input }) => {
      const agent = setupAgent(ctx, input.agentId)
      await ctx.refreshAgentLaunchEnvironment()
      const settings = getAgentSettingsOrDefaults(ctx.db)
      const [status] = await detectHarnesses(
        [agent],
        settings.executableOverrides,
        await probeDependencies(ctx),
      )
      if (!status) throw new Error("Agent check returned no result")
      const method = settings.launchDefaults[agent.id]?.authMethod ?? "subscription"
      const installed = status.state !== "missing"
      if (installed && method !== "subscription")
        await apiKeyLaunchEnvironment(ctx.db, ctx.credentialCipher, agent, method, ctx, undefined)
      return {
        installed,
        ready: installed && (method !== "subscription" || status.state === "authenticated"),
        label: agent.label,
        install: agent.installCommands?.[0],
        message: status.message,
        login: [agent.command, ...LOGIN_ARGS[input.agentId]].join(" "),
      }
    }),

  /** Bounded CLI status probes; raw command output never crosses this boundary. */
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
  /** Read and edit the same settings files as the agent on this machine. */
  managedHooks: publicProcedure
    .input(managedAgent)
    .query(async ({ ctx, input }) =>
      managedHooksStatus(input.agentId, await ctx.getAgentLaunchEnvironment()),
    ),
  setManagedHooks: publicProcedure
    .input(managedAgent.extend({ installed: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const apply = input.installed ? installManagedHooks : removeManagedHooks
      return apply(input.agentId, await ctx.getAgentLaunchEnvironment())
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
  /**
   * Start a Sign in or Install run for one agent in a PTY of the terminal
   * daemon, with the login-shell environment. The renderer shows it in a small
   * terminal window, so the user sees the CLI, its browser link and can paste a
   * code. PI Lab never reads the PTY's output for a token: the CLI keeps its login.
   */
  startAgentRun: publicProcedure.input(agentRunInput).mutation(async ({ ctx, input }) => {
    const agent = setupAgent(ctx, input.agentId) as TerminalAgent & { id: SetupHarnessId }
    const run = await agentRunCommand(ctx, agent, input.kind)
    const environment = await ctx.getAgentLaunchEnvironment()
    const client = await ctx.getDaemonClient()
    const session = await client.spawn({
      command: run.command,
      args: run.args,
      cwd: environment.HOME || homedir(),
      env: environment,
      cols: 80,
      rows: 24,
    })
    return { sessionId: session.id, command: run.display }
  }),

  /**
   * Check one agent again after a run ended. After an install the login shell
   * is read again first, since an installer may add its folder to PATH.
   */
  checkAgent: publicProcedure
    .input(agentRunInput)
    .mutation(async ({ ctx, input }): Promise<HarnessSetupStatus> => {
      const agent = setupAgent(ctx, input.agentId)
      if (input.kind === "install") await ctx.refreshAgentLaunchEnvironment()
      const settings = getAgentSettingsOrDefaults(ctx.db)
      const [status] = await detectHarnesses(
        [agent],
        settings.executableOverrides,
        await probeDependencies(ctx),
      )
      if (!status) throw new TRPCError({ code: "NOT_FOUND", message: `Unknown agent ${agent.id}` })
      return status
    }),

  /** Saved-key presence per agent, without running the CLI checks. */
  apiKeys: publicProcedure.query(({ ctx }) => apiConfigured(ctx)),

  /** Store a key encrypted by Electron safeStorage; never return key material over tRPC. */
  saveApiKey: publicProcedure.input(apiKeyInput).mutation(({ ctx, input }) => {
    saveApiCredential(ctx.db, ctx.credentialCipher, input.agentId, input.apiKey)
    return { configured: true }
  }),

  /** Finish applies the chosen defaults and completion marker atomically. */
  complete: publicProcedure.input(completeInput).mutation(({ ctx, input }): { completed: true } => {
    persistSetupCompletion(ctx.db, input)
    return { completed: true }
  }),

  /** Skip records only that the first-launch surface has been seen. */
  skip: publicProcedure.mutation(({ ctx }): { completed: true } => {
    writeAgentSettings(ctx.db, { setupCompleted: true })
    return { completed: true }
  }),
})
