import { codexProviderArgs } from "../providers/catalog"
import { isPiAgent, type TerminalAgent } from "./catalog"
import { modelSetsEffort } from "./modelEffort"

const PI_THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]

/** Provider CLI effort names; the selected model may support only a subset. */
export const AGENT_EFFORT_LEVELS: Readonly<Record<string, readonly string[]>> = {
  codex: ["low", "medium", "high", "xhigh", "max", "ultra"],
  "claude-code": ["low", "medium", "high", "xhigh", "max", "ultracode"],
  gemini: ["low", "medium", "high", "xhigh", "max"],
  // OpenCode has no effort setting PI Lab passes.
  opencode: [],
  pi: PI_THINKING,
  omp: [...PI_THINKING, "persistent", "auto"],
}

/** The permission choices exposed for each interactive CLI. */
export const AGENT_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  codex: ["workspace-write", "approve-for-me", "full", "read-only"],
  "claude-code": ["auto", "manual", "acceptEdits", "plan", "full"],
  gemini: ["default", "accept-edits", "auto", "plan", "sandbox", "full"],
  opencode: ["default", "auto"],
  pi: ["default"],
  omp: ["default", "manual", "full"],
}

/**
 * How a launched agent signs in: the CLI's own login, the API key saved in PI
 * Lab, the key in the user's shell, or another provider's model with a key
 * saved in PI Lab.
 */
export type AgentAuthMethod = "subscription" | "api-key" | "shell-key" | "other-provider"

export interface LaunchOptions {
  permissionMode?: string
  sandbox?: string
  approvalPolicy?: string
  /** Extra arguments appended after the agent's default args. */
  args?: string[]
  /** Saved CLI options, before folders, resume subcommands and prompts. */
  terminalArgs?: string[]
  model?: string
  effort?: string
  /** Folders outside the working directory the agent may also use (needs `addDirArg`). */
  extraDirs?: string[]
  /** "api-key" makes the agent use the saved key; the key itself goes in the environment. */
  authMethod?: AgentAuthMethod
  /** With "other-provider": the provider preset id, and for "custom" its address. */
  provider?: string
  providerUrl?: string
  /** Folder the agent runs in; agy is told to trust it so it does not stop on a trust prompt. */
  workingDir?: string
  /**
   * The agent's own conversation: a new one with this id, or the earlier one to
   * resume. Only agents where {@link launchesWithConversationId} is true can
   * take a new id. Codex and agy accept ids for resume only.
   */
  conversation?: { id: string; resume: boolean }
}

/**
 * True for agents PI Lab can give a conversation id at launch, so the same
 * conversation can be resumed after its process is gone. Claude Code takes
 * `--session-id <uuid>` and `--resume <uuid>`; OpenCode takes `--session <id>`
 * for both. Pi and Oh My Pi use `--session-id <uuid>` for both. Codex and Gemini
 * (agy) can resume a conversation by id, but start a new one with an id only
 * they choose. An explicit Continue can use an id reported by their hooks.
 */
export function launchesWithConversationId(agentId: string): boolean {
  return agentId === "claude-code" || agentId === "opencode" || isPiAgent(agentId)
}

/**
 * A new conversation id for an agent that takes one at launch: OpenCode
 * accepts only ids that start with `ses` (checked with OpenCode 2.5.1), the
 * others take a UUID.
 */
export function newConversationId(agentId: string): string {
  const uuid = globalThis.crypto.randomUUID()
  return agentId === "opencode" ? `ses_${uuid.replaceAll("-", "")}` : uuid
}

/** Replace only the permission flags. Keep unrelated defaults such as OpenCode's standalone server. */
export function interactiveArgs(agent: TerminalAgent, options: LaunchOptions): string[] {
  const { sandbox, approvalPolicy } = options
  const mode = options.permissionMode ?? "default"
  const args = [...(agent.defaultArgs ?? [])]
  if (agent.id === "codex" && mode === "default") {
    if (sandbox && !["read-only", "workspace-write", "danger-full-access"].includes(sandbox))
      throw new Error("Unknown Codex sandbox")
    if (approvalPolicy && !["on-request", "never"].includes(approvalPolicy))
      throw new Error("Unknown Codex approval policy")
    if (sandbox) args.push("--sandbox", sandbox)
    if (approvalPolicy) args.push("--ask-for-approval", approvalPolicy)
    return args
  }
  if (sandbox || approvalPolicy)
    throw new Error("Sandbox and approval choices require Codex custom permissions")
  if (mode === "default") return args
  if (agent.id === "codex" && (mode === "workspace-write" || mode === "read-only"))
    return [
      ...args,
      "--sandbox",
      mode,
      "--config",
      'approval_policy="on-request"',
      "--config",
      'approvals_reviewer="user"',
    ]
  if (agent.id === "omp" && (mode === "manual" || mode === "full"))
    return [...args, "--approval-mode", mode === "manual" ? "always-ask" : "yolo"]
  if (mode === "full") {
    if (agent.id === "codex") return [...args, "--dangerously-bypass-approvals-and-sandbox"]
    if (agent.id === "claude-code" || agent.id === "gemini")
      return [...args, "--dangerously-skip-permissions"]
  }
  if (agent.id === "opencode" && mode === "auto") return [...args, "--auto"]
  if (agent.id === "codex" && mode === "approve-for-me") return [...args, "--approve-for-me"]
  if (
    agent.id === "claude-code" &&
    ["acceptEdits", "auto", "manual", "dontAsk", "plan"].includes(mode)
  )
    return [...args, "--permission-mode", mode]
  if (agent.id === "gemini") {
    if (mode === "sandbox") return [...args, "--sandbox"]
    if (["accept-edits", "auto", "plan"].includes(mode)) return [...args, "--mode", mode]
  }
  throw new Error(`${agent.label} has no permission mode "${mode}"`)
}

/** Recognize Codex's explicit bypass flag and its CLI alias. */
export function isCodexTerminalBypassArg(arg: string): boolean {
  return arg === "--yolo" || arg === "--dangerously-bypass-approvals-and-sandbox"
}

/** Remove saved permission switches when the picker supplies a replacement. */
function withoutPermissionFlags(id: string, args: string[]): string[] {
  const values: Record<string, string[]> = {
    codex: ["-s", "--sandbox", "-a", "--ask-for-approval"],
    "claude-code": ["--permission-mode"],
    gemini: ["--mode"],
    omp: ["--approval-mode"],
  }
  const kept: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg) continue
    if (arg === "--") return [...kept, ...args.slice(i)]
    if ((id === "claude-code" || id === "gemini") && arg === "--dangerously-skip-permissions")
      continue
    if (id === "opencode" && arg === "--auto") continue
    if (id === "gemini" && arg === "--sandbox") continue
    if (id === "omp" && (arg === "--auto-approve" || arg.startsWith("--auto-approve="))) continue
    if (id === "codex") {
      if (isCodexTerminalBypassArg(arg) || arg === "--approve-for-me" || /^-[sa]./.test(arg))
        continue
      const config = /^(?:approval_policy|approvals_reviewer|sandbox_mode)\s*=/
      if (arg === "-c" || arg === "--config") {
        if (config.test(args[i + 1] ?? "")) {
          i++
          continue
        }
      } else if (
        /^(?:-c|--config=)/.test(arg) &&
        config.test(arg.replace(/^(?:-c=?|--config=)/, ""))
      )
        continue
    }
    if (values[id]?.some((flag) => arg === flag || arg.startsWith(`${flag}=`))) {
      if (!arg.includes("=")) i++
      continue
    }
    kept.push(arg)
  }
  return kept
}

/** Later CLI flags win. Keep saved options only where PI Lab has no selection. */
function piTerminalArgs(id: "pi" | "omp", options: LaunchOptions, args: string[]): string[] {
  const switches = new Set(["--print", "-p"])
  const values = new Set(["--mode"])
  const other = options.authMethod === "other-provider"
  if (options.model) {
    values.add("--model").add("--provider")
    if (id === "omp") values.add("--preset")
  }
  if (other) values.add("--api-key")
  if (options.effort || other) values.add("--thinking")
  if (options.conversation) {
    switches.add("--no-session").add("--continue").add("-c")
    values.add("--session-id").add("--session").add("--fork")
    // Pi opens a picker. Oh My Pi also accepts a session id after --resume.
    if (id === "omp") values.add("--resume").add("-r").add("--restore")
    else switches.add("--resume").add("-r")
  }
  const kept: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg) continue
    if (arg === "--") return [...kept, ...args.slice(i)]
    const flag = arg.split("=", 1)[0] ?? arg
    if (switches.has(flag)) continue
    if (values.has(flag)) {
      if (!arg.includes("=") && (flag === "--api-key" || !args[i + 1]?.startsWith("-"))) i++
      continue
    }
    kept.push(arg)
  }
  return kept
}

/** Pi treats @path as a file attachment even after the end-of-options marker. */
function promptText(id: string, prompt: string): string {
  return id === "pi" && prompt.startsWith("@") ? ` ${prompt}` : prompt
}

/**
 * Build the argv to run in the PTY for a terminal agent. node-pty spawns by
 * `(file, args)` with no shell, so nothing is interpolated into a command string
 * and no quoting is needed.
 *
 * Invariants (property-tested): `argv[0]` is always `agent.command`; the agent's
 * default args precede the caller's extra args, both preserved in order. Extra
 * folders (`options.extraDirs`) are passed with the agent's `addDirArg`, then
 * `--`, then the caller's args; an agent without `addDirArg` gets none.
 */
export function buildLaunchArgv(agent: TerminalAgent, options: LaunchOptions = {}): string[] {
  const configuredArgs = options.terminalArgs ?? []
  const explicit =
    options.permissionMode !== undefined ||
    options.sandbox !== undefined ||
    options.approvalPolicy !== undefined
  const saved = explicit ? withoutPermissionFlags(agent.id, configuredArgs) : configuredArgs
  const terminalArgs = isPiAgent(agent.id) ? piTerminalArgs(agent.id, options, saved) : saved
  const permissionArgs = interactiveArgs(agent, options)
  const defaults = launchDefaultsArgv(agent, options)
  const addDirArg = agent.addDirArg
  const extraDirs = addDirArg ? (options.extraDirs ?? []).flatMap((dir) => [addDirArg, dir]) : []
  const callerArgs = options.args ?? []
  const args =
    agent.promptArg && callerArgs.length > 0
      ? [agent.promptArg, ...callerArgs.map((arg) => promptText(agent.id, arg))]
      : callerArgs
  // Claude's --add-dir takes several folders, so "--" ends the options before
  // the prompt; both Claude and Codex accept "--" there. A prompt behind its own
  // flag (`promptArg`) needs no separator.
  const separator = extraDirs.length > 0 && args.length > 0 && !agent.promptArg ? ["--"] : []
  return [
    agent.command,
    ...permissionArgs,
    ...defaults,
    ...terminalArgs,
    ...extraDirs,
    ...(options.conversation?.resume && agent.id === "codex"
      ? ["resume", options.conversation.id]
      : []),
    ...(options.conversation?.resume && agent.id === "gemini"
      ? ["--conversation", options.conversation.id]
      : []),
    ...separator,
    ...args,
  ]
}

/** The provider's model and effort flags, shared by interactive and one-shot launches. */
function launchDefaultsArgv(agent: TerminalAgent, options: LaunchOptions): string[] {
  const defaults: string[] = []
  const effort =
    options.model && modelSetsEffort(agent.id, options.model) ? undefined : options.effort
  if (agent.id === "codex" && options.authMethod === "other-provider") {
    defaults.push(
      ...codexProviderArgs({
        ...(options.provider !== undefined ? { provider: options.provider } : {}),
        ...(options.providerUrl !== undefined ? { providerUrl: options.providerUrl } : {}),
      }),
    )
  }
  if (agent.id === "codex" || agent.id === "claude-code" || agent.id === "gemini") {
    if (options.model) defaults.push("--model", options.model)
    if (effort) {
      defaults.push(
        ...(agent.id === "codex"
          ? ["--config", `model_reasoning_effort=${JSON.stringify(effort)}`]
          : ["--effort", effort]),
      )
    }
  }
  if (isPiAgent(agent.id)) {
    // Omp resolves --provider before extensions register. A qualified model works in both CLIs.
    if (options.model) {
      const model =
        options.authMethod === "other-provider" ? `pi-lab/${options.model}` : options.model
      defaults.push("--model", model)
    }
    if (effort && options.authMethod !== "other-provider") defaults.push("--thinking", effort)
  }
  if (options.conversation && launchesWithConversationId(agent.id)) {
    const { id, resume } = options.conversation
    if (agent.id === "opencode") defaults.push("--session", id)
    else if (isPiAgent(agent.id)) defaults.push("--session-id", id)
    else defaults.push(resume ? "--resume" : "--session-id", id)
  }
  if (agent.id === "gemini") {
    // Session-only agy settings (`--settings`), so the user's settings.json is
    // never changed: trust the working folders (agy otherwise stops on a "trust
    // this folder" prompt that --dangerously-skip-permissions does not skip), and
    // with an API key use the "gemini" provider, the only one that reads GEMINI_API_KEY.
    const trusted = [
      ...(options.workingDir ? [options.workingDir] : []),
      ...(options.extraDirs ?? []),
    ]
    const settings = {
      ...(trusted.length > 0 ? { trustedWorkspaces: trusted } : {}),
      ...(options.authMethod === "api-key" || options.authMethod === "shell-key"
        ? { modelProvider: "gemini" }
        : {}),
    }
    if (Object.keys(settings).length > 0) defaults.push("--settings", JSON.stringify(settings))
  }
  return defaults
}

/** Agents whose one-shot runs PI Lab knows how to start (see {@link buildNonInteractiveLaunchArgv}). */
const ONE_SHOT_AGENTS = new Set(["claude-code", "codex", "opencode", "pi", "omp"])

/** True when the agent can run a one-shot workflow or planning run. */
export function supportsOneShot(agent: TerminalAgent): boolean {
  return ONE_SHOT_AGENTS.has(agent.id) || Boolean(agent.oneShotArgs)
}

/**
 * Build the argv for a one-shot workflow run. The prompt is always one argv
 * element and callers spawn the returned command without a shell.
 */
export function buildNonInteractiveLaunchArgv(
  agent: TerminalAgent,
  prompt: string,
  options?: LaunchOptions,
): string[] {
  const defaults = launchDefaultsArgv(agent, options ?? {})
  if (agent.oneShotArgs) return [agent.command, ...agent.oneShotArgs, prompt]
  // Codex exec does not inherit interactive options such as --profile.
  const args = interactiveArgs(
    agent.id === "codex" ? { ...agent, defaultArgs: [] } : agent,
    options ?? {},
  )
  if (isPiAgent(agent.id))
    return [agent.command, ...args, ...defaults, "--print", "--", promptText(agent.id, prompt)]
  if (agent.id === "claude-code") return [agent.command, ...args, ...defaults, "-p", prompt]
  if (agent.id === "opencode") return [agent.command, "run", ...args, ...defaults, prompt]
  if (agent.id === "codex")
    return [agent.command, "exec", "--skip-git-repo-check", ...args, ...defaults, prompt]
  throw new Error(`${agent.label} does not support non-interactive workflows`)
}
