import { execFile } from "node:child_process"
import { promisify, stripVTControlCharacters } from "node:util"
import { getAgentSettingsOrDefaults, getSettingsOrDefaults, type Project } from "@pi-lab/local-db"
import { getAgent, isCodexTerminalBypassArg, type TerminalAgent } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { currentBranch, isGitRepo, localBranches } from "../../git"
import type { AppContext } from "../context"
import { providersRouter } from "../providers"
import { decideSessionKind } from "../sessions/sessions"
import { structuredModes } from "../sessions/structuredLaunch"

/** Use the agent's noninteractive list command when it has one. */
async function cliModels(
  ctx: AppContext,
  agent: TerminalAgent,
  executable: string,
): Promise<string[]> {
  if (agent.id !== "codex" && agent.id !== "gemini" && agent.id !== "opencode") return []
  const command = await ctx.resolveAgentExecutable(executable)
  if (!command) return []
  const { stdout } = await promisify(execFile)(
    command,
    agent.id === "codex"
      ? ["debug", "models", "--bundled"]
      : agent.id === "opencode"
        ? ["models", "--standalone"]
        : ["models"],
    {
      env: await ctx.getAgentLaunchEnvironment(),
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 8 * 1024 * 1024,
    },
  )
  if (agent.id === "codex") {
    const { models } = z
      .object({
        models: z.array(z.object({ slug: z.string(), visibility: z.string().optional() })),
      })
      .parse(JSON.parse(stdout))
    return models.filter((m) => m.visibility !== "hide").map((m) => m.slug)
  }
  if (agent.id === "opencode") {
    return stripVTControlCharacters(stdout)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^\S+\/\S+$/.test(line))
  }
  return stripVTControlCharacters(stdout)
    .split("\n")
    .map(
      (s) =>
        s
          .trim()
          .replace(/^[-*•]\s+/, "")
          .split(/\s+/)[0],
    )
    .filter((s): s is string => !!s && /^[\w.-]+$/.test(s) && s.includes("-"))
}

/** Settings and Git defaults belong to this project's machine. Discovery failures still allow typing. */
export async function startOptions(ctx: AppContext, project: Project, agentId: string) {
  const agent = getAgent(agentId, ctx.agentCatalog)
  if (!agent) throw new TRPCError({ code: "NOT_FOUND", message: `No agent ${agentId}` })
  const settings = getAgentSettingsOrDefaults(ctx.db)
  const defaults = settings.launchDefaults[agent.id]
  const providerId = defaults?.provider
  const modelList =
    providerId &&
    (defaults.authMethod === "other-provider" ||
      (agent.id === "opencode" && defaults.authMethod === "api-key"))
      ? providersRouter
          .createCaller(ctx)
          .models({ agentId, providerId, providerUrl: defaults.providerUrl })
      : cliModels(ctx, agent, settings.executableOverrides[agent.id]?.trim() || agent.command)
  const models = modelList.catch((error: unknown) => {
    console.warn(`Could not list models for ${agent.label}: ${String(error)}`)
    return []
  })
  const dir = project.repoPath
  const gitAvailable = await isGitRepo(dir)
  const appSettings = getSettingsOrDefaults(ctx.db)
  const kind = decideSessionKind(
    appSettings.worktreePerAgent,
    ctx.activityMonitor.liveAgentCount(project.id),
  )
  const workspaceMode: "main" | "worktree" =
    gitAvailable && kind === "worktree" ? "worktree" : "main"
  return {
    gitAvailable,
    // Older clients use structuredModes as the default. New clients can override it.
    chatModes: structuredModes[agent.id],
    structuredModes: appSettings.editor.structuredChat ? structuredModes[agent.id] : undefined,
    workspaceMode,
    model: defaults?.model ?? null,
    permissionMode: defaults?.permissionMode ?? null,
    effort: defaults?.effort ?? null,
    terminalBypass:
      agent.id === "codex" && (defaults?.terminalArgs ?? []).some(isCodexTerminalBypassArg),
    branches: gitAvailable ? await localBranches(dir) : [],
    currentBranch: gitAvailable ? await currentBranch(dir) : null,
    models: await models,
  }
}
