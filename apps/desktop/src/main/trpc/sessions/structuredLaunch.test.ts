import type { TerminalAgent } from "@pi-lab/shared"
import { expect, test } from "vitest"
import { createHarness } from "../testHarness"
import { structuredLaunch } from "./structuredLaunch"

const claude: TerminalAgent = {
  id: "claude-code",
  label: "Claude Code",
  command: "claude",
  detect: "claude",
  env: { CLAUDECODE: "1", AGENT_SETTING: "yes" },
}
const codex: TerminalAgent = { id: "codex", label: "Codex", command: "codex", detect: "codex" }

/** Real settings database and credential handling, with synthetic executable and login shell. */
test("structured launches clean subscription credentials and refresh shell credentials before resuming", async ({
  onTestFinished,
}) => {
  let env: Record<string, string> = {
    ANTHROPIC_API_KEY: "key",
    ANTHROPIC_BASE_URL: "https://proxy.example",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth",
    CODEX_THREAD_ID: "parent",
    PATH: "/bin",
  }
  const h = await createHarness([claude], {
    getAgentLaunchEnvironment: async () => env,
    refreshAgentLaunchEnvironment: async () => {
      env = { ...env, ANTHROPIC_API_KEY: "fresh" }
      return env
    },
  })
  onTestFinished(() => h.dispose())
  await h.caller.settings.updateAgents({
    executableOverrides: { "claude-code": "/bin/alternate" },
    launchDefaults: { "claude-code": { model: "sonnet" } },
  })
  const launch = await structuredLaunch(
    h.context,
    claude,
    "test-project",
    h.repoDir,
    { mode: "plan" },
    undefined,
  )
  expect(launch).toMatchObject({
    auth: "subscription",
    cwd: h.repoDir,
    executable: "/bin/alternate",
    controls: { model: "sonnet", mode: "plan" },
  })
  expect(launch.env).toEqual({ PATH: "/bin", AGENT_SETTING: "yes" })
  await h.caller.settings.updateAgents({
    launchDefaults: { "claude-code": { authMethod: "shell-key", model: "sonnet" } },
  })
  env = { PATH: "/bin" }
  const resumed = await structuredLaunch(
    h.context,
    claude,
    "test-project",
    h.repoDir,
    { permission: "acceptEdits", model: "opus" },
    "previous",
  )
  expect(resumed).toMatchObject({
    auth: "shell",
    resume: "previous",
    controls: { permission: "acceptEdits", model: "opus" },
  })
  expect(resumed.env).toEqual({ PATH: "/bin", AGENT_SETTING: "yes", ANTHROPIC_API_KEY: "fresh" })
})

test("structured launches use saved API keys and Codex provider settings without shell overrides", async ({
  onTestFinished,
}) => {
  const h = await createHarness([codex], {
    getAgentLaunchEnvironment: async () => ({ OPENAI_API_KEY: "shell", CODEX_THREAD_ID: "outer" }),
  })
  onTestFinished(() => h.dispose())
  await h.caller.settings.updateAgents({ launchDefaults: { codex: { authMethod: "api-key" } } })
  await expect(
    structuredLaunch(h.context, codex, "test-project", h.repoDir, {}, undefined),
  ).rejects.toThrow(/no API key is saved/)
  await h.caller.setup.saveApiKey({ agentId: "codex", apiKey: "saved" })
  const key = await structuredLaunch(h.context, codex, "test-project", h.repoDir, {}, undefined)
  expect(key.auth).toBe("api-key")
  expect(key.env).toEqual({ OPENAI_API_KEY: "saved", CODEX_API_KEY: "saved" })
  await h.caller.settings.updateAgents({
    launchDefaults: {
      codex: {
        authMethod: "other-provider",
        provider: "custom",
        providerUrl: "https://provider.example/v1",
        model: "demo",
      },
    },
  })
  const custom = await structuredLaunch(h.context, codex, "test-project", h.repoDir, {}, undefined)
  expect(custom).toMatchObject({
    auth: "other-provider",
    provider: "custom",
    providerUrl: "https://provider.example/v1",
    controls: { model: "demo" },
  })
  expect(custom.env).toEqual({ PI_LAB_PROVIDER_API_KEY: "pi-lab-no-key" })
})

test("absent launch choices preserve the agent's negotiated model and permissions", async ({
  onTestFinished,
}) => {
  const h = await createHarness([codex])
  onTestFinished(() => h.dispose())
  const launch = await structuredLaunch(
    h.context,
    codex,
    "test-project",
    h.repoDir,
    { model: undefined, permission: undefined },
    undefined,
  )
  expect(launch.controls).toStrictEqual({})
})

test("structured launches reject unsupported choices before preparing the workspace", async ({
  onTestFinished,
}) => {
  const h = await createHarness([
    codex,
    claude,
    { id: "gemini", label: "Antigravity", command: "agy", detect: "agy" },
  ])
  onTestFinished(() => h.dispose())
  const projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  await h.caller.settings.updateEditor({ structuredChat: true })
  for (const choice of [
    { agentId: "codex", permissionMode: "default", sandbox: "danger-full-access" },
    { agentId: "codex", permissionMode: "default", approvalPolicy: "never" },
    { agentId: "codex", effort: "high" },
    { agentId: "claude-code", permissionMode: "dontAsk" },
    { agentId: "gemini", permissionMode: "sandbox" },
    { agentId: "gemini", permissionMode: "full" },
  ])
    await expect(
      h.caller.sessions.start({
        projectId,
        origin: "project",
        branch: "non-existent-branch",
        ...choice,
      }),
    ).rejects.toThrow(/not supported in structured chat/)
  expect(
    (await h.caller.agents.startOptions({ projectId, agentId: "claude-code" })).structuredModes,
  ).toEqual(["default", "acceptEdits", "auto", "manual", "plan"])
})

test("Chat reaction settings keep five emoji shortcuts and apply the agent choice on each launch", async ({
  onTestFinished,
}) => {
  const h = await createHarness([codex])
  onTestFinished(() => h.dispose())
  const api = h.caller.settings
  const launch = (resume: string | undefined) =>
    structuredLaunch(h.context, codex, "test-project", h.repoDir, {}, resume)
  const first = await launch(undefined)
  expect(first.agentChatReactions).toBe(true)
  expect((await api.get()).editor.chatReactionShortcuts).toEqual(["👍", "👎", "❓", "🫣", "👀"])
  const shortcuts = ["🎉", "🧑🏽‍💻", "🇯🇵", "🏳️‍🌈", "🥳"]
  await api.updateEditor({ chatReactionShortcuts: shortcuts })
  await api.updateEditor({ agentChatReactions: false })
  for (const invalid of [
    shortcuts.slice(1),
    [...shortcuts.slice(1), "hello"],
    [...shortcuts.slice(1), "🥳"],
  ]) {
    await expect(api.updateEditor({ chatReactionShortcuts: invalid })).rejects.toThrow()
  }
  expect((await api.get()).editor.chatReactionShortcuts).toEqual(shortcuts)
  expect((await launch("previous")).agentChatReactions).toBe(false)
  expect(first.agentChatReactions).toBe(true)
})
