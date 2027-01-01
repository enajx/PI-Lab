import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { projects } from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import { expect, onTestFinished, test } from "vitest"
import { ChatService } from "../../chat/chatService"
import { hookGroups } from "../../chat/hookLaunch"
import { createHarness } from "../testHarness"
import { structuredLaunch } from "./structuredLaunch"

/** Exercise the real Terminal hook and Chat configuration with stub agent executables. */
test.each([
  "claude-code",
  "codex",
])("%s receives tracking instructions only when the experiment wrapper is enabled", async (agentId) => {
  const agent = { id: agentId, label: agentId, command: "agent", detect: "agent" }
  const h = await createHarness([agent], {
    getAgentLaunchEnvironment: async () => ({
      PATH: process.env.PATH ?? "",
      PI_LAB_SESSION_START: "stale",
    }),
  })
  const service = new ChatService({
    db: h.db,
    registry: h.activityRegistry,
    hookRoot: join(h.dataDir, "hooks"),
    getDaemonClient: h.context.getDaemonClient,
    claudeConfigDir: async () => h.dataDir,
    agyHomeDir: async () => h.dataDir,
    opencodeDatabase: async () => join(h.dataDir, "stub.db"),
    logger: console,
  })
  h.context.chat = service
  onTestFinished(async () => {
    service.dispose()
    await h.dispose()
  })
  h.context.bundledSkillsDir = join(import.meta.dirname, "../../../../resources/skills")
  const project = await h.caller.projects.open({ path: h.repoDir })
  h.context.db
    .update(projects)
    .set({ metadata: { experimentRunsFile: "notes/my runs.md" } })
    .where(eq(projects.id, project.id))
    .run()
  const command = join(h.dataDir, "agent")
  writeFileSync(
    command,
    `#!/usr/bin/env node
 require('node:fs').writeFileSync(__filename+".seen",JSON.stringify({args:process.argv.slice(2),env:{PI_LAB_HOOK_DIR:process.env.PI_LAB_HOOK_DIR,PI_LAB_SESSION_START:process.env.PI_LAB_SESSION_START}}))
 setInterval(()=>{},1000)
 `,
    { mode: 0o700 },
  )
  await h.caller.settings.updateAgents({ executableOverrides: { [agentId]: command } })
  const start = () =>
    h.caller.sessions.start({
      projectId: project.id,
      agentId,
      origin: "project",
      sessionMode: "terminal",
    })
  const seen = () => JSON.parse(readFileSync(`${command}.seen`, "utf8"))
  const chat = () => structuredLaunch(h.context, agent, project.id, h.repoDir, {}, undefined)
  await start()
  await expect.poll(seen).not.toHaveProperty("env.PI_LAB_SESSION_START")
  expect((await chat()).projectContext).toBeUndefined()
  await h.caller.settings.updateEditor({
    experimentWrapper: true,
    experimentResultsFolder: "custom/results",
  })
  await start()
  await expect.poll(seen).toHaveProperty("env.PI_LAB_SESSION_START")
  const { args, env } = seen()
  expect(args.join(" ")).not.toContain("PI_LAB_HOOK_DIR")
  if (agentId === "codex") expect(args).toContain("--no-daemon")
  const hook = hookGroups(agentId).SessionStart?.[0]?.hooks[0]?.command
  if (!hook) throw Error("Missing SessionStart hook")
  const result = JSON.parse(
    execFileSync("/bin/sh", ["-c", hook], { input: "{}", env, encoding: "utf8" }),
  )
  const context = result.hookSpecificOutput.additionalContext
  expect(context).toContain("notes/my runs.md")
  expect(context).toContain("custom/results")
  expect(context).toContain("register-experiment/SKILL.md")
  expect(context).toContain("pilab track")
  expect((await chat()).projectContext).toBe(context)
})

test("project wrapper preferences override both global states and follow subsequent settings after reset", async () => {
  const agent = { id: "codex", label: "Codex", command: "agent", detect: "agent" }
  const h = await createHarness([agent])
  onTestFinished(() => h.dispose())
  h.context.bundledSkillsDir = join(import.meta.dirname, "../../../../resources/skills")
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  const api = h.caller.science.experiments
  const change = (experimentWrapper: boolean | null) =>
    api.saveSetup({
      projectId,
      experimentWrapper,
      runsFile: null,
      resultsFolder: null,
      structure: null,
    })
  const instructions = async () =>
    (await structuredLaunch(h.context, agent, projectId, h.repoDir, {}, undefined)).projectContext
  await change(true)
  expect(await instructions()).toContain("pilab track")
  await api.createTemplate({ projectId })
  expect((await api.setup({ projectId })).experimentWrapper).toBe(true)
  await h.caller.settings.updateEditor({ experimentWrapper: true })
  await change(false)
  expect(await instructions()).toBeUndefined()
  await change(null)
  expect(await instructions()).toContain("pilab track")
  await h.caller.settings.updateEditor({ experimentWrapper: false })
  expect(await instructions()).toBeUndefined()
})
