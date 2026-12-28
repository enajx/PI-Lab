import { execFileSync } from "node:child_process"
import { once } from "node:events"

import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Source, Trigger } from "../../apps/desktop/src/shared/triggers"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

const desktop = resolve("apps/desktop")
const executablePath = createRequire(join(desktop, "package.json"))("electron") as string
let root: string,
  repo: string,
  data: string,
  projectId: string,
  app: ElectronApplication,
  connection: ReturnType<typeof connectServer>,
  zotero: Server
let papers: unknown[] = []
async function launch() {
  const address = zotero.address()
  if (!address || typeof address === "string") throw Error("No port")
  app = await electron.launch({
    executablePath,
    args: [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PATH: `${root}:${process.env.PATH}`,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_DATA_DIR: data,
      PI_LAB_SOCKET_PATH: join(data, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repo,
      PI_LAB_TEST_SCHEDULER_INTERVAL_MS: "250",
      PI_LAB_TEST_SKILLS_HOME: root,
      PI_LAB_TEST_ZOTERO_LOCAL_API: `http://127.0.0.1:${address.port}`,
      CODEX_HOME: join(root, ".codex"),
      CLAUDE_CONFIG_DIR: join(root, ".claude"),
    },
  })
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30000 })
  connection = connectServer(data)
  projectId = (await connection.client.projects.list.query())[0].id
  return window
}
test.beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-e2e-triggers-")))
  repo = join(root, "repo")
  data = join(root, "data")
  execFileSync("git", ["init", "-b", "main", repo])
  execFileSync("git", [
    "-C",
    repo,
    "-c",
    "user.email=test@pi-lab.local",
    "-c",
    "user.name=Test",
    "commit",
    "--allow-empty",
    "-m",
    "Initial",
  ])
  await mkdir(join(repo, "data"))
  await writeFile(join(repo, "TODO.md"), "- [ ] Sample #id/abc\n")
  await writeFile(join(root, "gh"), `#!/bin/sh\ncat "${root}/response"\n`, { mode: 0o755 })
  await writeFile(join(root, "response"), "[]")
  await mkdir(join(root, ".agents/skills/survey"), { recursive: true })
  await writeFile(
    join(root, ".agents/skills/survey/SKILL.md"),
    "---\nname: survey\ndescription: Survey papers\n---\nSurvey this paper",
  )
  papers = []
  zotero = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json")
    const collection = { key: "ABC", data: { name: "Research Methods" } }
    const path = req.url?.split("?")[0]
    const result = path?.endsWith("/collections/top")
      ? [collection]
      : path?.endsWith("/collections/ABC")
        ? collection
        : path?.includes("/collections/ABC/")
          ? papers
          : []
    res.end(JSON.stringify(result))
  })
  zotero.listen(0, "127.0.0.1")
  await once(zotero, "listening")
  await launch()
})
test.afterEach(async () => {
  connection?.close()
  await app?.close()
  zotero?.close()
  await rm(root, { recursive: true, force: true })
})
function base() {
  return {
    projectId,
    agentId: "test-routine",
    executionMode: "noninteractive" as const,
    name: "Sample routine",
    prompt: "Check {{title}}",
    recurrenceRule: "FREQ=DAILY",
    timezone: "UTC",
  }
}
function config(source: Source): Trigger {
  return {
    source,
    action: "script",
    watch: "data",
    pattern: "*.csv",
    intervalMinutes: 1,
    maxRuns: 5,
    group: true,
    contains: "",
    exclude: "",
    target: "",
    cwd: "main",
  }
}
const save = 'printf "%s" "$PI_LAB_EVENTS" >> result'
async function state(id: string) {
  return (await connection.client.automations.triggerState.query()).find((s) => s.id === id)
}
async function start(trigger: Trigger, prompt: string) {
  const api = connection.client.automations
  await api.setPermission.mutate({ source: trigger.source, allowed: true })
  const row = await api.create.mutate({ ...base(), trigger, prompt })
  expect(row.trigger).toEqual(trigger)
  await expect
    .poll(
      async () => {
        const s = await state(row.id)
        return s?.error ?? !!s?.checkedAt
      },
      { timeout: 10000 },
    )
    .toBe(true)
  return row.id
}
async function output(path: string) {
  return readFile(join(repo, path), "utf8").catch(() => "")
}
for (const source of ["experiment", "file", "task", "agent", "zotero", "label", "ci"] as const) {
  test(`${source} starts a script with the event`, async () => {
    const c = connection.client
    const watch = {
      experiment: "",
      file: "data",
      task: "done",
      agent: "test-echo",
      zotero: "ABC",
      label: "org/repo",
      ci: "org/repo",
    }[source]
    if (source === "zotero") {
      await c.science.library.connect.mutate({
        kind: "zotero",
        mode: "local",
        libraryType: "user",
        libraryId: "0",
      })
      await c.automations.setCollections.mutate({ projectId, collections: ["ABC", "DEF"] })
      expect((await c.automations.triggerSettings.query()).collections[projectId]).toEqual([
        "ABC",
        "DEF",
      ])
    }
    if (source === "ci")
      await writeFile(join(root, "response"), JSON.stringify({ workflow_runs: [] }))
    const id = await start(
      {
        ...config(source),
        watch,
        pattern: source === "label" ? "ready" : source === "file" ? "*.csv" : "",
      },
      save,
    )
    if (source === "file") await writeFile(join(repo, "data/Sample.csv"), "1")
    if (source === "task") await writeFile(join(repo, "TODO.md"), "- [x] Sample #id/abc\n")
    if (source === "experiment")
      await writeFile(
        join(repo, "EXPERIMENTS.md"),
        "|Run|Status|\n|---|---|\n|Sample|COMPLETED|\n|Other|FAILED|\n",
      )
    if (source === "agent")
      await c.sessions.start.mutate({
        projectId,
        agentId: "test-echo",
        origin: "project",
        workspaceMode: "main",
        prompt: "Sample",
      })
    if (source === "zotero")
      papers = [
        { key: "NEW", data: { title: "Sample", DOI: "10.test", itemType: "journalArticle" } },
      ]
    if (source === "label")
      await writeFile(
        join(root, "response"),
        JSON.stringify([
          [
            {
              id: 1,
              event: "labeled",
              issue: { number: 1, title: "Sample" },
              label: { name: "ready" },
            },
          ],
        ]),
      )
    if (source === "ci")
      await writeFile(
        join(root, "response"),
        JSON.stringify([
          { workflow_runs: [{ id: 1, run_attempt: 1, name: "Sample", conclusion: "failure" }] },
        ]),
      )
    await expect
      .poll(() => output("result"), { timeout: 12000 })
      .toContain(source === "agent" ? "test-echo" : "Sample")
    if (source === "experiment") expect(await output("result")).toContain("failed")
    if (source === "zotero") expect(await output("result")).toContain("10.test")
    expect(await c.automations.listRuns.query({ automationId: id })).toHaveLength(1)
  })
}
for (const action of ["agent", "skill", "message", "notification", "todo"] as const) {
  test(`file starts ${action}`, async () => {
    const c = connection.client
    const target =
      action === "message"
        ? (
            await c.sessions.start.mutate({
              projectId,
              agentId: "test-activity",
              origin: "project",
              workspaceMode: "main",
            })
          ).sessionId
        : action === "skill"
          ? join(root, ".agents/skills/survey/SKILL.md")
          : ""
    const id = await start({ ...config("file"), action, target }, "Check {{title}}")
    await writeFile(join(repo, "data/Sample.csv"), "1")
    await expect
      .poll(
        async () => {
          const r = (await c.automations.listRuns.query({ automationId: id }))[0]
          return r?.error ?? r?.state
        },
        { timeout: 12000 },
      )
      .toBe("completed")
    if (action === "todo") expect(await output("TODO.md")).toContain("Check Sample.csv")
    if (action === "agent" || action === "skill")
      expect(await output("ROUTINE_RAN.txt")).toContain("Check Sample.csv")
    if (action === "skill") expect(await output("ROUTINE_RAN.txt")).toContain(target)
    if (action === "message")
      await expect
        .poll(async () => (await c.terminal.screenText.query({ sessionId: target })).text)
        .toContain("Check Sample.csv")
    if (action === "notification")
      expect(await readFile(join(data, "notification-history.jsonl"), "utf8")).toContain(
        "Check Sample.csv",
      )
  })
}
test("permission, frequency, filters, grouping and hourly cap", async () => {
  const api = connection.client.automations
  const trigger = {
    ...config("file"),
    maxRuns: 1,
    contains: "good",
    exclude: "bad",
    intervalMinutes: 2,
  }
  const row = await api.create.mutate({ ...base(), trigger, prompt: save })
  expect(row.trigger).toEqual(trigger)
  expect((await api.triggerSettings.query()).permissions.file).toBe(false)
  await api.setPermission.mutate({ source: "file", allowed: true })
  await expect.poll(async () => !!(await state(row.id))?.checkedAt).toBe(true)
  const baseline = (await state(row.id))?.checkedAt ?? 0
  for (const file of ["good1.csv", "good2.csv", "badgood.csv", "other.csv", "good.txt"])
    await writeFile(join(repo, "data", file), "")
  await expect.poll(() => output("result")).toContain("good2")
  expect(((await state(row.id))?.checkedAt ?? 0) - baseline).toBeGreaterThanOrEqual(500)
  expect(JSON.parse(await output("result"))).toHaveLength(2)
  await writeFile(join(repo, "data/good3.csv"), "")
  await expect.poll(async () => (await state(row.id))?.error).toMatch(/limit/i)
  expect(await api.listRuns.query({ automationId: row.id })).toHaveLength(1)
})
test("missed events wait for a grouped decision and respect its conditions", async () => {
  test.setTimeout(90000)
  const id = await start({ ...config("file"), group: false }, save)
  async function offline(files: string[]) {
    connection.close()
    await app.close()
    for (const name of files) await writeFile(join(repo, "data", `${name}.csv`), "")
    await launch()
  }
  await offline(["one", "two"])
  await expect.poll(async () => (await state(id))?.missed.length).toBe(2)
  expect(await output("result")).toBe("")
  const page = await app.firstWindow()
  await page.getByTestId("nav-automations").click()
  await page.getByTestId("missed-remember").check()
  await page.getByLabel("Maximum events").fill("1")
  await page.getByTestId("missed-run").click()
  await expect.poll(() => output("result")).toContain("two")
  expect(JSON.parse(await output("result"))).toHaveLength(2)
  await offline(["three"])
  await expect.poll(() => output("result")).toContain("three")
  await offline(["four", "five"])
  await expect.poll(async () => (await state(id))?.missed.length).toBe(2)
  const restarted = await app.firstWindow()
  await restarted.getByTestId("nav-automations").click()
  await restarted.getByTestId("missed-skip").click()
  await expect.poll(async () => (await state(id))?.missed.length).toBe(0)
  expect(await output("result")).not.toContain("four")
})
test("legacy schedule stays enabled and runs without trigger migration", async () => {
  const api = connection.client.automations
  const row = await api.create.mutate({
    ...base(),
    recurrenceRule: "FREQ=MINUTELY;COUNT=1",
    startAt: Date.now() + 3000,
  })
  expect((await api.triggerSettings.query()).permissions.time).toBe(true)
  await expect.poll(() => output("ROUTINE_RAN.txt"), { timeout: 10000 }).toContain("routine ran")
  expect(await api.listRuns.query({ automationId: row.id })).toHaveLength(1)
})

test("a saved routine sees the first file immediately and stops while a marker exists", async () => {
  const api = connection.client.automations
  await api.setPermission.mutate({ source: "file", allowed: true })
  const trigger = { ...config("file"), stopFile: "STOP" }
  const row = await api.create.mutate({ ...base(), trigger, prompt: save })
  await writeFile(join(repo, "data/first.csv"), "")
  await expect.poll(() => output("result")).toContain("first.csv")
  await writeFile(join(repo, "STOP"), "")
  await writeFile(join(repo, "data/second.csv"), "")
  await expect.poll(async () => (await state(row.id))?.error).toContain("STOP")
  expect(await output("result")).not.toContain("second")
})
test("pausing and revoking permission do not queue changes", async () => {
  const api = connection.client.automations
  const id = await start(config("file"), save)
  await api.setEnabled.mutate({ id, enabled: false })
  await writeFile(join(repo, "data/paused.csv"), "")
  await api.setEnabled.mutate({ id, enabled: true })
  await writeFile(join(repo, "data/active.csv"), "")
  await expect.poll(() => output("result")).toContain("active")
  expect(await output("result")).not.toContain("paused")
  await api.setPermission.mutate({ source: "file", allowed: false })
  await writeFile(join(repo, "data/denied.csv"), "")
  await api.setPermission.mutate({ source: "file", allowed: true })
  await writeFile(join(repo, "data/granted.csv"), "")
  await expect.poll(() => output("result")).toContain("granted")
  expect(await output("result")).not.toContain("denied")
})
test("choose a trigger and action on Routines and grant access in Settings", async () => {
  const page = await app.firstWindow()
  const field = (key: string) => page.getByTestId(key)
  await field("nav-settings").click()
  await expect(field("settings-nav-triggers")).toBeVisible()
  await field("settings-nav-triggers").click()
  await field("permission-file").click()
  await field("project-collections").fill("ABC, DEF")
  await field("save-collections").click()
  await expect
    .poll(
      async () =>
        (await connection.client.automations.triggerSettings.query()).collections[projectId],
    )
    .toEqual(["ABC", "DEF"])
  await field("settings-nav-library").click()
  await field("zotero-use-local").click()
  await expect(field("settings-library-disconnect")).toBeVisible()
  expect(await connection.client.science.library.getStatus.query()).toMatchObject({
    connected: true,
    kind: "zotero",
    mode: "local",
  })
  await field("settings-back").click()
  await field("nav-automations").click()
  await field("new-automation").click()
  await field("automation-name-input").fill("Watch my data")
  await expect(field("automation-trigger").locator('option[value="zotero"]')).toBeEnabled()
  await field("automation-trigger").selectOption("zotero")
  await expect(field("automation-interval")).toHaveValue("5")
  await field("automation-watch").selectOption("DEF")
  await field("automation-trigger").selectOption("file")
  await field("automation-watch").fill("data")
  await field("automation-pattern").fill("*.csv")
  await field("automation-stopFile").fill("STOP")
  await field("automation-action").selectOption("skill")
  await field("automation-target").selectOption(join(root, ".agents/skills/survey/SKILL.md"))
  await field("automation-cwd").selectOption("worktree")
  await field("automation-action").selectOption("todo")
  await field("automation-prompt").fill("Inspect {{title}}")
  await field("create-automation-submit").click()
  await expect(field("automation-row")).toContainText("Watch my data")
  await writeFile(join(repo, "data/sample.csv"), "")
  await expect.poll(() => output("TODO.md")).toContain("Inspect sample.csv")
  await field("edit-automation").click()
  await expect(field("automation-stopFile")).toHaveValue("STOP")
})
test("create routine has a compact form on a wide window", async () => {
  const page = await app.firstWindow()
  const field = (key: string) => page.getByTestId(key)
  await page.setViewportSize({ width: 1200, height: 800 })
  await field("nav-automations").click()
  await field("new-automation").click()
  const form = field("create-automation-form")
  await expect(form).toBeVisible()
  expect((await form.boundingBox())?.width).toBeLessThanOrEqual(640)
  expect((await field("schedule-time").boundingBox())?.width).toBeLessThanOrEqual(120)
  await field("automation-trigger").selectOption("file")
  expect((await field("automation-interval").boundingBox())?.width).toBeLessThanOrEqual(112)
})

test("create and edit a paper-added routine by collection name", async () => {
  const c = connection.client
  await c.science.library.connect.mutate({
    kind: "zotero",
    mode: "local",
    libraryType: "user",
    libraryId: "0",
  })
  const page = await app.firstWindow()
  const field = (key: string) => page.getByTestId(key)
  await field("nav-settings").click()
  await field("settings-nav-triggers").click()
  await page.getByRole("textbox", { name: "Find a collection by name" }).fill("research methods")
  await page.getByRole("checkbox", { name: "Research Methods", exact: true }).check()
  await field("save-collections").click()
  await expect
    .poll(async () => (await c.automations.triggerSettings.query()).collections[projectId])
    .toEqual(["ABC"])

  await field("settings-back").click()
  await field("nav-automations").click()
  await field("new-automation").click()
  await field("automation-name-input").fill("Review papers")
  await field("automation-trigger").selectOption("zotero")
  await field("automation-watch").selectOption({ label: "Research Methods" })
  await field("automation-action").selectOption("notification")
  await field("automation-prompt").fill("Review {{title}}")
  await field("create-automation-submit").click()
  await expect(field("automation-row")).toContainText("Research Methods")
  expect(
    (await c.automations.list.query()).find((row) => row.name === "Review papers")?.trigger,
  ).toMatchObject({ source: "zotero", watch: "ABC" })
  await field("edit-automation").click()
  await expect(field("automation-watch").locator("option:checked")).toHaveText("Research Methods")
})

test("a time trigger can run a script with the scheduled instant", async () => {
  const api = connection.client.automations
  const row = await api.create.mutate({
    ...base(),
    trigger: config("time"),
    prompt: save,
    recurrenceRule: "FREQ=MINUTELY;COUNT=1",
    startAt: Date.now() + 2500,
  })
  await expect
    .poll(() => output("result"), { timeout: 10000 })
    .toContain(new Date(row.nextRunAt ?? 0).toISOString())
})
test("a new timed routine asks about an occurrence missed while offline", async () => {
  const api = connection.client.automations
  const row = await api.create.mutate({
    ...base(),
    trigger: config("time"),
    prompt: save,
    recurrenceRule: "FREQ=MINUTELY;COUNT=1",
    startAt: Date.now() + 2200,
  })
  connection.close()
  await app.close()
  await new Promise((resolve) => setTimeout(resolve, 2500))
  const window = await launch()
  await window.getByTestId("nav-automations").click()
  await expect.poll(async () => (await state(row.id))?.missed.length).toBe(1)
  expect(await output("result")).toBe("")
  await window.getByTestId("missed-run").click()
  await expect.poll(() => output("result")).toContain("scheduledFor")
})
test("registered and inferred experiment failures reach the routine", async () => {
  await start({ ...config("experiment"), watch: "", pattern: "failed" }, save)
  await mkdir(join(repo, "results"))
  await writeFile(join(repo, "results/.pilab-exit"), "1")
  execFileSync(resolve("scripts/pilab"), ["experiment", "local", "pid:99999999", "results"], {
    cwd: repo,
  })
  await expect.poll(() => output("result")).toContain("pid:99999999")
  const dir = join(root, ".codex/sessions")
  await mkdir(dir, { recursive: true })
  const rows = [
    { type: "session_meta", payload: { cwd: repo } },
    {
      type: "response_item",
      payload: {
        type: "function_call",
        name: "exec_command",
        call_id: "train",
        arguments: JSON.stringify({ cmd: "python train.py --results results & echo $!" }),
      },
    },
    {
      type: "response_item",
      payload: { type: "function_call_output", call_id: "train", output: "99999998" },
    },
  ]
  await writeFile(join(dir, "log.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n"))
  await expect.poll(() => output("result")).toContain("pid:99999998")
})

test("file starts an interactive agent in its own worktree", async () => {
  const api = connection.client.automations
  await api.setPermission.mutate({ source: "file", allowed: true })
  const { id } = await api.create.mutate({
    ...base(),
    trigger: { ...config("file"), action: "agent", cwd: "worktree" },
    executionMode: "interactive",
    agentId: "test-activity",
  })
  await writeFile(join(repo, "data/new.csv"), "")
  await expect
    .poll(
      async () => {
        const run = (await api.listRuns.query({ automationId: id }))[0]
        return (
          run?.error ??
          (run?.workspaceId
            ? (await connection.client.workspaces.get.query({ id: run.workspaceId })).kind
            : null)
        )
      },
      { timeout: 10000 },
    )
    .toBe("worktree")
})

test("linking a second collection keeps the first collection's pending additions", async () => {
  const c = connection.client
  await c.science.library.connect.mutate({
    kind: "zotero",
    mode: "local",
    libraryType: "user",
    libraryId: "0",
  })
  await c.automations.setCollections.mutate({ projectId, collections: ["ABC"] })
  const id = await start({ ...config("zotero"), watch: "ABC", intervalMinutes: 6 }, save)
  const before = (await state(id))?.checkedAt
  papers = [
    { key: "LATE", data: { title: "Pending paper", DOI: "10.test", itemType: "journalArticle" } },
  ]
  await c.automations.setCollections.mutate({ projectId, collections: ["ABC", "DEF"] })
  expect((await state(id))?.checkedAt).toEqual(before)
  await expect.poll(() => output("result")).toContain("Pending paper")
})

test("GitHub pagination skips older labels when unrelated events move the page", async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({
    id: i,
    event: i >= 99 ? "labeled" : "closed",
    label: { name: "ready" },
    issue: { number: i, title: "Old" },
  }))
  await writeFile(
    join(root, "gh"),
    `#!/bin/sh
case "$*" in
*page=2) cat "${root}/second";;
*) cat "${root}/response";;
esac
`,
  )
  await writeFile(join(root, "response"), JSON.stringify(rows.slice(0, 100)))
  await writeFile(join(root, "second"), JSON.stringify(rows.slice(98)))
  const id = await start({ ...config("label"), watch: "org/repo", pattern: "ready" }, save)
  const checked = (await state(id))?.checkedAt ?? 0
  await writeFile(
    join(root, "response"),
    JSON.stringify([{ ...rows[0], id: 110 }, ...rows.slice(0, 99)]),
  )
  await expect.poll(async () => (await state(id))?.checkedAt).toBeGreaterThan(checked)
  await writeFile(
    join(root, "response"),
    JSON.stringify([
      { ...rows[99], id: 111, issue: { number: 111, title: "New" } },
      { ...rows[0], id: 110 },
      ...rows.slice(0, 98),
    ]),
  )
  await expect.poll(() => output("result")).toContain("New")
  expect(await output("result")).not.toContain("Old")
})

test("offline experiment still needs review when SSH recovers", async () => {
  const ssh = join(root, "ssh")
  await writeFile(ssh, "#!/bin/sh\necho RUNNING\n", { mode: 0o755 })
  execFileSync(resolve("scripts/pilab"), ["experiment", "cluster", "slurm:1234", "/results"], {
    cwd: repo,
  })
  const id = await start({ ...config("experiment"), watch: "cluster", pattern: "" }, save)
  connection.close()
  await app.close()
  await writeFile(ssh, "#!/bin/sh\nexit 255\n")
  await launch()
  await expect.poll(async () => (await state(id))?.error).toContain("cluster")
  await writeFile(join(repo, "EXPERIMENTS.md"), "|Run|Status|\n|---|---|\n|Online|COMPLETED|\n")
  await expect.poll(() => output("result")).toContain("Online")
  // SSH can recover before Slurm returns an accounting record.
  await writeFile(ssh, "#!/bin/sh\nexit 0\n")
  await expect.poll(async () => (await state(id))?.error).toContain("invalid status")
  await writeFile(ssh, "#!/bin/sh\necho FAILED\n")
  await expect.poll(async () => (await state(id))?.missed.length).toBe(1)
  expect(await output("result")).not.toContain("1234")
})

test("a routine cannot answer an agent's pending permission prompt", async () => {
  const c = connection.client
  const { sessionId } = await c.sessions.start.mutate({
    projectId,
    agentId: "test-waiting",
    origin: "routine",
    workspaceMode: "main",
  })
  await expect
    .poll(
      async () =>
        (await c.sessions.projectAgents.query({ projectId })).find(
          (row) => row.kind === "agent" && row.sessionId === sessionId,
        ),
      { timeout: 12000 },
    )
    .toMatchObject({ waitingReason: expect.stringMatching(/permission|question/) })
  const id = await start(
    { ...config("file"), action: "message", target: sessionId },
    "Check {{title}}",
  )
  await writeFile(join(repo, "data/approval.csv"), "")
  await expect
    .poll(async () => (await c.automations.listRuns.query({ automationId: id }))[0]?.error)
    .toContain("waiting")
  expect((await c.terminal.screenText.query({ sessionId })).text).not.toContain("approval.csv")
})

test("edit the check interval inline and see independent routine timestamps", async () => {
  test.setTimeout(90000)
  const id = await start(config("file"), save)
  const page = await app.firstWindow()
  await page.getByTestId("nav-automations").click()
  const row = page.getByTestId("automation-row")
  await row.getByRole("button", { name: "Check every 1 min" }).click({ timeout: 5000 })
  const interval = row.getByRole("spinbutton", { name: "Check every (minutes)" })
  await interval.fill("9")
  await interval.press("Escape")
  await expect(row.getByRole("button", { name: "Check every 1 min" })).toBeVisible()
  await row.getByRole("button", { name: "Check every 1 min" }).click()
  await interval.fill("0")
  await expect(row.getByRole("button", { name: "Save" })).toBeDisabled()
  await interval.fill("2")
  await interval.press("Enter")
  await expect(row.getByRole("button", { name: "Check every 2 min" })).toBeVisible()
  await expect(row.getByTestId("automation-trigger")).toHaveCount(0)
  const api = connection.client.automations
  expect((await api.get.query({ id })).trigger).toEqual({
    ...config("file"),
    intervalMinutes: 2,
  })

  const lastChecked = row.getByTestId("routine-last-checked")
  const lastTriggered = row.getByTestId("routine-last-triggered")
  await expect(lastChecked).toContainText("Last checked:")
  await expect(lastChecked.locator("time")).toBeVisible()
  await expect(lastTriggered).toContainText("Last triggered: Never")
  await writeFile(join(repo, "data/new.csv"), "")
  await expect.poll(() => output("result")).toContain("new.csv")
  const run = (await api.listRuns.query({ automationId: id }))[0]
  const triggeredAt = new Date(run.createdAt).toISOString()
  await expect(lastTriggered.locator("time")).toHaveAttribute("datetime", triggeredAt, {
    timeout: 12000,
  })
  await expect
    .poll(
      async () => Date.parse((await lastChecked.locator("time").getAttribute("datetime")) ?? ""),
      { timeout: 12000 },
    )
    .toBeGreaterThan(run.createdAt)
  await expect(lastTriggered.locator("time")).toHaveAttribute("datetime", triggeredAt)

  connection.close()
  await app.close()
  const reopened = await launch()
  await reopened.getByTestId("nav-automations").click()
  await expect(reopened.getByRole("button", { name: "Check every 2 min" })).toBeVisible()
  await expect(reopened.getByTestId("routine-last-triggered").locator("time")).toHaveAttribute(
    "datetime",
    triggeredAt,
  )
})

test("project header remembers skill shortcuts and runs a routine on demand", async () => {
  const page = await app.firstWindow()
  const routine = await connection.client.automations.create.mutate({
    ...base(),
    enabled: false,
  })
  await page.getByTestId("project-item").click()
  const skills = page.getByTestId("project-view-actions")
  await skills.click()
  await page.getByTestId("project-view-shortcuts-add").click()
  await page.getByRole("button", { name: "survey", exact: true }).click()
  const shortcut = page.getByTestId("project-view-shortcut-skill-survey")
  await expect(shortcut).toBeVisible()
  await page.getByTestId("nav-project-dashboard").click()
  await page.getByTestId("project-item").click()
  await skills.click()
  await expect(shortcut).toBeVisible()
  await page.getByTestId("project-view-routines").click()
  await page.getByTestId(`project-view-shortcut-routine-${routine.id}`).click()
  await expect
    .poll(async () => {
      const runs = await connection.client.automations.listRuns.query({ automationId: routine.id })
      return runs[0]?.state
    })
    .toBe("completed")
})

test("Project status runs the summary workflow from Skills", async () => {
  await connection.client.agents.setProjectChoice.mutate({ projectId, agentId: "test-routine" })
  const page = await app.firstWindow()
  await page.getByTestId("project-item").click()
  await page.getByTestId("project-view-actions").click()
  await page.getByTestId("project-view-status").click()
  await expect(page.getByTestId("workflow-result-text")).toContainText("done")
  expect(await readFile(join(repo, "ROUTINE_RAN.txt"), "utf8")).toContain(
    "Use the project-status skill",
  )
})
