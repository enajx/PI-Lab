import { isPiAgent, type TerminalAgent } from "@pi-lab/shared"
import type { AgentExecutableResolver } from "../agents/executable"
import { parsePiModels, piModelArgs } from "../agents/piModels"
import type { SetupProbe, SetupProbeOutput } from "./probe"

export type SetupConnectionState = "missing" | "authenticated" | "unauthenticated" | "error"

/** Agents the setup wizard checks; other catalog entries stay out of setup. */
export const SETUP_HARNESS_IDS = [
  "claude-code",
  "codex",
  "gemini",
  "opencode",
  "pi",
  "omp",
] as const
export type SetupHarnessId = (typeof SETUP_HARNESS_IDS)[number]

export interface HarnessSetupStatus {
  id: SetupHarnessId
  label: string
  executable: string
  configured?: boolean
  /** Whether the CLI has a shell credential or routing variable. No values are sent. */
  shellConfigured?: boolean
  desktopApp?: string
  state: SetupConnectionState
  method?: string
  account?: string
  plan?: string
  message?: string
}

export interface GitHubSetupStatus {
  executable: string
  state: SetupConnectionState
  account?: string
  connectivity: "available" | "unavailable" | "unchecked"
  message?: string
}

export interface SetupStatusDependencies {
  resolveExecutable: AgentExecutableResolver
  probe: SetupProbe
  environment: Record<string, string>
}

const SUPPORTED_HARNESS_IDS = new Set<string>(SETUP_HARNESS_IDS)

/**
 * Status command per agent. `agy` (Gemini) has no auth command; `agy models`
 * needs a sign-in. OpenCode lists its logins with a private server
 * (`--standalone`), so the check never starts its shared background server.
 */
const STATUS_ARGS: Readonly<Record<SetupHarnessId, string[]>> = {
  "claude-code": ["auth", "status", "--json"],
  codex: ["login", "status"],
  gemini: ["models"],
  opencode: ["auth", "list", "--standalone", "--format", "json"],
  pi: piModelArgs("pi"),
  omp: piModelArgs("omp"),
}

/**
 * Each agent's own login command (checked with each CLI's help, 2026-12-15).
 * PI Lab runs it in a PTY so the user sees the CLI; the CLI keeps the login,
 * PI Lab never reads it. OpenCode's runs with a private server, like its
 * status check, so it never starts OpenCode's shared background server.
 */
export const LOGIN_ARGS: Readonly<Record<SetupHarnessId, string[]>> = {
  "claude-code": ["auth", "login"],
  codex: ["login"],
  gemini: ["login"],
  opencode: ["auth", "login", "--standalone"],
  // Pi asks for the provider in its interactive /login menu.
  pi: [],
  omp: ["login"],
}

/** Detect the production harnesses; test/future catalog entries stay out of setup. */
export async function detectHarnesses(
  catalog: readonly TerminalAgent[],
  overrides: Record<string, string>,
  dependencies: SetupStatusDependencies,
): Promise<HarnessSetupStatus[]> {
  return Promise.all(
    catalog
      .filter((agent): agent is TerminalAgent & { id: SetupHarnessId } =>
        SUPPORTED_HARNESS_IDS.has(agent.id),
      )
      .map((agent) => detectHarness(agent, overrides[agent.id], dependencies)),
  )
}

async function detectHarness(
  agent: TerminalAgent & { id: SetupHarnessId },
  override: string | undefined,
  dependencies: SetupStatusDependencies,
): Promise<HarnessSetupStatus> {
  const candidate = override?.trim() || agent.command
  const executable = await dependencies.resolveExecutable(candidate)
  if (!executable) {
    return { id: agent.id, label: agent.label, executable: candidate, state: "missing" }
  }

  if (agent.id === "opencode") {
    const tooOld = await opencodeTooOld(executable, dependencies)
    if (tooOld)
      return { id: agent.id, label: agent.label, executable, state: "error", message: tooOld }
  }
  const output = await dependencies.probe({
    command: executable,
    args: STATUS_ARGS[agent.id],
    ...(isPiAgent(agent.id) ? { maxOutputBytes: 4 * 1024 * 1024 } : {}),
    env: dependencies.environment,
  })
  if (agent.id === "claude-code") return parseClaudeStatus(agent.label, executable, output)
  if (agent.id === "codex") return parseCodexStatus(agent.label, executable, output)
  if (agent.id === "opencode") return parseOpencodeStatus(agent.label, executable, output)
  if (isPiAgent(agent.id)) {
    const base = { id: agent.id, label: agent.label, executable }
    if (output.timedOut) return { ...base, state: "error", message: "Status check timed out" }
    const failed = {
      ...base,
      state: "error" as const,
      message: `Could not read ${agent.label} models`,
    }
    if (output.code !== 0) return failed
    try {
      // Oh My Pi lists the built-in Apple model even before the first login.
      const configured = parsePiModels(agent.id, output.stdout).some(
        (model) => agent.id === "pi" || model.id !== "apple/on-device",
      )
      if (agent.id === "pi" && !configured && !output.stdout.includes("No models available")) {
        return failed
      }
      return { ...base, state: configured ? "authenticated" : "unauthenticated" }
    } catch {
      return failed
    }
  }
  return parseGeminiStatus(agent.label, executable, output)
}

function parseClaudeStatus(
  label: string,
  executable: string,
  output: SetupProbeOutput,
): HarnessSetupStatus {
  const base = { id: "claude-code" as const, label, executable }
  if (output.timedOut) return { ...base, state: "error", message: "Status check timed out" }

  let parsed: unknown
  try {
    parsed = JSON.parse(output.stdout)
  } catch {
    return output.code === 0
      ? { ...base, state: "error", message: "Claude Code returned an unknown status" }
      : { ...base, state: "unauthenticated" }
  }
  if (!isRecord(parsed) || typeof parsed.loggedIn !== "boolean") {
    return { ...base, state: "error", message: "Claude Code returned an unknown status" }
  }
  if (!parsed.loggedIn) {
    return {
      ...base,
      state: "unauthenticated",
      method: safeAuthMethod(parsed.authMethod),
    }
  }
  return {
    ...base,
    state: "authenticated",
    method: safeAuthMethod(parsed.authMethod) ?? safeAuthMethod(parsed.apiProvider),
    account: safeEmail(parsed.email) ?? safeEmail(parsed.account),
    plan: safePlan(parsed.subscriptionType) ?? safePlan(parsed.subscription),
  }
}

function parseCodexStatus(
  label: string,
  executable: string,
  output: SetupProbeOutput,
): HarnessSetupStatus {
  const base = { id: "codex" as const, label, executable }
  if (output.timedOut) return { ...base, state: "error", message: "Status check timed out" }
  const normalized = `${output.stdout}\n${output.stderr}`.trim().toLowerCase()
  if (normalized.includes("not logged in") || output.code !== 0) {
    return { ...base, state: "unauthenticated" }
  }
  if (normalized.includes("logged in")) {
    const method = normalized.includes("chatgpt")
      ? "ChatGPT"
      : normalized.includes("api key")
        ? "API key"
        : normalized.includes("access token")
          ? "Access token"
          : undefined
    return { ...base, state: "authenticated", ...(method ? { method } : {}) }
  }
  return { ...base, state: "error", message: "Codex returned an unknown status" }
}

/** `agy models` exits 0 with a model list when signed in, non-zero with "Please sign in" when not. */
function parseGeminiStatus(
  label: string,
  executable: string,
  output: SetupProbeOutput,
): HarnessSetupStatus {
  const base = { id: "gemini" as const, label, executable }
  if (output.timedOut) return { ...base, state: "error", message: "Status check timed out" }
  if (output.code === 0) return { ...base, state: "authenticated" }
  const normalized = `${output.stdout}\n${output.stderr}`.toLowerCase()
  if (normalized.includes("sign in")) return { ...base, state: "unauthenticated" }
  return { ...base, state: "error", message: "Gemini returned an unknown status" }
}

/**
 * PI Lab launches OpenCode with flags and config of OpenCode 2 (`--standalone`,
 * `--auto`, `providers`, `plugins`), which OpenCode 1 does not know. A message
 * when `opencode --version` names a major version below 2, else null (also when
 * the version cannot be read: the status check then reports what it finds).
 */
async function opencodeTooOld(
  executable: string,
  dependencies: SetupStatusDependencies,
): Promise<string | null> {
  const output = await dependencies.probe({
    command: executable,
    args: ["--version"],
    env: dependencies.environment,
  })
  const version = /(\d+)\.(\d+)\.(\d+)/.exec(output.stdout)
  if (!version || Number(version[1]) >= 2) return null
  return `PI Lab needs OpenCode 2 or later; this is ${version[0]}. Update it with npm install -g @opencode/cli or brew install anomalyco/tap/opencode-v2.`
}

/**
 * `opencode auth list --format json` prints the providers OpenCode can use
 * (saved logins and provider variables in the environment) as
 * `[{ id, name, connections }]`; an empty list means none. The account shown
 * is the providers' names.
 */
function parseOpencodeStatus(
  label: string,
  executable: string,
  output: SetupProbeOutput,
): HarnessSetupStatus {
  const base = { id: "opencode" as const, label, executable }
  if (output.timedOut) return { ...base, state: "error", message: "Status check timed out" }
  let parsed: unknown
  try {
    parsed = JSON.parse(output.stdout)
  } catch {
    parsed = null
  }
  if (output.code !== 0 || !Array.isArray(parsed)) {
    return { ...base, state: "error", message: "OpenCode returned an unknown status" }
  }
  if (parsed.length === 0) return { ...base, state: "unauthenticated" }
  const names = parsed
    .map((entry) =>
      isRecord(entry) && typeof entry.name === "string" ? printable(entry.name) : "",
    )
    .filter((name) => name.length > 0)
  const account = names.join(", ").slice(0, 160)
  return { ...base, state: "authenticated", ...(account ? { account } : {}) }
}

/** Detect `gh` independently; it is optional and never blocks setup completion. */
export async function detectGitHub(
  dependencies: SetupStatusDependencies,
): Promise<GitHubSetupStatus> {
  const executable = await dependencies.resolveExecutable("gh")
  if (!executable) {
    return {
      executable: "gh",
      state: "missing",
      connectivity: "unchecked",
    }
  }
  const output = await dependencies.probe({
    command: executable,
    args: ["auth", "status", "--active", "--hostname", "github.com", "--json", "hosts"],
    env: dependencies.environment,
  })
  if (output.timedOut) {
    return {
      executable,
      state: "error",
      connectivity: "unavailable",
      message: "GitHub status check timed out",
    }
  }
  const account = parseGitHubAccount(output.stdout)
  if (output.code !== 0 || !account) {
    return {
      executable,
      state: "unauthenticated",
      connectivity: output.code === 0 ? "unavailable" : "unchecked",
    }
  }
  return {
    executable,
    state: "authenticated",
    account,
    connectivity: "available",
  }
}

function parseGitHubAccount(source: string): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    return undefined
  }
  if (!isRecord(parsed) || !isRecord(parsed.hosts)) return undefined
  const github = parsed.hosts["github.com"]
  if (!Array.isArray(github)) return undefined
  const active = github.find((entry) => isRecord(entry) && entry.active === true)
  if (!isRecord(active) || active.state !== "success") return undefined
  return safeGitHubLogin(active.login)
}

const AUTH_METHODS: Readonly<Record<string, string>> = {
  "claude.ai": "Claude.ai",
  oauth: "OAuth",
  console: "Anthropic Console",
  apikey: "API key",
  "api key": "API key",
  firstparty: "First party",
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
  chatgpt: "ChatGPT",
  none: "None",
}

const PLAN_LABELS: Readonly<Record<string, string>> = {
  free: "Free",
  pro: "Pro",
  max: "Max",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
  console: "Console/API billing",
  api: "API billing",
}

function safeAuthMethod(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  return AUTH_METHODS[printable(value).trim().toLowerCase()]
}

function safePlan(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  return PLAN_LABELS[printable(value).trim().toLowerCase()]
}

function safeEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const clean = printable(value).trim().slice(0, 160)
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(clean) ? clean : undefined
}

function safeGitHubLogin(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const clean = value.trim()
  return /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/iu.test(clean) ? clean : undefined
}

function printable(value: string): string {
  return Array.from(value)
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0
      return code >= 32 && code !== 127
    })
    .join("")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
