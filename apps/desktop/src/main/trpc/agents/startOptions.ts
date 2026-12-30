import { execFile } from "node:child_process"
import { PassThrough } from "node:stream"
import { promisify, stripVTControlCharacters } from "node:util"
import { query } from "@anthropic-ai/claude-agent-sdk"
import { getAgentSettingsOrDefaults, getSettingsOrDefaults, type Project } from "@pi-lab/local-db"
import { getAgent, isCodexTerminalBypassArg, isPiAgent, type TerminalAgent } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { recentModel } from "../../../shared/chatModels"
import { currentModels } from "../../agents/currentModels"
import { parsePiModels, piModelArgs } from "../../agents/piModels"
import { currentBranch, isGitRepo, localBranches } from "../../git"
import { applyAuthEnvironment } from "../../setup/apiKeyEnvironment"
import type { AppContext } from "../context"
import { providersRouter } from "../providers"
import { agentLaunchSetup } from "../sessions/launchSetup"
import { decideSessionKind } from "../sessions/sessions"
import { structuredModes } from "../sessions/structuredLaunch"

type ModelOption = { id: string; label: string }

/** Names Claude Code always accepts for its current models, for when it cannot list them. */
const CLAUDE_ALIASES: ModelOption[] = [
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
  { id: "fable", label: "Fable" },
]

/** Ask the SDK for the CLI's model menu without sending a prompt or saving a session. */
async function claudeModels(
  executable: string,
  cwd: string,
  env: Record<string, string>,
): Promise<ModelOption[]> {
  const input = new PassThrough({ objectMode: true })
  const abortController = new AbortController()
  const sdk = query({
    prompt: input,
    options: {
      pathToClaudeCodeExecutable: executable,
      cwd,
      env,
      abortController,
      persistSession: false,
      strictMcpConfig: true,
      settingSources: ["user", "project", "local"],
      settings: { disableAllHooks: true },
      settingsDelivery: "argv",
    },
  })
  const timeout = setTimeout(() => abortController.abort(), 5000)
  return sdk
    .supportedModels()
    .then((models) => models.map(({ value, displayName }) => ({ id: value, label: displayName })))
    .finally(() => {
      clearTimeout(timeout)
      input.end()
      sdk.close()
    })
}

/** Use each supported agent's model catalog on the machine that will launch it. */
async function cliModels(
  ctx: AppContext,
  agent: TerminalAgent,
  cwd: string,
): Promise<ModelOption[]> {
  if (!isPiAgent(agent.id) && !["claude-code", "codex", "gemini", "opencode"].includes(agent.id))
    return []
  const { command, auth } = await agentLaunchSetup(ctx, agent, undefined)
  const env = applyAuthEnvironment(
    { ...(await ctx.getAgentLaunchEnvironment()), ...agent.env },
    auth,
  )
  if (agent.id === "claude-code") return claudeModels(command, cwd, env)

  const args = isPiAgent(agent.id)
    ? piModelArgs(agent.id)
    : agent.id === "codex"
      ? ["debug", "models"]
      : agent.id === "opencode"
        ? ["models", "--standalone"]
        : ["models"]
  const { stdout } = await promisify(execFile)(command, args, {
    cwd,
    env,
    timeout: 5000,
    killSignal: "SIGKILL",
    maxBuffer: 8 * 1024 * 1024,
  })
  if (isPiAgent(agent.id)) return parsePiModels(agent.id, stdout)
  if (agent.id === "codex") {
    const { models } = z
      .object({
        models: z.array(
          z.object({
            slug: z.string(),
            display_name: z.string().optional(),
            visibility: z.string().optional(),
          }),
        ),
      })
      .parse(JSON.parse(stdout))
    return models
      .filter((model) => model.visibility !== "hide")
      .map((model) => ({ id: model.slug, label: model.display_name ?? model.slug }))
  }

  const lines = stripVTControlCharacters(stdout)
    .split("\n")
    .map((line) => line.trim())
  if (agent.id === "opencode")
    return lines.filter((line) => /^\S+\/\S+$/.test(line)).map((id) => ({ id, label: id }))

  return lines.flatMap((line) => {
    const model = /^([\w.-]+-[\w.-]+)(?:\s+(.+))?$/.exec(line.replace(/^[-*•]\s+/, ""))
    const id = model?.[1]
    return id ? [{ id, label: model?.[2] ?? id }] : []
  })
}

/** Settings and Git defaults belong to this project's machine. The picker shows discovery failures. */
export async function startOptions(ctx: AppContext, project: Project, agentId: string) {
  const agent = getAgent(agentId, ctx.agentCatalog)
  if (!agent) throw new TRPCError({ code: "NOT_FOUND", message: `No agent ${agentId}` })
  const settings = getAgentSettingsOrDefaults(ctx.db)
  const defaults = settings.launchDefaults[agent.id]
  const providerId = defaults?.provider
  const dir = project.repoPath
  const fromProvider =
    providerId &&
    (defaults.authMethod === "other-provider" ||
      (agent.id === "opencode" && defaults.authMethod === "api-key"))
  const modelList = fromProvider
    ? providersRouter
        .createCaller(ctx)
        .models({ agentId, providerId, providerUrl: defaults.providerUrl })
        .then((models) => models.map((id) => ({ id, label: id })))
    : cliModels(ctx, agent, dir).then((models) => currentModels(agentId, models))
  const models = modelList
    .then((choices) => {
      if (!choices.length) throw new Error("The list is empty")
      return { choices, error: null }
    })
    .catch((error: unknown) => {
      console.warn(`Could not list models for ${agent.label}: ${String(error)}`)
      const choices = agent.id === "claude-code" && !fromProvider ? CLAUDE_ALIASES : []
      return { choices, error: String(error) }
    })
  const gitAvailable = await isGitRepo(dir)
  const appSettings = getSettingsOrDefaults(ctx.db)
  const kind = decideSessionKind(
    appSettings.worktreePerAgent,
    ctx.activityMonitor.liveAgentCount(project.id),
  )
  const workspaceMode: "main" | "worktree" =
    gitAvailable && kind === "worktree" ? "worktree" : "main"
  const { choices, error: modelsError } = await models
  // The shared OpenAI-compatible extension cannot infer a model's reasoning support.
  const effortSupported = !isPiAgent(agentId) || defaults?.authMethod !== "other-provider"
  return {
    gitAvailable,
    // Older clients use structuredModes as the default. New clients can override it.
    chatModes: structuredModes[agent.id],
    structuredModes: appSettings.editor.structuredChat ? structuredModes[agent.id] : undefined,
    workspaceMode,
    model: defaults?.model ?? null,
    suggestedChatModel:
      defaults?.authMethod === "other-provider" ? null : recentModel(agentId, choices),
    permissionMode: defaults?.permissionMode ?? null,
    modelPermissions: defaults?.modelPermissions ?? {},
    ...(!effortSupported ? { effortSupported: false } : {}),
    effort: effortSupported ? (defaults?.effort ?? null) : null,
    terminalBypass:
      agent.id === "codex" && (defaults?.terminalArgs ?? []).some(isCodexTerminalBypassArg),
    branches: gitAvailable ? await localBranches(dir) : [],
    currentBranch: gitAvailable ? await currentBranch(dir) : null,
    models: choices.map(({ id }) => id),
    modelsError,
    modelLabels: Object.fromEntries(choices.map(({ id, label }) => [id, label])),
  }
}
