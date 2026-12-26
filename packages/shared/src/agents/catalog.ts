/** Registry of external CLI coding agents PI Lab can launch. */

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
 * Agents shipped by default.
 * Permission flags are added only for explicit choices at launch.
 */
export const BUILTIN_AGENTS: readonly TerminalAgent[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    command: "claude",
    detect: "claude",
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
    defaultArgs: ["--standalone"],
    promptArg: "--prompt",
    // OpenCode 2's routes on opencode.ai/docs.
    installCommands: ["npm install -g @opencode/cli", "brew install anomalyco/tap/opencode-v2"],
    about:
      "OpenCode is an open-source coding agent for the terminal. PI Lab needs the CLI even if you have the desktop app. Connect a provider with your own API key or use a local model without a subscription.",
  },
  {
    id: "pi",
    label: "Pi",
    command: "pi",
    detect: "pi",
    promptArg: "--",
    installCommands: [
      "curl -fsSL https://pi.dev/install.sh | sh",
      "npm install -g --ignore-scripts @earendil-works/pi-coding-agent",
    ],
    about:
      "Pi is a terminal coding agent with a choice of model providers. PI Lab needs the Pi CLI to start chats and run tasks.",
  },
  {
    id: "omp",
    label: "Oh My Pi",
    command: "omp",
    detect: "omp",
    promptArg: "--",
    installCommands: ["curl -fsSL https://omp.sh/install | sh"],
    about:
      "Oh My Pi is a coding agent based on Pi. PI Lab needs the omp CLI to start chats and run tasks.",
  },
] as const

/** Pi and Oh My Pi share the same session and provider flags. */
export function isPiAgent(id: string): id is "pi" | "omp" {
  return id === "pi" || id === "omp"
}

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
