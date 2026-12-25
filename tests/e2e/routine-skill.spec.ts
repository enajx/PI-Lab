import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { headlessServerEnv, startHeadlessServer } from "./fixtures/headlessServer"
import { expect, test } from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"
import { stopServerIn } from "./fixtures/stopServer"

test("local routine skill creates a paused routine outside the project", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pi-routine-")))
  const dataDir = join(root, "data")
  const repo = join(root, "project")
  const skills = join(root, ".agents", "skills")
  await mkdir(dataDir)
  await mkdir(repo)
  await mkdir(skills, { recursive: true })
  await symlink(resolve("apps/desktop/out/pi-lab-routine"), join(skills, "pi-lab-routine"), "dir")
  const claude = join(root, ".claude", "skills")
  await mkdir(claude, { recursive: true })
  await symlink(join(skills, "pi-lab-routine"), join(claude, "pi-lab-routine"), "dir")
  const serverEntry = resolve("apps/desktop/out/main/server.js")
  const env = {
    ...headlessServerEnv({ dataDir, resourcesDir: resolve("apps/desktop/resources"), serverEntry }),
    HOME: root,
    PI_LAB_TEST_SKILLS_HOME: root,
  }
  const server = await startHeadlessServer(process.execPath, [serverEntry, dataDir], env, dataDir)
  const connection = connectServer(dataDir)
  const skill = (command: string, input: unknown) =>
    execFileSync(process.execPath, [join(skills, "pi-lab-routine", "routine.mjs"), command], {
      env,
      cwd: root,
      input: JSON.stringify(input),
      encoding: "utf8",
      stdio: "pipe",
    })
  try {
    const project = await connection.client.projects.open.mutate({ path: repo })
    const discovered = await connection.client.science.skills.list.query({ projectId: project.id })
    expect(discovered.skills.filter((skill) => skill.name === "pi-lab-routine")).toHaveLength(1)
    expect(discovered.skills).toContainEqual(
      expect.objectContaining({ name: "pi-lab-routine", scope: "global" }),
    )
    const catalog = JSON.parse(skill("list", null))
    expect(catalog.projects).toContainEqual({ id: project.id, name: project.name, repoPath: repo })
    expect(catalog.agents).toContainEqual(expect.objectContaining({ id: "test-echo" }))
    const input = {
      projectId: project.id,
      agentId: "test-echo",
      name: "Morning report",
      prompt: "Review recent changes",
      timezone: "UTC",
      recurrenceRule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
    }
    expect(() => skill("create", { ...input, enabled: true })).toThrow(/enabled/)
    const created = JSON.parse(skill("create", input))
    expect(created.enabled).toBe(false)
    expect(await connection.client.automations.get.query({ id: created.id })).toMatchObject({
      ...input,
      enabled: false,
      nextRunAt: null,
    })
    expect(await connection.client.automations.list.query()).toHaveLength(1)
    const trigger = {
      source: "file",
      action: "agent",
      watch: ".",
      pattern: "*.csv",
      intervalMinutes: 5,
      maxRuns: 1,
      group: true,
      contains: "",
      exclude: "",
      cwd: "",
      target: "",
    }
    const event = JSON.parse(skill("create", { ...input, name: "File review", trigger }))
    expect(await connection.client.automations.get.query({ id: event.id })).toMatchObject({
      trigger,
      enabled: false,
      nextRunAt: null,
    })
  } finally {
    connection.close()
    await stopServerIn(dataDir)
    if (server.exitCode === null) server.kill("SIGKILL")
    await rm(root, { recursive: true, force: true })
  }
})
