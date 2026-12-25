import { realpath } from "node:fs/promises"
import { isAbsolute, relative, sep } from "node:path"
import {
  type AgentSession,
  type AgentSessionOrigin,
  type AgentSettings,
  getAgentSettingsOrDefaults,
  type Project,
} from "@pi-lab/local-db"
import type { TerminalAgent } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { type AuthEnvironment, apiKeyLaunchEnvironment } from "../../setup/apiKeyEnvironment"
import type { AppContext } from "../context"

/** What every interactive agent launch needs before it can spawn. */
export interface AgentLaunchSetup {
  agentSettings: AgentSettings
  /** The resolved executable (the Settings override, else the catalog command). */
  command: string
  auth: AuthEnvironment
}

/**
 * Resolve the agent's executable and sign-in environment. A missing executable
 * is a PRECONDITION_FAILED error that names where to fix it.
 */
export async function agentLaunchSetup(
  ctx: AppContext,
  agent: TerminalAgent,
  model: string | undefined,
): Promise<AgentLaunchSetup> {
  const agentSettings = getAgentSettingsOrDefaults(ctx.db)
  const configuredCommand = agentSettings.executableOverrides[agent.id]?.trim()
  const candidate = configuredCommand || agent.command
  const command = candidate ? await ctx.resolveAgentExecutable(candidate) : null
  if (!command) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${agent.label} is not available at ${candidate || "(no executable configured)"}. Configure its executable path in Settings → Agents & worktrees.`,
    })
  }
  const auth = await apiKeyLaunchEnvironment(
    ctx.db,
    ctx.credentialCipher,
    agent,
    agentSettings.launchDefaults[agent.id]?.authMethod,
    ctx,
    model,
  )
  return { agentSettings, command, auth }
}

/**
 * Extra folders for an agent started from the LaTeX Editor: the linked paper
 * folder whenever the agent's working folder does not contain it (a paper
 * outside the project, or any paper when the agent runs in a worktree). Both
 * sides are compared as real paths. Other views get none.
 */
export async function paperExtraDirs(
  project: Project,
  origin: AgentSessionOrigin,
  workingDir: string,
): Promise<string[]> {
  const dir = project.metadata?.paper?.dir
  if (origin !== "latex" || !dir) return []
  const paperDir = await realpath(dir)
  const path = relative(await realpath(workingDir), paperDir)
  const inside = path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
  return inside ? [] : [paperDir]
}

/** Do not repeat the implicit permission bypass saved by older session pickers. */
export function restoredChoices(row: AgentSession): AgentSession["launchChoices"] {
  const choices = row.launchChoices
  return choices?.permissionMode === "full" && !choices.explicitFullAccess
    ? { ...choices, permissionMode: "default" }
    : choices
}
