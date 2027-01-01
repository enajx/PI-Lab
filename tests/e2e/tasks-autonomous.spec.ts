import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"
import { connectServer, installChatHooks } from "./fixtures/serverClient"

const execFileAsync = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
const chatStandIn = join(here, "fixtures", "chatStandIn.cjs")
const oneShotStandIn = join(here, "fixtures", "taskOneShotStandIn.cjs")
/** Screenshots for the user, when the run is given a folder for them. */
const shots = process.env.PI_LAB_TEST_SCREENSHOTS

/**
 * Agents on TODO items: the spec check, the autonomous start, the agent
 * approvers and Add TODO. Real built app (hidden windows, own data folder,
 * daemon socket and Claude config folder in a temp folder). Claude Code's
 * executable is pinned in Settings to a stand-in: its one-shot runs (`-p`)
 * print a fixed spec check or review verdict (fixtures/taskOneShotStandIn.cjs),
 * and its interactive sessions are the chat stand-in (fixtures/chatStandIn.cjs),
 * whose turns end through the real Stop hook. No real agent starts and no API
 * key is used.
 */

interface Started {
  app: ElectronApplication
  window: Page
  dataDir: string
  repoDir: string
  todo: string
  /** A line per one-shot run of the stand-in agent; the file exists from the first run on. */
  oneShotRuns: string
}

async function launch(todoLines: string[]): Promise<Started> {
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-ta-")))
  const repoDir = join(dataDir, "repo")
  const standIn = join(dataDir, "stand-in")
  const todo = join(repoDir, "TODO.md")
  const oneShotRuns = join(dataDir, "one-shot-runs.log")
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  await writeFile(join(repoDir, "notes.md"), "# Notes\n")
  await writeFile(todo, ["# TODO", "", "## Implementation", "", ...todoLines, ""].join("\n"))
  await execFileAsync("git", ["-C", repoDir, "add", "."])
  await execFileAsync("git", [
    "-C",
    repoDir,
    "-c",
    "user.name=PI Lab Test",
    "-c",
    "user.email=test@pi-lab.local",
    "commit",
    "-m",
    "fixture",
  ])
  await writeFile(
    standIn,
    [
      "#!/bin/sh",
      `for arg in "$@"; do [ "$arg" = "-p" ] && echo run >> '${oneShotRuns}' && exec '${process.execPath}' '${oneShotStandIn}' "$@"; done`,
      `exec '${process.execPath}' '${chatStandIn}' claude "$@"`,
      "",
    ].join("\n"),
  )
  await chmod(standIn, 0o755)
  const app = await electron.launch({
    executablePath: electronPath,
    args: [join(desktop, "out", "main", "index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
      CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
    },
  })
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const pinned = connectServer(dataDir)
  await installChatHooks(pinned.client, dataDir, "claude-code")
  await pinned.client.settings.updateAgents.mutate({
    executableOverrides: { "claude-code": standIn },
    defaultAgentId: "claude-code",
  })
  pinned.close()
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  if (shots) await mkdir(shots, { recursive: true })
  return { app, window, dataDir, repoDir, todo, oneShotRuns }
}

async function shot(window: Page, name: string): Promise<void> {
  if (shots) await window.screenshot({ path: join(shots, `${name}.png`) })
}

function today(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
}

async function chooseApprover(window: Page, label: string): Promise<void> {
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-review").click()
  const approver = window.getByLabel("Who approves agent work")
  await expect(approver.locator("option")).toHaveText([
    "You",
    "The agent that did the work",
    "Another agent",
    "No one (no review)",
  ])
  await approver.selectOption({ label })
  await window.getByTestId("settings-back").click()
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
}

/** The agent session's turn ends (the stand-in answers "hello" and its Stop hook runs). */
async function endTurn(dataDir: string): Promise<string> {
  const server = connectServer(dataDir)
  const deadline = Date.now() + 30_000
  let sessionId: string | null = null
  while (!sessionId && Date.now() < deadline) {
    const sessions = await server.client.sessions.taskSessions.query()
    sessionId = sessions[0]?.live ? sessions[0].sessionId : null
    if (!sessionId) await new Promise((resolve) => setTimeout(resolve, 200))
  }
  if (!sessionId) throw new Error("No task session started")
  // Wait until the stand-in has drawn its screen and takes input.
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  const sent = await server.client.chat.send.mutate({
    sessionId,
    messageId: `e2e-${Date.now()}`,
    text: "hello",
  })
  server.close()
  expect(sent.status).toBe("sent")
  return sessionId
}

test("Autonomous: the spec check asks, the answers go into the item, the agent starts in a worktree, and another agent approves", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(240_000)
  const started = await launch(["- [ ] Plot the loss curves"])
  const { app, window, dataDir, todo } = started
  try {
    await chooseApprover(window, "Another agent")
    await window.getByTestId("nav-settings").click()
    await window.getByTestId("settings-nav-review").click()
    await expect(window.getByLabel("Reviewer agent")).toHaveValue("")
    await shot(window, "01-settings-review")
    await window.getByTestId("settings-back").click()
    await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
    await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })

    // Assign to agent > Autonomous on the card: the check needs input, so the TODO view asks.
    const frame = window
      .locator('[data-testid^="task-card-frame-"]')
      .filter({ hasText: "Plot the loss curves" })
    await frame.hover()
    await frame.getByRole("button", { name: "Assign to agent" }).click()
    await window.getByLabel("Autonomous").check()
    await shot(window, "02-agent-menu-autonomous")
    await window.getByRole("button", { name: "Start" }).click()
    const view = window.getByTestId("todo-view")
    const spec = view.getByTestId("todo-spec-check")
    await expect(spec.getByTestId("todo-spec-state")).toHaveText("Needs input", {
      timeout: 30_000,
    })
    await expect(spec).toContainText("The autonomous agent starts once the check passes.")
    await expect(frame.getByTestId("task-spec-mark")).toHaveAttribute("data-state", "needs-input")
    await shot(window, "03-spec-check-questions")
    expect(await readFile(todo, "utf8")).toContain("- [ ] Plot the loss curves\n")

    // The answer goes into the details; the check passes and the agent starts.
    await spec.getByLabel("How do we know it is done?").fill("loss.png shows both runs.")
    await spec.getByRole("button", { name: "Add answers and check again" }).click()
    await expect
      .poll(async () => readFile(todo, "utf8"), { timeout: 30_000 })
      .toMatch(
        /- \[~\] Plot the loss curves #id\/\w+ #status\/wip\n {2}Question: How do we know it is done\?\n {2}Answer: loss\.png shows both runs\.\n/,
      )
    await expect(window.getByTestId("science-tasks")).toBeHidden({ timeout: 30_000 })
    await expect(
      window.getByTestId("central-tab-select").filter({ hasText: "Plot the loss curves" }),
    ).toBeVisible()
    await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
    await expect(frame.getByTestId("task-agent-running")).toBeVisible({ timeout: 30_000 })
    await shot(window, "04-autonomous-running")
    const server = connectServer(dataDir)
    const [session] = await server.client.sessions.taskSessions.query()
    const projectId = session?.projectId ?? ""
    const workspaces = await server.client.workspaces.list.query({ projectId })
    server.close()
    expect(workspaces.find((entry) => entry.id === session?.workspaceId)?.kind).toBe("worktree")

    // The agent ends its turn: the reviewer agent approves.
    await endTurn(dataDir)
    await expect
      .poll(async () => readFile(todo, "utf8"), { timeout: 60_000 })
      .toMatch(
        new RegExp(
          `- \\[x\\] Plot the loss curves #id/\\w+ #status/done #review/approved\\n(.*\\n)* {2}Review \\(${today()}, another agent\\): Approved\\. The work does what the item asks\\.\\n`,
        ),
      )
    await shot(window, "05-approved-by-another-agent")
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test("Opening an item with no verdict starts no check and no agent, from every place that opens it", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(120_000)
  const started = await launch([
    "- [ ] Plot the loss curves #id/plot1 #status/planned",
    "  - [ ] Choose the colours #id/colour1 #status/planned",
    "- [ ] Write the caption #id/caption1 #status/planned #blocks/plot1",
  ])
  const { app, window, dataDir, todo, oneShotRuns } = started
  try {
    const before = await readFile(todo, "utf8")
    await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
    await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
    const view = window.getByTestId("todo-view")
    const title = view.getByLabel("Title", { exact: true })

    // A card, its sub-task, back to the parent, and a linked task.
    await window
      .locator('[data-testid="task-card"][data-feature-label="Plot the loss curves"]')
      .click()
    await expect(title).toHaveValue("Plot the loss curves")
    await view.getByRole("button", { name: "Choose the colours" }).click()
    await expect(title).toHaveValue("Choose the colours")
    await view.getByTestId("todo-parent").getByRole("button").click()
    await expect(title).toHaveValue("Plot the loss curves")
    await view
      .getByTestId("todo-links-blocked-by")
      .getByRole("button", { name: "Write the caption" })
      .click()
    await expect(title).toHaveValue("Write the caption")
    await view.getByRole("button", { name: "Close task" }).click()

    // A list row, then the pop-up.
    await window.getByRole("button", { name: "List view" }).click()
    await window
      .getByTestId("task-row")
      .filter({ hasText: "Plot the loss curves" })
      .getByRole("button", { name: /^Plot the loss curves/ })
      .click()
    await expect(title).toHaveValue("Plot the loss curves")
    await view.getByRole("button", { name: "Open as pop-up" }).click()
    await expect(window.getByTestId("todo-popup").getByLabel("Title", { exact: true })).toHaveValue(
      "Plot the loss curves",
    )

    // Time for a started run to reach the stand-in: there is none, and no session or change.
    await window.waitForTimeout(3_000)
    expect(existsSync(oneShotRuns)).toBe(false)
    const server = connectServer(dataDir)
    expect(await server.client.sessions.taskSessions.query()).toEqual([])
    server.close()
    expect(await readFile(todo, "utf8")).toBe(before)

    // The user's click on Check spec runs one check. Its questions stay closed until opened.
    await view.getByRole("button", { name: "Check spec" }).click()
    const spec = view.getByTestId("todo-spec-check")
    await expect(spec.getByTestId("todo-spec-state")).toHaveText("Needs input", {
      timeout: 30_000,
    })
    expect(await readFile(oneShotRuns, "utf8")).toBe("run\n")
    await expect(spec).toContainText("1 question")
    const answer = spec.getByLabel("How do we know it is done?")
    await expect(answer).toBeHidden()
    await spec.getByText("Needs input").click()
    await expect(answer).toBeVisible()
    // One row at first; it grows with the text.
    const height = async () => (await answer.boundingBox())?.height ?? 0
    const oneRow = await height()
    expect(oneRow).toBeLessThan(36)
    await answer.fill("One\nTwo\nThree")
    expect(await height()).toBeGreaterThan(oneRow + 20)
    // Open questions do not keep the pop-up open on Escape.
    await window.getByTestId("todo-popup").focus()
    await window.keyboard.press("Escape")
    await expect(window.getByTestId("todo-popup")).toHaveCount(0)
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test("The agent that did the work approves its own work when asked", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(240_000)
  const started = await launch([
    "- [ ] Plot the loss curves",
    "  Question: How do we know it is done?",
    "  Answer: loss.png shows both runs.",
  ])
  const { app, window, dataDir, todo } = started
  try {
    await chooseApprover(window, "The agent that did the work")
    await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
    await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
    const frame = window
      .locator('[data-testid^="task-card-frame-"]')
      .filter({ hasText: "Plot the loss curves" })
    await frame.hover()
    await frame.getByRole("button", { name: "Assign to agent" }).click()
    await window.getByLabel("Autonomous").check()
    // Autonomous takes the model and effort chosen in the menu, like Supervised.
    await window.getByLabel("Model", { exact: true }).selectOption({ label: "Custom" })
    await window.getByLabel("Custom", { exact: true }).fill("test-model")
    await window.getByLabel("Reasoning effort").selectOption("high")
    await window.getByRole("button", { name: "Start" }).click()
    await expect
      .poll(async () => readFile(todo, "utf8"), { timeout: 30_000 })
      .toMatch(/#status\/wip/)
    await expect
      .poll(
        async () =>
          (await execFileAsync("ps", ["-ax", "-o", "command"])).stdout
            .split("\n")
            .find((line) => line.includes(chatStandIn)) ?? "",
        { timeout: 30_000 },
      )
      .toMatch(/--model test-model .*--effort high/)
    await endTurn(dataDir)
    await expect
      .poll(async () => readFile(todo, "utf8"), { timeout: 60_000 })
      .toMatch(
        new RegExp(
          `- \\[x\\] Plot the loss curves #id/\\w+ #status/done #review/approved\\n(.*\\n)* {2}Review \\(${today()}, the agent that did the work\\): Approved\\.\\n`,
        ),
      )
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test("Add TODO: Interview and Add and delegate from the command palette", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(240_000)
  const started = await launch(["- [ ] Existing item"])
  const { app, window, dataDir, todo } = started
  try {
    // Command palette > Add TODO > Interview: the check's question, then the item is written.
    await window.keyboard.press("ControlOrMeta+Shift+p")
    await expect(window.getByTestId("command-palette")).toBeVisible({ timeout: 30_000 })
    await window.keyboard.type("Add TODO")
    await window.keyboard.press("Enter")
    const dialog = window.getByTestId("quick-add-todo")
    await expect(dialog).toBeVisible()
    await dialog.getByLabel("Title").fill("Sweep learning rates")
    await dialog.getByLabel("Heading").selectOption({ label: "TODO / Implementation" })
    await dialog.getByLabel("Priority").selectOption({ label: "High" })
    await shot(window, "06-add-todo-dialog")
    await dialog.getByRole("button", { name: "Interview" }).click()
    await dialog.getByLabel("How do we know it is done?").fill("A table of the five runs.")
    await shot(window, "07-add-todo-interview")
    await dialog.getByRole("button", { name: "Add answers and check again" }).click()
    await expect(dialog.getByTestId("quick-add-done")).toBeVisible({ timeout: 30_000 })
    expect(await readFile(todo, "utf8")).toMatch(
      /- \[ \] Sweep learning rates #id\/\w+ #status\/planned #priority\/high\n {2}Question: How do we know it is done\?\n {2}Answer: A table of the five runs\.\n/,
    )
    await dialog.getByRole("button", { name: "Close" }).first().click()

    // Open Add TODO from the project view through the command palette.
    await window.getByTestId("project-item").click()
    await window.getByTestId("panel-tab-todos").click()
    await window.keyboard.press("ControlOrMeta+Shift+p")
    await expect(window.getByTestId("command-palette")).toBeVisible()
    await window.keyboard.type("Add TODO")
    await window.keyboard.press("Enter")
    await dialog.getByLabel("Title").fill("Plot the loss curves")
    await dialog.getByRole("button", { name: "Add and delegate" }).click()
    await expect(dialog.getByLabel("How do we know it is done?")).toBeVisible({ timeout: 30_000 })
    expect(await readFile(todo, "utf8")).toMatch(
      /- \[ \] Plot the loss curves #id\/\w+ #status\/planned\n/,
    )
    await dialog.getByLabel("How do we know it is done?").fill("loss.png shows both runs.")
    await dialog.getByRole("button", { name: "Add answers and check again" }).click()
    await expect(dialog.getByTestId("quick-add-done")).toContainText("autonomous agent started", {
      timeout: 30_000,
    })
    await shot(window, "08-add-and-delegate-started")
    await expect
      .poll(async () => readFile(todo, "utf8"), { timeout: 30_000 })
      .toMatch(
        /- \[~\] Plot the loss curves #id\/\w+ #status\/wip\n {2}Question: How do we know it is done\?\n {2}Answer: loss\.png shows both runs\.\n/,
      )
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
