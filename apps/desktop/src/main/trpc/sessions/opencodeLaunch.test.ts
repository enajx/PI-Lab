import { existsSync } from "node:fs"
import { join } from "node:path"
import type { TerminalAgent } from "@pi-lab/shared"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../testHarness"

/**
 * OpenCode launches through `sessions.start` in a real PTY. The "opencode"
 * agent is a stub: node printing the variables PI Lab sets for OpenCode and
 * its argv (no real OpenCode, no real key).
 */
const PRINT_ENV =
  "process.stdout.write('ENV:'+JSON.stringify({key:process.env.PI_LAB_PROVIDER_API_KEY??null,config:process.env.OPENCODE_CONFIG_CONTENT??null,openrouter:process.env.OPENROUTER_API_KEY??null,argv:process.argv.slice(1)})+':END');setInterval(()=>{},1000)"

const STUB: TerminalAgent = {
  id: "opencode",
  label: "OpenCode",
  command: process.execPath,
  detect: "node",
  defaultArgs: ["-e", PRINT_ENV, "--"],
  promptArg: "--prompt",
}

let h: Harness
let projectId: string
const savedOpenRouter = process.env.OPENROUTER_API_KEY

beforeEach(async () => {
  // As if exported in the user's shell.
  process.env.OPENROUTER_API_KEY = "shell-openrouter"
  h = await createHarness([STUB])
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
})

afterEach(async () => {
  await h.dispose()
  if (savedOpenRouter === undefined) delete process.env.OPENROUTER_API_KEY
  else process.env.OPENROUTER_API_KEY = savedOpenRouter
})

interface Seen {
  key: string | null
  config: Record<string, unknown> | null
  openrouter: string | null
  argv: string[]
}

/** What the stub printed; the session is then killed. */
async function launch(prompt?: string): Promise<Seen> {
  const { sessionId } = await h.caller.sessions.start({
    origin: "project",
    projectId,
    agentId: "opencode",
    ...(prompt ? { prompt } : {}),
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
  if (!match?.[1]) throw new Error("No output from the OpenCode stub")
  const seen = JSON.parse(match[1].replace(/\r?\n/g, "")) as Omit<Seen, "config"> & {
    config: string | null
  }
  return { ...seen, config: seen.config === null ? null : JSON.parse(seen.config) }
}

test("provider and key saved in PI Lab: the key is only in the environment, the provider and model in OpenCode's inline config", async () => {
  await h.caller.providers.saveKey({ providerId: "openrouter", apiKey: "test-openrouter-key" })
  await h.caller.settings.updateAgents({
    launchDefaults: {
      opencode: {
        authMethod: "api-key",
        provider: "openrouter",
        model: "recursive/flint-v1.1:free",
      },
    },
  })
  const seen = await launch("hello")
  expect(seen.key).toBe("test-openrouter-key")
  expect(JSON.stringify(seen.argv)).not.toContain("test-openrouter-key")
  expect(JSON.stringify(seen.config)).not.toContain("test-openrouter-key")
  expect(seen.config).toMatchObject({
    model: "openrouter/recursive/flint-v1.1:free",
    providers: {
      openrouter: {
        settings: {
          baseURL: "https://openrouter.ai/api/v1",
          apiKey: "{env:PI_LAB_PROVIDER_API_KEY}",
        },
        models: { "recursive/flint-v1.1:free": {} },
      },
    },
  })
  // The state plugin is passed at launch, never written into the user's OpenCode config.
  const plugins = seen.config?.plugins as string[]
  expect(plugins).toHaveLength(1)
  expect(existsSync(join(plugins[0] ?? "", "index.js"))).toBe(true)
  // Its own conversation id, and the prompt.
  expect(seen.argv[seen.argv.indexOf("--session") + 1]).toMatch(/^ses_[0-9a-f]{32}$/)
  expect(seen.argv.slice(-2)).toEqual(["--prompt", "hello"])
})

test("Local (Ollama): no key, OpenCode's ollama provider at the local address", async () => {
  await h.caller.settings.updateAgents({
    launchDefaults: { opencode: { authMethod: "api-key", provider: "ollama", model: "qwen3:8b" } },
  })
  const seen = await launch()
  expect(seen.key).toBeNull()
  expect(seen.config).toMatchObject({
    model: "ollama/qwen3:8b",
    providers: { ollama: { settings: { baseURL: "http://localhost:11434/v1" } } },
  })
  expect(JSON.stringify(seen.config)).not.toContain("apiKey")
})

test("Custom: an OpenAI-compatible provider at the address entered", async () => {
  await h.caller.providers.saveKey({
    providerId: "custom",
    providerUrl: "https://llm.example/v1",
    apiKey: "test-custom-key",
  })
  await h.caller.settings.updateAgents({
    launchDefaults: {
      opencode: {
        authMethod: "api-key",
        provider: "custom",
        providerUrl: "https://llm.example/v1",
        model: "coder-1",
      },
    },
  })
  const seen = await launch()
  expect(seen.key).toBe("test-custom-key")
  expect(seen.config).toMatchObject({
    model: "pi-lab-custom/coder-1",
    providers: {
      "pi-lab-custom": {
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: "https://llm.example/v1", apiKey: "{env:PI_LAB_PROVIDER_API_KEY}" },
        models: { "coder-1": {} },
      },
    },
  })
})

test("a provider choice that cannot work fails the launch with a message", async () => {
  await h.caller.settings.updateAgents({
    launchDefaults: { opencode: { authMethod: "api-key", provider: "deepseek", model: "m" } },
  })
  await expect(launch()).rejects.toThrow(/no key is saved for DeepSeek/)
  await h.caller.providers.saveKey({ providerId: "deepseek", apiKey: "test-deepseek" })
  await h.caller.settings.updateAgents({ launchDefaults: { opencode: { model: "" } } })
  await expect(launch()).rejects.toThrow(/pick a model/i)
  await h.caller.settings.updateAgents({
    launchDefaults: { opencode: { provider: "custom", model: "m" } },
  })
  await expect(launch()).rejects.toThrow(/address/)
})

test("OpenCode's own login and shell settings: no PI Lab key, the shell's variables pass, the model only when set", async () => {
  await h.caller.providers.saveKey({ providerId: "openrouter", apiKey: "test-openrouter-key" })
  await h.caller.settings.updateAgents({
    launchDefaults: { opencode: { authMethod: "subscription", provider: "openrouter" } },
  })
  const own = await launch()
  expect(own.key).toBeNull()
  expect(own.openrouter).toBe("shell-openrouter")
  expect(own.config).not.toHaveProperty("model")
  expect(own.config).not.toHaveProperty("providers")

  await h.caller.settings.updateAgents({
    launchDefaults: { opencode: { authMethod: "shell-key", model: "anthropic/claude-x" } },
  })
  const shell = await launch()
  expect(shell.key).toBeNull()
  expect(shell.openrouter).toBe("shell-openrouter")
  expect(shell.config).toMatchObject({ model: "anthropic/claude-x" })
})
