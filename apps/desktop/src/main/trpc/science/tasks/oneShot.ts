import { getAgentSettingsOrDefaults, type Project } from "@pi-lab/local-db"
import { buildNonInteractiveLaunchArgv, DEFAULT_AGENT_ID, getAgent } from "@pi-lab/shared"
import { readProjectAgentConfig } from "../../../agents/projectConfig"
import { nonInteractiveFailure } from "../../../automations/dispatch"
import { apiKeyLaunchEnvironment, applyAuthEnvironment } from "../../../setup/apiKeyEnvironment"
import type { AppContext } from "../../context"

/**
 * The user's default agent for a project: the project's own agent choice, else
 * Settings > Agents, else the catalog default (as project workflows choose it).
 */
export async function defaultAgentIdFor(ctx: AppContext, project: Project): Promise<string> {
  const settings = getAgentSettingsOrDefaults(ctx.db)
  const config = await readProjectAgentConfig(project, settings.projectConfigStorage)
  return config.agentId ?? settings.defaultAgentId ?? DEFAULT_AGENT_ID
}

/**
 * Run an agent once without a terminal (`claude -p`, `codex exec`, `opencode
 * run`), the same way project workflows and planning do: the agent's saved
 * launch settings and executable, the login-shell environment and its sign-in
 * choice. Returns what it printed. Throws when the agent cannot run one-shot,
 * cannot be found, or exits with an error.
 */
export async function runOneShot(
  ctx: AppContext,
  input: {
    agentId: string
    prompt: string
    cwd: string
    metadata: Record<string, string>
    timeoutMs: number
    /** Limit discovery to agents with a read-only mode, regardless of launch defaults. */
    readOnly?: boolean
  },
): Promise<string> {
  const agent = getAgent(input.agentId, ctx.agentCatalog)
  if (!agent) throw new Error(`No agent ${input.agentId}`)
  const agentSettings = getAgentSettingsOrDefaults(ctx.db)
  const options = agentSettings.launchDefaults[agent.id]
  if (input.readOnly && (agent.oneShotArgs || !["claude-code", "codex"].includes(agent.id))) {
    throw new Error(
      "For read-only discovery, select Claude Code or Codex as the project agent, or set the paths manually.",
    )
  }
  const [catalogCommand, ...args] = buildNonInteractiveLaunchArgv(
    input.readOnly && agent.id === "claude-code"
      ? {
          ...agent,
          defaultArgs: [
            "--safe-mode",
            "--tools",
            "Read,Glob,Grep",
            "--allowedTools",
            "Read,Glob,Grep",
          ],
        }
      : agent,
    input.prompt,
    input.readOnly
      ? { ...options, permissionMode: agent.id === "codex" ? "read-only" : "dontAsk" }
      : options,
  )
  const candidate = agentSettings.executableOverrides[agent.id]?.trim() || catalogCommand
  const command = candidate ? await ctx.resolveAgentExecutable(candidate) : null
  if (!command) {
    throw new Error(
      `${agent.label} is not available at ${candidate || "(no executable configured)"}. Configure its executable path in Settings → Agents & worktrees.`,
    )
  }
  const auth = await apiKeyLaunchEnvironment(
    ctx.db,
    ctx.credentialCipher,
    agent,
    agentSettings.launchDefaults[agent.id]?.authMethod,
    ctx,
  )
  const started = await ctx.runNonInteractiveProcess({
    metadata: { ...input.metadata, agentId: agent.id },
    command,
    args: [...(auth.args ?? []), ...args],
    cwd: input.cwd,
    env: applyAuthEnvironment({ ...(await ctx.getAgentLaunchEnvironment()), ...agent.env }, auth),
    timeoutMs: input.timeoutMs,
  })
  const result = await started.completion
  await started.acknowledge?.()
  const failed =
    result.error !== null || result.signal !== null || (result.code !== null && result.code !== 0)
  if (failed) throw new Error(nonInteractiveFailure(agent.label, result))
  return result.stdout
}
