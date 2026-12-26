import { agentCredentials, getAgentSettingsOrDefaults, type PiLabDatabase } from "@pi-lab/local-db"
import { type AgentAuthMethod, isPiAgent } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import type { AppContext } from "../trpc/context"
import type { CredentialCipher } from "./credentials"
import { opencodeLaunchVariables } from "./opencodeLaunch"
import { otherProviderLaunchVariables } from "./otherProviderLaunch"
import { piProviderExtension } from "./piProvider"

/** Environment variables each provider CLI reads its API key from. */
const API_KEY_VARIABLES: Readonly<Record<string, readonly string[]>> = {
  "claude-code": ["ANTHROPIC_API_KEY"],
  // `codex exec` reads CODEX_API_KEY; the interactive CLI reads OPENAI_API_KEY.
  codex: ["CODEX_API_KEY", "OPENAI_API_KEY"],
  gemini: ["GEMINI_API_KEY"],
}

/**
 * Variables that make each provider CLI bill an API key, token or cloud account
 * instead of the signed-in subscription. Removed from the session with "Subscription".
 */
const CREDENTIAL_VARIABLES: Readonly<Record<string, readonly string[]>> = {
  "claude-code": [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    // Routing: a proxy or a cloud provider instead of the signed-in account.
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "ANTHROPIC_BEDROCK_BASE_URL",
    "ANTHROPIC_VERTEX_BASE_URL",
    "ANTHROPIC_FOUNDRY_BASE_URL",
    "ANTHROPIC_FOUNDRY_API_KEY",
    "AWS_BEARER_TOKEN_BEDROCK",
  ],
  codex: ["CODEX_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL"],
  gemini: [
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "GOOGLE_GEMINI_BASE_URL",
  ],
}

/**
 * Markers a Claude Code or Codex session puts in the environment of the programs
 * it runs (Orca's list, `parent-agent-session-env.ts`). When PI Lab is started
 * from inside such a session, its agents would inherit them and take themselves
 * for that session's children: Claude Code then saves no transcript. Removed
 * from every agent launch. The user's own settings (`CLAUDE_CONFIG_DIR`,
 * `CODEX_HOME`, ...) are kept.
 */
export const AGENT_SESSION_MARKERS: readonly string[] = [
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_AGENT_SDK_VERSION",
  "CODEX_THREAD_ID",
  "CODEX_SESSION_ID",
  "CODEX_TOOL_CALL_ID",
  "CODEX_VERSION",
  "CODEX_CI",
  "CODEX_PERMISSION_PROFILE",
  "CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS",
  "CODEX_PLUGIN_METRICS_OUTPUT",
]

/**
 * Names (never values) of the provider's key and routing variables that are set
 * in `shellEnvironment`, which Subscription would remove.
 */
export function shellCredentialVariables(
  agentId: string,
  shellEnvironment: Readonly<Record<string, string | undefined>>,
): string[] {
  return (CREDENTIAL_VARIABLES[agentId] ?? []).filter((name) => Boolean(shellEnvironment[name]))
}

/** Environment changes for one agent launch: variables to set, names to remove. */
export interface AuthEnvironment {
  set: Record<string, string>
  unset: string[]
  /** Extra CLI flags needed to use this provider, without any key material. */
  args?: string[]
}

/** The launch environment with the auth changes applied (for runs that get a full environment). */
export function applyAuthEnvironment(
  base: Record<string, string>,
  auth: AuthEnvironment,
): Record<string, string> {
  const env = { ...base, ...auth.set }
  for (const name of auth.unset) delete env[name]
  return env
}

/**
 * Environment changes for one agent launch; every one removes the
 * {@link AGENT_SESSION_MARKERS}. With "api-key" picked, the saved key
 * is decrypted and set in the provider's variables. With "subscription"
 * or nothing picked, the provider's key and token variables are
 * removed, so keys exported in the user's shell cannot take over the billing.
 * With "shell-key" the shell's variables pass through, and the launch fails if
 * the login shell, read again, sets none of the provider's key or routing variables.
 * With "other-provider" the provider's address, key and model are set.
 * Pi and Oh My Pi keep their native credentials for their own providers.
 * Picking "api-key" without a saved key fails
 * the launch instead of silently using the subscription.
 */
export async function apiKeyLaunchEnvironment(
  db: PiLabDatabase,
  cipher: CredentialCipher,
  agent: { id: string; label: string },
  authMethod: AgentAuthMethod | undefined,
  shell: Pick<
    AppContext,
    "getAgentLaunchEnvironment" | "refreshAgentLaunchEnvironment" | "userDataDir"
  >,
  model?: string,
): Promise<AuthEnvironment> {
  if (agent.id === "opencode") {
    // OpenCode reads many providers' variables and its own config files, so
    // no sign-in choice removes or requires shell variables; the provider,
    // model and key PI Lab saved go in its own variables.
    const settings = getAgentSettingsOrDefaults(db).launchDefaults[agent.id]
    return {
      set: opencodeLaunchVariables(
        db,
        cipher,
        model !== undefined ? { ...settings, model } : settings,
        shell.userDataDir,
      ),
      unset: [...AGENT_SESSION_MARKERS],
    }
  }
  if (authMethod === "other-provider") {
    // The provider's variables replace the shell's key and routing ones, so
    // the same names are set, not removed.
    const settings = getAgentSettingsOrDefaults(db).launchDefaults[agent.id]
    const set = otherProviderLaunchVariables(
      db,
      cipher,
      agent,
      model !== undefined ? { ...settings, model } : settings,
    )
    if (isPiAgent(agent.id)) {
      return {
        set,
        unset: [...AGENT_SESSION_MARKERS],
        args: ["--extension", await piProviderExtension(shell.userDataDir, agent.id)],
      }
    }
    return {
      set,
      unset: [
        ...(CREDENTIAL_VARIABLES[agent.id] ?? []).filter((name) => !(name in set)),
        ...AGENT_SESSION_MARKERS,
      ],
    }
  }
  if (authMethod === "shell-key") {
    // The cached login shell may be older than the user's last edit of their
    // startup file, so it is read again before failing.
    const cached = await shell.getAgentLaunchEnvironment()
    if (shellCredentialVariables(agent.id, cached).length === 0) {
      const names = CREDENTIAL_VARIABLES[agent.id] ?? []
      const current = await shell.refreshAgentLaunchEnvironment()
      if (shellCredentialVariables(agent.id, current).length === 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `${agent.label} is set to use your shell's settings, but your login shell sets none of these variables: ${names.join(", ")}. Export them in your shell startup file, or switch it to Subscription.`,
        })
      }
    }
    return { set: {}, unset: [...AGENT_SESSION_MARKERS] }
  }
  if (authMethod !== "api-key") {
    // No saved choice counts as Subscription, as Settings and the setup wizard show it.
    return {
      set: {},
      unset: [...(CREDENTIAL_VARIABLES[agent.id] ?? []), ...AGENT_SESSION_MARKERS],
    }
  }
  const variables = API_KEY_VARIABLES[agent.id]
  if (!variables) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${agent.label} cannot use an API key from PI Lab.`,
    })
  }
  const row = db
    .select({ encryptedValue: agentCredentials.encryptedValue })
    .from(agentCredentials)
    .where(eq(agentCredentials.agentId, agent.id))
    .get()
  if (!row) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${agent.label} is set to use an API key, but no API key is saved. Add one in Settings → Agents & worktrees, or switch it to Subscription.`,
    })
  }
  const key = cipher.decrypt(row.encryptedValue)
  return {
    set: Object.fromEntries(variables.map((name) => [name, key])),
    unset: [...AGENT_SESSION_MARKERS],
  }
}
