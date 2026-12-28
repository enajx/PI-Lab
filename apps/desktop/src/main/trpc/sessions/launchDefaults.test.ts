import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { agentSessions } from "@pi-lab/local-db"
import { getAgent } from "@pi-lab/shared"
import { eq } from "drizzle-orm"
import { afterEach, expect, test } from "vitest"
import { createHarness, FAKE_AGENT, type Harness } from "../testHarness"

let harness: Harness | undefined
afterEach(async () => {
  await harness?.dispose()
})

/**
 * Real SQLite → sessions.start → daemon → PTY; the credential-free CLI prints argv.
 * Claude Code also gets its conversation id (`--session-id`), saved with the session.
 */
test.each([
  [
    "codex",
    () => ["--model", "custom model", "--config", 'model_reasoning_effort="high"', "test prompt"],
  ],
  [
    "claude-code",
    (conversationId: string | null) => [
      "--model",
      "custom model",
      "--effort",
      "high",
      "--session-id",
      String(conversationId),
      "test prompt",
    ],
  ],
])("new %s sessions receive saved provider launch defaults", async (id, expectedArgs) => {
  harness = await createHarness(
    [
      {
        id,
        label: id,
        command: process.execPath,
        detect: "node",
        defaultArgs: [
          "-e",
          "process.stdout.write('ARGV:'+JSON.stringify(process.argv.slice(1))+'\\n');process.stdin.resume()",
          "--",
        ],
      },
    ],
    { git: false },
  )
  await harness.caller.settings.updateAgents({
    launchDefaults: { [id]: { model: "custom model", effort: "high" } },
  })
  const project = await harness.caller.projects.open({ path: harness.repoDir })
  const session = await harness.caller.sessions.start({
    origin: "project",
    projectId: project.id,
    agentId: id,
    prompt: "test prompt",
  })
  const conversationId =
    harness.db
      .select()
      .from(agentSessions)
      .where(eq(agentSessions.sessionId, session.sessionId))
      .get()?.conversationId ?? null
  const expected = expectedArgs(conversationId)
  let output = ""
  const stream = await harness.caller.terminal.onData({ sessionId: session.sessionId })
  const subscription = stream.subscribe({
    next: (event) => {
      if (event.type === "data") output += event.chunk
    },
  })
  await expect.poll(() => output, { timeout: 5000 }).toContain(`ARGV:${JSON.stringify(expected)}`)
  subscription.unsubscribe()
})

test("Auto-research with no project override uses the persisted Settings agent", async () => {
  harness = await createHarness([FAKE_AGENT])
  await harness.caller.settings.updateAgents({ defaultAgentId: FAKE_AGENT.id })
  const project = await harness.caller.projects.open({ path: harness.repoDir })
  const skill = join(harness.skillsHomeDir, ".agents", "skills", "auto-research")
  await mkdir(skill, { recursive: true })
  await writeFile(join(skill, "SKILL.md"), "---\nname: Auto-research\n---\nResearch.\n")
  await harness.caller.settings.updateEditor({ autoResearchSkill: "auto-research" })
  const launched = await harness.caller.sessions.startAutoResearch({ projectId: project.id })
  expect(
    harness.db
      .select()
      .from(agentSessions)
      .where(eq(agentSessions.sessionId, launched.sessionId))
      .get()?.agentId,
  ).toBe(FAKE_AGENT.id)
})

/** Settings and PTY integration uses a CLI fixture that reports its exact argument vector. */
test.each([
  [{ permissionMode: "full" }, ["--dangerously-bypass-approvals-and-sandbox"]],
  [{ permissionMode: "approve-for-me" }, ["--approve-for-me"]],
  [
    { permissionMode: "workspace-write" },
    [
      "--sandbox",
      "workspace-write",
      "--config",
      'approval_policy="on-request"',
      "--config",
      'approvals_reviewer="user"',
    ],
  ],
  [
    { permissionMode: "read-only" },
    [
      "--sandbox",
      "read-only",
      "--config",
      'approval_policy="on-request"',
      "--config",
      'approvals_reviewer="user"',
    ],
  ],
  [
    { permissionMode: "default", sandbox: "read-only", approvalPolicy: "on-request" },
    ["--sandbox", "read-only", "--ask-for-approval", "on-request"],
  ],
] as const)("saved terminal arguments respect %j", async (permissions, expectedPermissions) => {
  const fixture = {
    id: "codex",
    label: "Fixture",
    command: process.execPath,
    detect: "node",
    defaultArgs: [
      "-e",
      "process.stdout.write('ARGV:'+JSON.stringify(process.argv.slice(1))+'\\n');process.stdin.resume()",
      "--",
      ...(getAgent("codex")?.defaultArgs ?? []),
    ],
  }
  harness = await createHarness([fixture], { git: false })
  const args = ["--yolo", "--fixture-flag", "argument with spaces"]
  await harness.caller.settings.updateAgents({
    defaultAgentId: "codex",
    launchDefaults: { codex: { terminalArgs: args } },
  })
  expect((await harness.caller.settings.get()).agents.launchDefaults.codex?.terminalArgs).toEqual(
    args,
  )
  const project = await harness.caller.projects.open({ path: harness.repoDir })
  const session = await harness.caller.sessions.start({
    origin: "project",
    projectId: project.id,
    agentId: "codex",
    ...permissions,
    prompt: "test prompt",
  })
  let output = ""
  const stream = await harness.caller.terminal.onData({ sessionId: session.sessionId })
  const subscription = stream.subscribe({
    next: (event) => {
      if (event.type === "data") output += event.chunk
    },
  })
  await expect.poll(() => output).toContain('"test prompt"]')
  expect(output).toContain(
    `ARGV:${JSON.stringify([...expectedPermissions, ...args.slice(1), "test prompt"])}`,
  )
  subscription.unsubscribe()
})

/** Synthetic Codex executable, real session guard, daemon and persisted Settings. */
test("permissions stay per model across starts and failed launches cannot change them", async () => {
  harness = await createHarness(
    [
      {
        id: "codex",
        label: "Codex",
        command: process.execPath,
        detect: "node",
        defaultArgs: ["-e", "process.stdin.resume()", "--"],
      },
    ],
    { git: false },
  )
  const project = await harness.caller.projects.open({ path: harness.repoDir })
  const start = {
    origin: "project",
    projectId: project.id,
    agentId: "codex",
    permissionMode: "read-only",
    model: "alpha",
    rememberPermission: true,
  } as const
  const { sessions, settings } = harness.caller
  await sessions.start(start)
  await expect(
    sessions.start({ ...start, permissionMode: "full", workspaceMode: "worktree" }),
  ).rejects.toThrow(/Initialize Git/)
  await settings.updateAgents({
    launchDefaults: { codex: { modelPermissions: { beta: "workspace-write" } } },
  })
  expect((await settings.get()).agents.launchDefaults.codex).toEqual({
    modelPermissions: { alpha: "read-only", beta: "workspace-write" },
  })
})
