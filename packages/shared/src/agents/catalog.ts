/**
 * Registry of external CLI coding agents PI Lab can launch.
 *
 * An "agent" here is nothing more than a command run inside a PTY terminal (see
 * agent runtime: PI Lab does not wrap these tools, parse their output, or read
 * their credentials — they run as their own processes and authenticate
 * themselves. This registry is **pure data** so the UI can offer a choice of
 * agents and remember a default; supporting another tool is a new entry here,
 * not new code.
 */

export interface TerminalAgent {
  /** Stable identifier referenced by workspaces/automations (e.g. "claude-code"). */
  id: string
  /** User-facing label. */
  label: string
  /** Binary executed inside the PTY. */
  command: string
  /** Binary name to look for on PATH when checking availability. */
  detect: string
  /** Arguments always passed when launching this agent. */
  defaultArgs?: string[]
  /** Arguments before the prompt for agents that support a one-shot draft. */
  oneShotArgs?: string[]
  /**
   * Flag that gives the agent access to one more folder outside its working
   * directory (e.g. `--add-dir`), repeated once per folder. Agents without it
   * get no extra folder.
   */
  addDirArg?: string
  /**
   * Flag placed before the initial prompt for agents that do not take a prompt
   * as a plain argument (e.g. `agy -i <prompt>`). Without it the prompt follows
   * the other args directly.
   */
  promptArg?: string
  /**
   * Official commands that install the agent, shown when it is not found. The
   * first is the one PI Lab's Install button runs.
   */
  installCommands?: readonly string[]
  /** Two sentences shown when the agent is not found: what it is and why PI Lab needs it. */
  about?: string
  /** Extra environment variables to set for the launched process. */
  env?: Record<string, string>
}

/**
 * Agents shipped by default. Others (Amp, pi, …) are added here.
 *
 * `defaultArgs` carry the permission/approval-bypass flags each agent needs to run
 * unattended inside PI Lab: without them the CLIs block on a first-run "trust this
 * folder" / approval prompt (in a fresh worktree or on a headless summary run), so
 * a launched agent looks dead. PI Lab drives agents autonomously over the user's
 * own local repos, so these are applied to every launch. Codex's non-interactive
 * (`exec`) flags differ and are added in {@link buildNonInteractiveLaunchArgv}.
 */
export const BUILTIN_AGENTS: readonly TerminalAgent[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    command: "claude",
    detect: "claude",
    defaultArgs: ["--dangerously-skip-permissions"],
    addDirArg: "--add-dir",
    // The routes on code.claude.com/docs/en/setup (native installer first).
    installCommands: [
      "curl -fsSL https://claude.ai/install.sh | bash",
      "brew install --cask claude-code",
    ],
    about:
      "Claude Code is Anthropic's coding agent for the terminal. PI Lab needs the CLI even if you have the Claude app. Use a paid Claude plan with Claude Code access or a separately billed Anthropic API key.",
  },
  {
    id: "codex",
    label: "Codex",
    command: "codex",
    detect: "codex",
    defaultArgs: ["--dangerously-bypass-approvals-and-sandbox"],
    addDirArg: "--add-dir",
    // The routes in github.com/openai/codex (install script first).
    installCommands: [
      "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
      "npm install -g @openai/codex",
    ],
    about:
      "Codex is OpenAI's coding agent for the terminal. PI Lab needs the CLI even if you have the ChatGPT or Codex app. Sign in with ChatGPT (including Free) or use a separately billed OpenAI API key.",
  },
  {
    // Google Antigravity CLI.
    id: "gemini",
    label: "Gemini",
    command: "agy",
    detect: "agy",
    defaultArgs: ["--dangerously-skip-permissions"],
    addDirArg: "--add-dir",
    promptArg: "-i",
    // The routes on antigravity.google/docs/cli/install (install script first).
    installCommands: [
      "curl -fsSL https://antigravity.google/cli/install.sh | bash",
      "brew install --cask antigravity-cli",
    ],
    about:
      "agy is the command-line agent of Google Antigravity. PI Lab needs the CLI even if you have the Antigravity app. Use an eligible Google account (a free tier is available) or a Gemini API key.",
  },
  {
    // OpenCode, for models from other providers (OpenRouter, DeepSeek, ...).
    // `--standalone` runs a private OpenCode server for this session, so the
    // provider key and config PI Lab puts in the environment reach it (the
    // shared background server would not see them). `--auto` approves the
    // permissions the user's config does not deny. The model and provider go
    // in `OPENCODE_CONFIG_CONTENT`, not argv (see `main/setup/opencodeLaunch.ts`).
    id: "opencode",
    label: "OpenCode",
    command: "opencode",
    detect: "opencode",
    defaultArgs: ["--standalone", "--auto"],
    promptArg: "--prompt",
    // OpenCode 2's routes on opencode.ai/docs.
    installCommands: ["npm install -g @opencode/cli", "brew install anomalyco/tap/opencode-v2"],
    about:
      "OpenCode is an open-source coding agent for the terminal. PI Lab needs the CLI even if you have the desktop app. Connect a provider with your own API key or use a local model without a subscription.",
  },
] as const

/** Agent offered when the user hasn't chosen one. */
export const DEFAULT_AGENT_ID = "claude-code"

/** Look up a catalog entry by id (built-ins by default). */
export function getAgent(
  id: string,
  catalog: readonly TerminalAgent[] = BUILTIN_AGENTS,
): TerminalAgent | undefined {
  return catalog.find((agent) => agent.id === id)
}

/** All known agents (the built-ins by default). */
export function listAgents(
  catalog: readonly TerminalAgent[] = BUILTIN_AGENTS,
): readonly TerminalAgent[] {
  return catalog
}
