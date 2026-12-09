import type { TerminalAgent } from "@pi-lab/shared"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../testHarness"

/**
 * "Use my shell's settings": the login shell is stood in for by two objects, the
 * cached environment agents launch with and the one a fresh read would give, so
 * the test sees when the cache is refreshed. Stub agents (node printing its env).
 */
const PRINT_ENV =
  "process.stdout.write('ENV:'+JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(ANTHROPIC_|CLAUDE_CODE_USE_|AWS_BEARER)/.test(k))))+':END');setInterval(()=>{},1000)"
const claude: TerminalAgent = {
  id: "claude-code",
  label: "claude-code",
  command: process.execPath,
  detect: "node",
  defaultArgs: ["-e", PRINT_ENV, "--"],
}
const NAMES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "AWS_BEARER_TOKEN_BEDROCK",
]

let h: Harness
let projectId: string
let cached: Record<string, string>
let fresh: Record<string, string>
let refreshes: number
const saved: Record<string, string | undefined> = {}

beforeEach(async () => {
  for (const name of NAMES) {
    saved[name] = process.env[name]
    delete process.env[name]
  }
  cached = { PATH: process.env.PATH ?? "" }
  fresh = { PATH: process.env.PATH ?? "" }
  refreshes = 0
  h = await createHarness([claude], {
    getAgentLaunchEnvironment: async () => cached,
    refreshAgentLaunchEnvironment: async () => {
      refreshes += 1
      cached = { ...fresh }
      return cached
    },
  })
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { authMethod: "shell-key" } },
  })
})

afterEach(async () => {
  await h.dispose()
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

async function launchAndReadEnv(): Promise<Record<string, string>> {
  const { sessionId } = await h.caller.sessions.start({
    origin: "project",
    projectId,
    agentId: "claude-code",
  })
  const chunks: string[] = []
  const sub = (await h.caller.terminal.onData({ sessionId })).subscribe({
    next: (event) => {
      if (event.type === "data") chunks.push(event.chunk)
    },
  })
  const deadline = Date.now() + 4000
  let match: RegExpMatchArray | null = null
  while (!match && Date.now() < deadline) {
    match = chunks.join("").match(/ENV:(.*?):END/s)
    if (!match) await new Promise((resolve) => setTimeout(resolve, 10))
  }
  sub.unsubscribe()
  await h.caller.terminal.kill({ sessionId })
  if (!match?.[1]) throw new Error("No env output")
  return JSON.parse(match[1].replace(/\r?\n/g, ""))
}

test("a shell with only routing variables (Bedrock) satisfies the shell choice and passes through", async () => {
  cached = { ...cached, CLAUDE_CODE_USE_BEDROCK: "1", AWS_BEARER_TOKEN_BEDROCK: "fake-bearer" }
  expect(await launchAndReadEnv()).toEqual({
    CLAUDE_CODE_USE_BEDROCK: "1",
    AWS_BEARER_TOKEN_BEDROCK: "fake-bearer",
  })
  expect(refreshes).toBe(0)
})

test("a shell with none of the provider's variables: the shell is read again, then the launch fails", async () => {
  await expect(
    h.caller.sessions.start({ origin: "project", projectId, agentId: "claude-code" }),
  ).rejects.toThrow(/none of these variables.*ANTHROPIC_API_KEY/s)
  expect(refreshes).toBe(1)
})

test("a variable added to the shell after the cache was read is picked up before failing", async () => {
  fresh = { ...fresh, ANTHROPIC_API_KEY: "fake-new-key" }
  expect(await launchAndReadEnv()).toEqual({ ANTHROPIC_API_KEY: "fake-new-key" })
  expect(refreshes).toBe(1)
})

test("a Subscription launch uses the cache and does not read the shell again", async () => {
  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { authMethod: "subscription" } },
  })
  cached = { ...cached, ANTHROPIC_API_KEY: "fake-cached" }
  expect(await launchAndReadEnv()).toEqual({})
  expect(refreshes).toBe(0)
})

test("the shell key warning reads the shell again each time it is asked", async () => {
  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { authMethod: "subscription" } },
  })
  expect(await h.caller.setup.shellKeyWarnings()).toEqual([])
  fresh = { ...fresh, ANTHROPIC_BASE_URL: "http://proxy.invalid" }
  expect(await h.caller.setup.shellKeyWarnings()).toEqual([
    { agentId: "claude-code", variables: ["ANTHROPIC_BASE_URL"] },
  ])
  expect(refreshes).toBe(2)
})
