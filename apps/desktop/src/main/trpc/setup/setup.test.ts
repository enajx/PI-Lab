import {
  agentCredentials,
  getAgentSettingsOrDefaults,
  getSettingsOrDefaults,
} from "@pi-lab/local-db"
import type { TerminalAgent } from "@pi-lab/shared"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { createHarness, type Harness } from "../testHarness"

let harness: Harness
const SAFE_SETUP_AGENTS: TerminalAgent[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    command: process.execPath,
    detect: "node",
  },
  {
    id: "codex",
    label: "Codex",
    command: process.execPath,
    detect: "node",
  },
]

beforeEach(async () => {
  harness = await createHarness(SAFE_SETUP_AGENTS, {
    setupProbe: async ({ command, args }) =>
      command !== "gh" && args[0] === "auth" && args[1] === "status"
        ? {
            code: 0,
            stdout: JSON.stringify({
              loggedIn: true,
              authMethod: "claude.ai",
              email: "researcher@example.test",
              subscriptionType: "Max",
              apiKey: "must-not-cross",
            }),
            stderr: "",
            timedOut: false,
          }
        : args[0] === "login" && args[1] === "status"
          ? {
              code: 0,
              stdout: "Logged in using ChatGPT",
              stderr: "",
              timedOut: false,
            }
          : {
              code: 0,
              stdout: JSON.stringify({
                hosts: {
                  "github.com": [
                    { active: true, state: "success", login: "octo", token: "must-not-cross" },
                  ],
                },
              }),
              stderr: "",
              timedOut: false,
            },
    httpFetch: async () => new Response("[]", { status: 200 }),
  })
})

afterEach(async () => {
  await harness.dispose()
})

describe("setup router", () => {
  test("reports allowlisted harness, GitHub, and Zotero status", async () => {
    const environment = await harness.caller.setup.environment()

    expect(environment.harnesses).toMatchObject([
      {
        id: "claude-code",
        state: "authenticated",
        method: "Claude.ai",
        account: "researcher@example.test",
        plan: "Max",
      },
      { id: "codex", state: "authenticated", method: "ChatGPT" },
    ])
    expect(environment.github).toMatchObject({
      state: "authenticated",
      account: "octo",
      connectivity: "available",
    })
    expect(environment.zotero).toBe("running")
    expect(environment.apiConfigured).toEqual({
      "claude-code": false,
      codex: false,
      gemini: false,
      opencode: false,
      pi: false,
      omp: false,
    })
    expect(JSON.stringify(environment)).not.toContain("must-not-cross")
  })

  test("reports each setup row from its own check, so rows can finish one by one", async () => {
    const environment = await harness.caller.setup.environment()
    expect(await harness.caller.setup.harnesses()).toEqual({
      harnesses: environment.harnesses,
      apiConfigured: environment.apiConfigured,
    })
    expect(await harness.caller.setup.github()).toEqual(environment.github)
    expect(await harness.caller.setup.zotero()).toBe("running")
  })

  test("reports shell credentials as presence only for each agent", async () => {
    const local = await createHarness(SAFE_SETUP_AGENTS, {
      getAgentLaunchEnvironment: async () => ({ ANTHROPIC_API_KEY: "fixture-shell-key" }),
    })
    const { harnesses } = await local.caller.setup.harnesses()
    await local.dispose()
    expect(harnesses).toMatchObject([
      { id: "claude-code", shellConfigured: true },
      { id: "codex", shellConfigured: false },
    ])
    expect(JSON.stringify(harnesses)).not.toContain("fixture-shell-key")
  })

  test("counts saved preferences but ignores the automatic Claude default", async () => {
    await harness.caller.settings.initializeDefaultAgent({ agentId: "claude-code" })
    await harness.caller.settings.updateAgents({
      launchDefaults: { codex: { authMethod: "shell-key" } },
    })
    expect((await harness.caller.setup.environment()).harnesses).toMatchObject([
      { id: "claude-code", configured: false },
      { id: "codex", configured: true },
    ])
  })

  test("encrypts API keys before storing them and surfaces only configured presence", async () => {
    await harness.caller.setup.saveApiKey({ agentId: "codex", apiKey: "sk-local-secret" })

    const credential = harness.db.select().from(agentCredentials).get()
    expect(credential?.encryptedValue).not.toContain("sk-local-secret")
    expect(await harness.caller.setup.environment()).toMatchObject({
      apiConfigured: { "claude-code": false, codex: true },
    })
  })

  test("setup completion changes the new session mode only when selected", async () => {
    expect(getSettingsOrDefaults(harness.db).editor.structuredChat).toBe(false)
    await harness.caller.setup.complete({ sound: "silent", structuredChat: true })
    expect(getSettingsOrDefaults(harness.db).editor.structuredChat).toBe(true)
    await harness.caller.setup.skip()
    await harness.caller.setup.complete({ sound: "silent" })
    expect(getSettingsOrDefaults(harness.db).editor.structuredChat).toBe(true)
    await harness.caller.setup.complete({ sound: "silent", structuredChat: false })
    expect(getSettingsOrDefaults(harness.db).editor.structuredChat).toBe(false)
  })

  test("complete persists the Silent default atomically and skip records only completion", async () => {
    await harness.caller.setup.complete({ sound: "silent" })
    expect(getAgentSettingsOrDefaults(harness.db).setupCompleted).toBe(true)
    const notifications = getSettingsOrDefaults(harness.db).notifications
    expect(notifications.agentTurnCompletion.sound).toBe("silent")
    expect(notifications.terminalCompletion.sound).toBe("silent")
    expect(notifications.workflowCompletion.sound).toBe("silent")
    await harness.caller.settings.updateNotifications({ terminalCompletion: { sound: "pulse" } })
    // Without a sound choice, Finish leaves the sounds chosen in Settings.
    await harness.caller.setup.complete({})
    expect(getSettingsOrDefaults(harness.db).notifications.terminalCompletion.sound).toBe("pulse")

    await harness.caller.settings.updateAgents({ setupCompleted: false })
    await harness.caller.settings.updateNotifications({
      agentTurnCompletion: { sound: "chime" },
    })
    await harness.caller.setup.skip()
    expect(getAgentSettingsOrDefaults(harness.db).setupCompleted).toBe(true)
    expect(getSettingsOrDefaults(harness.db).notifications.agentTurnCompletion.sound).toBe("chime")
  })
})

/**
 * Sign in and Install run the agent's own command in a PTY of the in-process
 * daemon. The agent and the installer are stand-in shell scripts in the temp
 * folder; no real CLI, login or installer runs.
 */
describe("setup sign-in and install runs", () => {
  async function waitForExit(h: Harness, sessionId: string): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const session = (await h.caller.terminal.list()).find((entry) => entry.id === sessionId)
      if (session && !session.alive) return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error(`session ${sessionId} did not exit`)
  }

  test("Sign in runs the agent's login command in a PTY, then the check shows the new status", async () => {
    const { mkdtemp, writeFile, chmod, readFile } = await import("node:fs/promises")
    const { join } = await import("node:path")
    const { tmpdir } = await import("node:os")
    const dir = await mkdtemp(join(tmpdir(), "pl-si-unit-"))
    const argvLog = join(dir, "argv")
    const signedIn = join(dir, "signed-in")
    const standIn = join(dir, "codex")
    // Fake codex: `login` records its argv and signs in; `login status` reports it.
    await writeFile(
      standIn,
      `#!/bin/sh
if [ "$1 $2" = "login status" ]; then
  if [ -f '${signedIn}' ]; then echo "Logged in using ChatGPT"; exit 0; fi
  echo "Not logged in"; exit 1
fi
echo "$@" > '${argvLog}'
touch '${signedIn}'
`,
    )
    await chmod(standIn, 0o755)
    const h = await createHarness(
      [{ id: "codex", label: "Codex", command: standIn, detect: "codex" }],
      { setupProbe: (await import("../../setup/probe")).liveSetupProbe },
    )
    try {
      expect(await h.caller.setup.checkAgent({ agentId: "codex", kind: "sign-in" })).toMatchObject({
        id: "codex",
        state: "unauthenticated",
      })
      const run = await h.caller.setup.startAgentRun({ agentId: "codex", kind: "sign-in" })
      expect(run.command).toBe(`${standIn} login`)
      await waitForExit(h, run.sessionId)
      expect((await readFile(argvLog, "utf8")).trim()).toBe("login")
      expect(await h.caller.setup.checkAgent({ agentId: "codex", kind: "sign-in" })).toMatchObject({
        id: "codex",
        state: "authenticated",
        method: "ChatGPT",
      })
    } finally {
      await h.dispose()
    }
  })

  test("Sign in for an agent that is not installed fails with a message", async () => {
    const h = await createHarness(
      [{ id: "claude-code", label: "Claude Code", command: "/missing/pi-lab-agent", detect: "x" }],
      {},
    )
    try {
      await expect(
        h.caller.setup.startAgentRun({ agentId: "claude-code", kind: "sign-in" }),
      ).rejects.toThrow("Claude Code is not installed")
    } finally {
      await h.dispose()
    }
  })

  test("each agent's login command is its CLI's own", async () => {
    const { LOGIN_ARGS } = await import("../../setup/status")
    expect(LOGIN_ARGS).toEqual({
      "claude-code": ["auth", "login"],
      codex: ["login"],
      gemini: ["login"],
      opencode: ["auth", "login", "--standalone"],
      pi: [],
      omp: ["login"],
    })
  })

  test("Install runs the catalog's first install command in a shell, then reads the login shell again", async () => {
    const { mkdtemp, access } = await import("node:fs/promises")
    const { join } = await import("node:path")
    const { tmpdir } = await import("node:os")
    const dir = await mkdtemp(join(tmpdir(), "pl-si-unit-"))
    const installed = join(dir, "bin", "agy")
    let refreshes = 0
    let present = false
    const h = await createHarness(
      [
        {
          id: "gemini",
          label: "Gemini",
          command: "agy",
          detect: "agy",
          installCommands: [
            `mkdir -p '${join(dir, "bin")}' && printf '#!/bin/sh\\nexit 0\\n' > '${installed}' && chmod +x '${installed}'`,
          ],
        },
      ],
      {
        resolveAgentExecutable: async () => (present ? installed : null),
        refreshAgentLaunchEnvironment: async () => {
          refreshes += 1
          present = await access(installed).then(
            () => true,
            () => false,
          )
          return { ...process.env } as Record<string, string>
        },
        setupProbe: async () => ({ code: 0, stdout: "model\n", stderr: "", timedOut: false }),
      },
    )
    try {
      const run = await h.caller.setup.startAgentRun({ agentId: "gemini", kind: "install" })
      expect(run.command).toContain("mkdir -p")
      await waitForExit(h, run.sessionId)
      expect(await h.caller.setup.checkAgent({ agentId: "gemini", kind: "install" })).toMatchObject(
        { id: "gemini", state: "authenticated", executable: installed },
      )
      expect(refreshes).toBe(1)
    } finally {
      await h.dispose()
    }
  })

  test("Install fails with a message for an agent with no install command", async () => {
    const h = await createHarness(
      [{ id: "codex", label: "Codex", command: "codex", detect: "codex" }],
      {},
    )
    try {
      await expect(
        h.caller.setup.startAgentRun({ agentId: "codex", kind: "install" }),
      ).rejects.toThrow("PI Lab has no install command for Codex")
    } finally {
      await h.dispose()
    }
  })
})

test.each([
  "pi",
  "omp",
] as const)("%s uses the selected PI Lab provider only when requested", async (id) => {
  const { apiKeyLaunchEnvironment } = await import("../../setup/apiKeyEnvironment")
  const { db, caller, context } = harness
  const agent = { id, label: id }
  await caller.providers.saveKey({
    providerId: "custom",
    providerUrl: "https://gateway.example/v1",
    apiKey: "test-key",
  })
  await caller.settings.updateAgents({
    launchDefaults: {
      [id]: {
        authMethod: "other-provider",
        provider: "custom",
        providerUrl: "https://gateway.example/v1/",
        model: "coder-1",
      },
    },
  })
  expect((await caller.setup.apiKeys())[id]).toBe(true)
  const launch = (method: "other-provider" | "subscription") =>
    apiKeyLaunchEnvironment(db, context.credentialCipher, agent, method, context, "coder-2")
  expect((await launch("subscription")).set).toEqual({})
  await expect(
    apiKeyLaunchEnvironment(db, context.credentialCipher, agent, "other-provider", context, ""),
  ).rejects.toThrow("no model is set")
  const auth = await launch("other-provider")
  expect(auth.args).toEqual(["--extension", expect.stringContaining(`${id}-provider.mjs`)])
  const { readFile } = await import("node:fs/promises")
  const source = await readFile(auth.args?.[1] ?? "", "utf8")
  expect(source).not.toContain("test-key")
  expect(auth.set).toEqual({
    PI_LAB_PROVIDER_URL: "https://gateway.example/v1",
    PI_LAB_PROVIDER_MODEL: "coder-2",
    PI_LAB_PROVIDER_API_KEY: "test-key",
  })
  await caller.settings.updateAgents({
    launchDefaults: { [id]: { providerUrl: "https://other.example/v1" } },
  })
  expect((await launch("other-provider")).set.PI_LAB_PROVIDER_API_KEY).toBe("pi-lab-no-key")
})
