import type { TerminalAgent } from "@pi-lab/shared"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../testHarness"

/**
 * Real PTY launches through `sessions.start`. The catalog ids are the real
 * provider ids, but each "agent" is node printing the key variables and its
 * argv, so no provider CLI or real key is needed (stubbed agents).
 */
const PRINT_KEYS =
  "process.stdout.write('KEYS:'+JSON.stringify({a:process.env.ANTHROPIC_API_KEY??null,c:process.env.CODEX_API_KEY??null,o:process.env.OPENAI_API_KEY??null,g:process.env.GEMINI_API_KEY??null,argv:process.argv.slice(1),shell:Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(ANTHROPIC_|OPENAI_|CODEX_API|GEMINI_|GOOGLE_API|GOOGLE_GENAI|CLAUDE_CODE_(OAUTH|USE_))/.test(k)))})+':END');setInterval(()=>{},1000)"

const agentWithId = (id: string): TerminalAgent => ({
  id,
  label: id,
  command: process.execPath,
  detect: "node",
  defaultArgs: ["-e", PRINT_KEYS, "--"],
})

let h: Harness
let projectId: string

/** Fake key and token values, as if exported from the user's shell. */
const SHELL_KEYS: Record<string, string> = {
  ANTHROPIC_API_KEY: "shell-anthropic",
  ANTHROPIC_AUTH_TOKEN: "shell-auth-token",
  CLAUDE_CODE_OAUTH_TOKEN: "shell-oauth-token",
  CODEX_API_KEY: "shell-codex",
  OPENAI_API_KEY: "shell-openai",
  GEMINI_API_KEY: "shell-gemini",
  GOOGLE_API_KEY: "shell-google",
  ANTHROPIC_BASE_URL: "http://shell-proxy",
  CLAUDE_CODE_USE_BEDROCK: "1",
  CLAUDE_CODE_USE_VERTEX: "1",
  OPENAI_BASE_URL: "http://shell-openai-proxy",
  GOOGLE_GENAI_USE_VERTEXAI: "true",
}
const savedEnv: Record<string, string | undefined> = {}

beforeEach(async () => {
  for (const [name, value] of Object.entries(SHELL_KEYS)) {
    savedEnv[name] = process.env[name]
    process.env[name] = value
  }
  h = await createHarness([agentWithId("claude-code"), agentWithId("codex"), agentWithId("gemini")])
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
})

afterEach(async () => {
  await h.dispose()
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

interface SeenKeys {
  a: string | null
  c: string | null
  o: string | null
  g: string | null
  argv: string[]
  shell: Record<string, string>
}

async function launchAndReadKeys(agentId: string): Promise<SeenKeys> {
  const { sessionId } = await h.caller.sessions.start({ origin: "project", projectId, agentId })
  return readKeys(sessionId, agentId)
}

/** The key variables and argv the stub agent in `sessionId` printed; the session is then killed. */
async function readKeys(sessionId: string, agentId: string): Promise<SeenKeys> {
  const chunks: string[] = []
  const stream = await h.caller.terminal.onData({ sessionId })
  const sub = stream.subscribe({
    next: (event) => {
      if (event.type === "data") chunks.push(event.chunk)
    },
  })
  const deadline = Date.now() + 4000
  let match: RegExpMatchArray | null = null
  while (!match && Date.now() < deadline) {
    match = chunks.join("").match(/KEYS:(.*?):END/s)
    if (!match) await new Promise((resolve) => setTimeout(resolve, 10))
  }
  sub.unsubscribe()
  await h.caller.terminal.kill({ sessionId })
  if (!match?.[1]) throw new Error(`No key output from ${agentId}`)
  return JSON.parse(match[1].replace(/\r?\n/g, ""))
}

/** The session-only agy settings passed with `--settings`. */
function geminiSettings(argv: string[]): Record<string, unknown> {
  const value = argv[argv.indexOf("--settings") + 1]
  return value ? JSON.parse(value) : {}
}

test("API key picked: the saved key is passed to Claude, Codex and Gemini launches", async () => {
  await h.caller.setup.saveApiKey({ agentId: "claude-code", apiKey: "test-anthropic" })
  await h.caller.setup.saveApiKey({ agentId: "codex", apiKey: "test-openai" })
  await h.caller.setup.saveApiKey({ agentId: "gemini", apiKey: "test-gemini" })
  await h.caller.settings.updateAgents({
    launchDefaults: {
      "claude-code": { authMethod: "api-key" },
      codex: { authMethod: "api-key" },
      gemini: { authMethod: "api-key" },
    },
  })

  expect(await launchAndReadKeys("claude-code")).toMatchObject({ a: "test-anthropic" })
  expect(await launchAndReadKeys("codex")).toMatchObject({ c: "test-openai", o: "test-openai" })
  const gemini = await launchAndReadKeys("gemini")
  expect(gemini.g).toBe("test-gemini")
  expect(geminiSettings(gemini.argv)).toMatchObject({ modelProvider: "gemini" })
})

test("Subscription picked (or nothing picked): a saved key is not passed", async () => {
  await h.caller.setup.saveApiKey({ agentId: "claude-code", apiKey: "test-anthropic" })
  await h.caller.setup.saveApiKey({ agentId: "gemini", apiKey: "test-gemini" })
  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { authMethod: "subscription" } },
  })

  const claude = await launchAndReadKeys("claude-code")
  expect(claude.a).not.toBe("test-anthropic")
  const gemini = await launchAndReadKeys("gemini")
  expect(gemini.g).not.toBe("test-gemini")
  expect(geminiSettings(gemini.argv)).not.toHaveProperty("modelProvider")
})

test("API key picked but no key saved: the launch fails with a clear message", async () => {
  await h.caller.settings.updateAgents({ launchDefaults: { codex: { authMethod: "api-key" } } })
  await expect(
    h.caller.sessions.start({ origin: "project", projectId, agentId: "codex" }),
  ).rejects.toThrow(/no API key is saved/i)
})

test("Subscription picked: key and token variables from the shell are removed from the session", async () => {
  await h.caller.settings.updateAgents({
    launchDefaults: {
      "claude-code": { authMethod: "subscription" },
      codex: { authMethod: "subscription" },
      gemini: { authMethod: "subscription" },
    },
  })
  expect((await launchAndReadKeys("claude-code")).shell).toEqual({
    // Other providers' variables are not touched by the Claude launch.
    CODEX_API_KEY: "shell-codex",
    OPENAI_API_KEY: "shell-openai",
    GEMINI_API_KEY: "shell-gemini",
    GOOGLE_API_KEY: "shell-google",
    OPENAI_BASE_URL: "http://shell-openai-proxy",
    GOOGLE_GENAI_USE_VERTEXAI: "true",
  })
  const codex = (await launchAndReadKeys("codex")).shell
  for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"])
    expect(codex).not.toHaveProperty(name)
  const gemini = (await launchAndReadKeys("gemini")).shell
  for (const name of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI"])
    expect(gemini).not.toHaveProperty(name)
})

test("Nothing picked counts as Subscription: key variables from the shell are removed", async () => {
  const claude = (await launchAndReadKeys("claude-code")).shell
  expect(claude).not.toHaveProperty("ANTHROPIC_API_KEY")
  expect(claude).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN")
})

test("Use my shell's settings: the shell's variables pass through unchanged", async () => {
  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { authMethod: "shell-key" } },
  })
  expect((await launchAndReadKeys("claude-code")).shell).toMatchObject({
    ANTHROPIC_API_KEY: "shell-anthropic",
    ANTHROPIC_BASE_URL: "http://shell-proxy",
  })
})

test("Use my shell's settings with no key in the shell: the launch fails with a clear message", async () => {
  await h.caller.settings.updateAgents({
    launchDefaults: { gemini: { authMethod: "shell-key" } },
  })
  delete process.env.GEMINI_API_KEY
  delete process.env.GOOGLE_API_KEY
  delete process.env.GOOGLE_GENAI_USE_VERTEXAI
  await expect(
    h.caller.sessions.start({ origin: "project", projectId, agentId: "gemini" }),
  ).rejects.toThrow(/none of these variables.*GEMINI_API_KEY/s)
})

test("Shell key warning: lists variable names for an agent on Subscription, until dismissed or switched", async () => {
  const warnings = async () => h.caller.setup.shellKeyWarnings()
  const claude = (await warnings()).find((w) => w.agentId === "claude-code")
  expect(claude?.variables).toEqual(
    expect.arrayContaining(["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL"]),
  )
  expect(JSON.stringify(await warnings())).not.toContain("shell-anthropic")

  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { shellKeyWarningDismissed: true } },
  })
  expect((await warnings()).find((w) => w.agentId === "claude-code")).toBeUndefined()

  await h.caller.settings.updateAgents({
    launchDefaults: { codex: { authMethod: "shell-key" } },
  })
  expect((await warnings()).find((w) => w.agentId === "codex")).toBeUndefined()
})

test("Starting an agent on Subscription reports the shell variables it removed", async () => {
  const started = await h.caller.sessions.start({
    origin: "project",
    projectId,
    agentId: "claude-code",
  })
  expect(started.shellKeyWarning).toEqual(expect.arrayContaining(["ANTHROPIC_API_KEY"]))
  await h.caller.terminal.kill({ sessionId: started.sessionId })
})

test("Subscription with an older pty-daemon that ignores unsetEnv: login shell keys still do not reach the session", async () => {
  // The login shell has the keys; the daemon's own environment does not (as under launchd).
  await h.dispose()
  for (const name of Object.keys(SHELL_KEYS)) delete process.env[name]
  h = await createHarness(
    [agentWithId("claude-code"), agentWithId("codex"), agentWithId("gemini")],
    {
      getAgentLaunchEnvironment: async () => ({
        ...(process.env as Record<string, string>),
        ...SHELL_KEYS,
      }),
    },
  )
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  // Mocked: a protocol 4 daemon, adopted after an update, does not know `unsetEnv`.
  const spawn = h.client.spawn.bind(h.client)
  h.client.spawn = (params) => spawn({ ...params, unsetEnv: undefined })

  const started = await h.caller.sessions.start({
    origin: "project",
    projectId,
    agentId: "claude-code",
  })
  const fromStart = (await readKeys(started.sessionId, "claude-code")).shell
  expect(fromStart).not.toHaveProperty("ANTHROPIC_API_KEY")
  expect(fromStart).not.toHaveProperty("ANTHROPIC_BASE_URL")

  const { sessionId } = await h.caller.workspaces.launchAgent({
    workspaceId: started.workspaceId,
    agentId: "codex",
    cols: 80,
    rows: 24,
  })
  const fromWorkspace = (await readKeys(sessionId, "codex")).shell
  expect(fromWorkspace).not.toHaveProperty("OPENAI_API_KEY")
  expect(fromWorkspace).not.toHaveProperty("OPENAI_BASE_URL")
})

test("markers of an agent session PI Lab was started from do not reach launched agents", async () => {
  // PI Lab started from inside a Claude Code or Codex session inherits its markers;
  // Claude Code then turns transcript saving off ("inherited CLAUDE_CODE_CHILD_SESSION").
  const markers = {
    CLAUDECODE: "1",
    CLAUDE_CODE_CHILD_SESSION: "1",
    CLAUDE_CODE_ENTRYPOINT: "cli",
    CODEX_THREAD_ID: "parent-thread",
  }
  const kept = { CLAUDE_CONFIG_DIR: "/tmp/kept-claude-config" }
  for (const [name, value] of Object.entries({ ...markers, ...kept })) {
    savedEnv[name] = process.env[name]
    process.env[name] = value
  }
  await h.dispose()
  const printEnv = `process.stdout.write('KEYS:'+JSON.stringify({shell:Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(CLAUDECODE|CLAUDE_CODE_CHILD_SESSION|CLAUDE_CODE_ENTRYPOINT|CODEX_THREAD_ID|CLAUDE_CONFIG_DIR)$/.test(k)))})+':END');setInterval(()=>{},1000)`
  h = await createHarness(
    ["claude-code", "codex"].map((id) => ({
      ...agentWithId(id),
      defaultArgs: ["-e", printEnv, "--"],
    })),
  )
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  for (const agentId of ["claude-code", "codex"]) {
    expect((await launchAndReadKeys(agentId)).shell).toEqual(kept)
  }
})
