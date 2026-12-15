import type { TerminalAgent } from "@pi-lab/shared"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../testHarness"

/**
 * Claude Code and Codex on "Other provider", launched through `sessions.start`
 * in a real PTY. Both agents are stubs: node printing the provider variables
 * PI Lab sets and its argv (no real Claude Code or Codex, no real key).
 */
const PRINT_ENV =
  "const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(ANTHROPIC_|CLAUDE_CODE_SUBAGENT_MODEL$|CLAUDE_CODE_OAUTH_TOKEN$|PI_LAB_PROVIDER_API_KEY$|OPENAI_|CODEX_API_KEY$)/.test(k)));process.stdout.write('ENV:'+JSON.stringify({env,argv:process.argv.slice(1)})+':END');setInterval(()=>{},1000)"

function stub(id: string, label: string): TerminalAgent {
  return {
    id,
    label,
    command: process.execPath,
    detect: "node",
    defaultArgs: ["-e", PRINT_ENV, "--"],
    addDirArg: "--add-dir",
  }
}

/** As if exported in the user's shell. */
const SHELL: Record<string, string> = {
  ANTHROPIC_API_KEY: "shell-anthropic",
  ANTHROPIC_BASE_URL: "https://shell-proxy.example",
  CLAUDE_CODE_OAUTH_TOKEN: "shell-oauth",
  OPENAI_API_KEY: "shell-openai",
  OPENAI_BASE_URL: "https://shell-openai.example",
}
const saved: Record<string, string | undefined> = {}

let h: Harness
let projectId: string

beforeEach(async () => {
  for (const [name, value] of Object.entries(SHELL)) {
    saved[name] = process.env[name]
    process.env[name] = value
  }
  h = await createHarness([stub("claude-code", "Claude Code"), stub("codex", "Codex")])
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
})

afterEach(async () => {
  await h.dispose()
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

interface Seen {
  env: Record<string, string>
  argv: string[]
}

/** What the stub printed; the session is then killed. */
async function launch(agentId: string): Promise<Seen> {
  const { sessionId } = await h.caller.sessions.start({
    origin: "project",
    projectId,
    agentId,
    prompt: "hello",
  })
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
    match = chunks.join("").match(/ENV:(.*?):END/s)
    if (!match) await new Promise((resolve) => setTimeout(resolve, 10))
  }
  sub.unsubscribe()
  await h.caller.terminal.kill({ sessionId })
  if (!match?.[1]) throw new Error(`No output from the ${agentId} stub`)
  return JSON.parse(match[1].replace(/\r?\n/g, "")) as Seen
}

const MODEL = "recursive/flint-v1.1:free"

test("Claude Code on OpenRouter: Anthropic-style address, key only in ANTHROPIC_AUTH_TOKEN, the model everywhere, shell keys removed", async () => {
  await h.caller.providers.saveKey({ providerId: "openrouter", apiKey: "test-openrouter-key" })
  await h.caller.settings.updateAgents({
    launchDefaults: {
      "claude-code": { authMethod: "other-provider", provider: "openrouter", model: MODEL },
    },
  })
  const seen = await launch("claude-code")
  expect(seen.env).toEqual({
    ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
    ANTHROPIC_AUTH_TOKEN: "test-openrouter-key",
    ANTHROPIC_MODEL: MODEL,
    ANTHROPIC_DEFAULT_OPUS_MODEL: MODEL,
    ANTHROPIC_DEFAULT_SONNET_MODEL: MODEL,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL,
    ANTHROPIC_DEFAULT_FABLE_MODEL: MODEL,
    CLAUDE_CODE_SUBAGENT_MODEL: MODEL,
    // Codex's variables are not Claude Code's business.
    OPENAI_API_KEY: "shell-openai",
    OPENAI_BASE_URL: "https://shell-openai.example",
  })
  expect(JSON.stringify(seen.argv)).not.toContain("test-openrouter-key")
  expect(seen.argv[seen.argv.indexOf("--model") + 1]).toBe(MODEL)
  expect(seen.argv.at(-1)).toBe("hello")
})

test.each([
  ["deepseek", "https://api.deepseek.com/anthropic"],
  ["zai", "https://api.z.ai/api/anthropic"],
  ["kimi", "https://api.moonshot.ai/anthropic"],
])("Claude Code on preset %s uses its Anthropic-style address", async (provider, address) => {
  await h.caller.providers.saveKey({ providerId: provider, apiKey: `test-${provider}-key` })
  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { authMethod: "other-provider", provider, model: "m-1" } },
  })
  const seen = await launch("claude-code")
  expect(seen.env.ANTHROPIC_BASE_URL).toBe(address)
  expect(seen.env.ANTHROPIC_AUTH_TOKEN).toBe(`test-${provider}-key`)
})

test("Claude Code on Local (Ollama): no key, a stand-in token so Claude Code does not ask for a login", async () => {
  await h.caller.settings.updateAgents({
    launchDefaults: {
      "claude-code": { authMethod: "other-provider", provider: "ollama", model: "qwen3:8b" },
    },
  })
  const seen = await launch("claude-code")
  expect(seen.env.ANTHROPIC_BASE_URL).toBe("http://localhost:11434")
  expect(seen.env.ANTHROPIC_AUTH_TOKEN).toBe("pi-lab-no-key")
  expect(seen.env.ANTHROPIC_API_KEY).toBeUndefined()
})

test("Claude Code on Custom: the key saved for the address goes there, and a new address does not get the old key", async () => {
  await h.caller.providers.saveKey({
    providerId: "custom",
    providerUrl: "https://gateway.example/anthropic",
    apiKey: "test-custom-key",
  })
  await h.caller.settings.updateAgents({
    launchDefaults: {
      "claude-code": {
        authMethod: "other-provider",
        provider: "custom",
        providerUrl: "https://gateway.example/anthropic/",
        model: "coder-1",
      },
    },
  })
  const seen = await launch("claude-code")
  expect(seen.env.ANTHROPIC_BASE_URL).toBe("https://gateway.example/anthropic")
  expect(seen.env.ANTHROPIC_AUTH_TOKEN).toBe("test-custom-key")

  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { providerUrl: "https://other-host.example" } },
  })
  const moved = await launch("claude-code")
  expect(moved.env.ANTHROPIC_BASE_URL).toBe("https://other-host.example")
  expect(moved.env.ANTHROPIC_AUTH_TOKEN).toBe("pi-lab-no-key")
  expect(JSON.stringify(moved)).not.toContain("test-custom-key")
})

test("Codex on OpenRouter: a custom model provider in -c flags, the key only in its env_key variable", async () => {
  await h.caller.providers.saveKey({ providerId: "openrouter", apiKey: "test-openrouter-key" })
  await h.caller.settings.updateAgents({
    launchDefaults: {
      codex: { authMethod: "other-provider", provider: "openrouter", model: MODEL },
    },
  })
  const seen = await launch("codex")
  expect(seen.env.PI_LAB_PROVIDER_API_KEY).toBe("test-openrouter-key")
  // The shell's OpenAI key and address are removed.
  expect(Object.keys(seen.env).filter((name) => /^(OPENAI_|CODEX_)/.test(name))).toEqual([])
  expect(JSON.stringify(seen.argv)).not.toContain("test-openrouter-key")
  const configs = seen.argv.flatMap((arg, index) => (seen.argv[index - 1] === "-c" ? [arg] : []))
  expect(configs).toEqual([
    'model_providers.pi-lab={ name = "OpenRouter (PI Lab)", base_url = "https://openrouter.ai/api/v1", env_key = "PI_LAB_PROVIDER_API_KEY" }',
    'model_provider="pi-lab"',
  ])
  expect(seen.argv[seen.argv.indexOf("--model") + 1]).toBe(MODEL)
  expect(seen.argv.at(-1)).toBe("hello")
})

test("a provider that does not work with the agent, or a missing key or model, fails the launch with a message", async () => {
  await h.caller.providers.saveKey({ providerId: "zai", apiKey: "test-zai-key" })
  await h.caller.settings.updateAgents({
    launchDefaults: { codex: { authMethod: "other-provider", provider: "zai", model: "glm" } },
  })
  await expect(launch("codex")).rejects.toThrow(/GLM \/ Z\.ai does not work with Codex/)
  await h.caller.settings.updateAgents({
    launchDefaults: { codex: { provider: "deepseek" } },
  })
  await expect(launch("codex")).rejects.toThrow(/no key is saved for DeepSeek/)
  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { authMethod: "other-provider", provider: "zai" } },
  })
  await expect(launch("claude-code")).rejects.toThrow(/pick a model/i)
})

test("Subscription after Other provider still removes the shell's key and routing variables", async () => {
  await h.caller.providers.saveKey({ providerId: "openrouter", apiKey: "test-openrouter-key" })
  await h.caller.settings.updateAgents({
    launchDefaults: {
      "claude-code": { authMethod: "other-provider", provider: "openrouter", model: MODEL },
    },
  })
  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { authMethod: "subscription", model: "" } },
  })
  const seen = await launch("claude-code")
  expect(seen.env.ANTHROPIC_BASE_URL).toBeUndefined()
  expect(seen.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
  expect(seen.env.ANTHROPIC_API_KEY).toBeUndefined()
  expect(seen.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  expect(seen.env.ANTHROPIC_MODEL).toBeUndefined()
})
