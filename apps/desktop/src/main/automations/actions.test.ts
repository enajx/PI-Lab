// Real SQLite, Git, shell, PTY and task store. The agent CLI echoes its prompt and messages.
// Native notifications stop at the harness adapter.
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { type Automation, automationRuns, automations } from "@pi-lab/local-db"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { Trigger } from "../../shared/triggers"
import { createHarness, FAKE_AGENT, type Harness } from "../trpc/testHarness"
import { runAction } from "./actions"

let h: Harness
let routine: Automation
const trigger: Trigger = {
  source: "zotero",
  action: "agent",
  watch: "",
  pattern: "",
  intervalMinutes: 60,
  maxRuns: 5,
  group: true,
  contains: "",
  exclude: "",
  cwd: "main",
  target: "",
}
const events = [
  { title: "New paper", doi: "10.1/alpha" },
  { title: "Other", doi: "10.2/beta" },
]
const filled = "Read New paper 10.1/alpha\nRead Other 10.2/beta"

beforeEach(async () => {
  h = await createHarness(
    [
      {
        ...FAKE_AGENT,
        defaultArgs: [
          "-e",
          "console.log(process.cwd()); console.log(process.argv[1]); process.stdin.on('data', d=>console.log('Received '+d))",
        ],
      },
    ],
    { nativeNotificationsSupported: true, notificationsUnfocused: true },
  )
  const project = await h.caller.projects.open({ path: h.repoDir })
  await h.caller.automations.create({
    projectId: project.id,
    name: "New papers",
    agentId: FAKE_AGENT.id,
    prompt: "Read {{title}} {{doi}}",
    timezone: "UTC",
    recurrenceRule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
  })
  const row = h.db.select().from(automations).get()
  if (!row) throw new Error("Missing automation")
  routine = row
})
afterEach(async () => {
  await h.dispose()
})

test("agent receives grouped prompts in the main checkout", async () => {
  const run = await runAction(h.context, routine, 1, trigger, events)
  const path = await realpath(h.repoDir)
  expect(run?.error).toBeNull()
  await vi.waitFor(async () => {
    const text = (await h.client.screenText(run?.sessionId ?? "")).text
    expect(text).toContain(filled)
    expect(text.replaceAll("\n", "")).toContain(path)
  })
})

test("skill runs with the discovered SKILL.md in a new worktree", async () => {
  const dir = join(h.repoDir, ".claude/skills/review")
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, "SKILL.md"),
    "---\nname: Review\ndescription: Review paper\n---\nRead the paper",
  )
  const run = await runAction(
    h.context,
    routine,
    1,
    { ...trigger, action: "skill", target: join(dir, "SKILL.md"), cwd: "worktree" },
    events,
  )
  expect(run?.error).toBeNull()
  await vi.waitFor(async () => {
    const text = (await h.client.screenText(run?.sessionId ?? "")).text
    expect(text.replaceAll("\n", "")).toContain(join(dir, "SKILL.md"))
    expect(text).toContain(filled)
    expect(text.replaceAll("\n", "").startsWith(h.repoDir)).toBe(false)
  })
})

test("message is submitted once to the selected running agent", async () => {
  const session = await h.caller.sessions.start({
    projectId: routine.projectId,
    agentId: FAKE_AGENT.id,
    origin: "routine",
  })
  const request = { ...trigger, action: "message" as const, target: session.sessionId }
  await runAction(h.context, routine, 1, request, events.slice(0, 1))
  expect(await runAction(h.context, routine, 1, request, events)).toBeNull()
  await vi.waitFor(async () =>
    expect((await h.client.screenText(session.sessionId)).text).toContain(
      "Received Read New paper 10.1/alpha",
    ),
  )
  expect(await h.client.list()).toHaveLength(1)
})

test("script receives untrusted titles as data and records success", async () => {
  const data = [{ title: "$(touch bad)", doi: "10.1/alpha" }]
  const run = await runAction(
    h.context,
    {
      ...routine,
      prompt: 'printf "%s" "$PI_LAB_TITLE" > title; printf "%s" "$PI_LAB_EVENTS" > events',
    },
    1,
    { ...trigger, action: "script" },
    data,
  )
  expect(run?.state).toBe("completed")
  expect(await readFile(join(h.repoDir, "title"), "utf8")).toBe(data[0]?.title)
  expect(JSON.parse(await readFile(join(h.repoDir, "events"), "utf8"))).toEqual(data)
  await expect(readFile(join(h.repoDir, "bad"))).rejects.toMatchObject({ code: "ENOENT" })
})

test("failed script is visible in run history", async () => {
  await runAction(
    h.context,
    { ...routine, prompt: "echo 'failed script' >&2; exit 2" },
    1,
    { ...trigger, action: "script" },
    events,
  )
  expect(h.db.select().from(automationRuns).get()).toMatchObject({
    state: "failed",
    error: expect.stringContaining("failed script"),
  })
})

test("notification reaches the native adapter without starting an agent", async () => {
  await runAction(h.context, routine, 1, { ...trigger, action: "notification" }, events)
  expect(h.notificationDeliveries.map((d) => d.input)).toEqual([
    expect.objectContaining({ title: routine.name, body: filled }),
  ])
  expect(await h.client.list()).toHaveLength(0)
})

test("TODO action adds one grouped task to the existing task file", async () => {
  const path = join(h.repoDir, "TODO.md")
  await writeFile(path, "# Research\n- [ ] Existing\n")
  await runAction(h.context, routine, 1, { ...trigger, action: "todo" }, events)
  const text = await readFile(path, "utf8")
  expect(text).toContain("Existing")
  expect(text).toContain("- [ ] Read New paper 10.1/alpha")
  expect(text).toContain("Read Other 10.2/beta")
  expect(text.match(/- \[ \]/g)).toHaveLength(2)
})
