import { getSettingsOrDefaults } from "@pi-lab/local-db"
import { isPiAgent, type LaunchOptions, modelSetsEffort, type TerminalAgent } from "@pi-lab/shared"
import { experimentContext } from "../../agents/experimentContext"
import { zoteroContext } from "../../agents/zoteroContext"
import type { Controls, Launch } from "../../chat/structured/protocol"
import { applyAuthEnvironment } from "../../setup/apiKeyEnvironment"
import type { AppContext } from "../context"
import { projectZoteroIndex } from "../science/library/projectZoteroLinks"
import { agentLaunchSetup } from "./launchSetup"

/** Resolve credentials and CLI on the machine running the agent. Keep this result on the server. */
export async function structuredLaunch(
  ctx: AppContext,
  agent: TerminalAgent,
  projectId: string,
  cwd: string,
  controls: Controls,
  resume: string | undefined,
): Promise<Launch> {
  const { agentSettings, command, auth } = await agentLaunchSetup(ctx, agent, controls.model)
  const defaults = agentSettings.launchDefaults[agent.id]
  const method = defaults?.authMethod ?? "subscription"
  // The shell choice can refresh the cached login environment during setup.
  const shell = await ctx.getAgentLaunchEnvironment()
  const model = controls.model ?? defaults?.model
  const usesEffort = isPiAgent(agent.id) && !(model && modelSetsEffort(agent.id, model))
  const mode = controls.mode ?? (usesEffort ? defaults?.effort : undefined)
  const env = applyAuthEnvironment({ ...shell, ...agent.env }, auth)
  delete env.PI_LAB_SESSION_START
  const index = await projectZoteroIndex(ctx, projectId)
  if (index) env.PI_LAB_ZOTERO_INDEX = index
  else delete env.PI_LAB_ZOTERO_INDEX
  return {
    projectContext:
      [index && zoteroContext(index), experimentContext(ctx, projectId)]
        .filter(Boolean)
        .join("\n") || undefined,
    executable: command,
    agentChatReactions: getSettingsOrDefaults(ctx.db).editor.agentChatReactions,
    cwd,
    env,
    ...(auth.args ? { authArgs: auth.args } : {}),
    auth: method === "shell-key" ? "shell" : method,
    ...(method === "other-provider"
      ? { provider: defaults?.provider, providerUrl: defaults?.providerUrl }
      : {}),
    controls: {
      ...(mode ? { mode } : {}),
      ...(controls.permission ? { permission: controls.permission } : {}),
      ...(model ? { model } : {}),
    },
    resume,
  }
}

/** Advertise the supported launch controls from the server that will run the agent. */
export const structuredModes: Partial<Record<string, string[]>> = {
  pi: ["default"],
  omp: ["default", "manual"],
  codex: ["default", "workspace-write", "approve-for-me", "read-only"],
  "claude-code": ["default", "acceptEdits", "auto", "manual", "plan"],
  gemini: ["default", "accept-edits", "auto", "plan"],
}

/** Reject terminal-only controls before switching branches or creating a worktree. */
export function structuredControls(agentId: string, choices: LaunchOptions): Controls {
  const { permissionMode: mode, sandbox, approvalPolicy, model } = choices
  if (
    (isPiAgent(agentId) ? sandbox || approvalPolicy : choices.effort) ||
    (mode === "full" && (agentId === "gemini" || agentId === "pi")) ||
    (mode && mode !== "full" && !structuredModes[agentId]?.includes(mode)) ||
    (sandbox && !["workspace-write", "read-only"].includes(sandbox)) ||
    (approvalPolicy && (approvalPolicy !== "on-request" || !sandbox))
  )
    throw Error(
      "This launch setting is not supported in structured chat. Choose another setting or use a terminal.",
    )
  if (isPiAgent(agentId)) return { model, mode: choices.effort, permission: mode }
  if (agentId === "gemini") return { model, mode }
  if (agentId === "claude-code")
    return {
      model,
      mode: mode === "plan" ? "plan" : "default",
      permission:
        mode === "full"
          ? "bypassPermissions"
          : mode === "plan"
            ? undefined
            : mode === "manual"
              ? "default"
              : mode,
    }
  return { model, permission: sandbox ?? mode }
}
