import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { pinOneShotStandIn } from "./fixtures/oneShotPin"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"

/**
 * The Tasks restyle and the "being worked on" look, in the built app: the
 * Display panel, Add task in columns and list sections, done tasks last, and
 * the accent bar of [~] tasks and of tasks with a running agent. Agents are
 * PI Lab's test-mode stand-ins (Test Activity); no real agent CLI starts.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

let app: ElectronApplication
let dataDir: string
let repoDir: string

const TODO = [
  "# TODO",
  "",
  "## Implementation",
  "",
  "- [ ] Parse human Markdown #id/parse1 #label/ui",
  "- [x] Old step #id/old1",
  "- [ ] Write the docs #id/docs1",
  "",
  "## Experiments",
  "",
  "- [~] Run benchmark #id/bench1 #priority/high #label/ml",
  "- [ ] Plot the curves #id/plot1",
  "- [ ] Tune the rates #id/tune1",
  "",
].join("\n")

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-restyle-"))
  repoDir = join(dataDir, "repo")
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  const git = (args: string[]) => execFileAsync("git", ["-C", repoDir, ...args])
  await git(["config", "user.email", "test@pi-lab.local"])
  await git(["config", "user.name", "PI Lab Test"])
  await writeFile(join(repoDir, "TODO.md"), TODO)
  await git(["add", "."])
  await git(["commit", "-m", "initial"])
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
    },
  })
  // Opening a TODO view runs the spec check: a stand-in, never the real agent.
  await expect((await app.firstWindow()).getByTestId("app-ready")).toBeVisible({
    timeout: 30_000,
  })
  await pinOneShotStandIn(dataDir)
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

type Window = Awaited<ReturnType<ElectronApplication["firstWindow"]>>

async function openTasks(window: Window) {
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
}

const todoFile = () => readFile(join(repoDir, "TODO.md"), "utf8")

test("Tasks keeps a compact row, finds tasks with Cmd+F and uses the theme text for done tasks", async () => {
  const window = await app.firstWindow()
  await openTasks(window)
  const search = window.getByTestId("tasks-search")
  const picker = window.getByTestId("tasks-project-select")
  await picker.click()
  await window.getByRole("option", { name: "repo", exact: true }).click()
  const display = window.getByRole("button", { name: "Display", exact: true })
  const create = window.getByRole("button", { name: "New task", exact: true })
  const importIssues = window.getByRole("button", { name: "Import issues", exact: true })
  await expect(importIssues).toBeVisible()
  const board = window.getByTestId("tasks-board")
  const mac = process.platform === "darwin"
  await expect(search).toHaveAttribute(
    "placeholder",
    mac ? "Search tasks (cmd+f)" : "Search tasks (ctrl+f)",
  )
  await window.keyboard.press(mac ? "Meta+f" : "Control+f")
  await expect(search).toBeFocused()
  await expect(display).toHaveText("")
  await expect(create).toHaveText("New")
  await expect(importIssues).toHaveText("Import")
  await window.getByTestId("status-bar-ux-theme").click()
  const menu = window.getByRole("combobox", { name: "UX theme" })
  const themes = await menu.evaluate((select: HTMLSelectElement) =>
    Array.from(select.options, (option) => option.value),
  )
  for (const theme of themes) {
    await menu.selectOption(theme)
    for (const width of [670, 320]) {
      await board.evaluate((el, width) => {
        el.style.maxWidth = `${width}px`
      }, width)
      await expect(picker.getByText("repo", { exact: true })).toBeVisible()
      const bounds = await board.boundingBox()
      if (!bounds) throw new Error("Missing Tasks board")
      let right = bounds.x
      const row = (await search.boundingBox())?.y
      for (const control of [
        picker,
        search,
        window.getByLabel("All statuses"),
        display,
        window.getByTestId("tasks-view-toggle"),
        create,
        importIssues,
      ]) {
        const box = await control.boundingBox()
        if (!box || row == null) throw new Error("Missing Tasks control")
        expect(box.x, theme).toBeGreaterThanOrEqual(right)
        expect(Math.abs(box.y - row), theme).toBeLessThanOrEqual(2)
        right = box.x + box.width
      }
      expect(right, theme).toBeLessThanOrEqual(bounds.x + bounds.width)
    }
  }
  await window.keyboard.press("Escape")
  for (const mode of ["light", "dark"]) {
    if (mode === "dark") {
      await window.getByTestId("nav-settings").click()
      await window.getByTestId("settings-nav-appearance").click()
      await window.getByTestId("settings-theme-mode").selectOption(mode)
      await window.getByTestId("settings-back").click()
    }
    await expect(window.locator("html")).toHaveCSS("color-scheme", mode)
    await display.click()
    await window
      .getByTestId("tasks-display-panel")
      .getByRole("button", { name: "Show done" })
      .click()
    await window.keyboard.press("Escape")
    const title = window.getByText("Old step", { exact: true })
    await expect(title).toBeVisible()
    const foreground = await window.evaluate(() => getComputedStyle(document.body).color)
    await expect(title).toHaveCSS("color", foreground)
    await expect(window.getByTestId("task-card").filter({ hasText: "Old step" })).toHaveCSS(
      "opacity",
      "1",
    )
    await window.getByRole("button", { name: "List view" }).click()
    await expect(title).toHaveCSS("color", foreground)
    await expect(window.getByTestId("task-row").filter({ hasText: "Old step" })).toHaveCSS(
      "opacity",
      "1",
    )
  }
})

test("Display fields, Add task in a column and a list section, and done tasks last", async () => {
  const window = await app.firstWindow()
  await openTasks(window)
  const card = (title: string) => window.getByTestId("task-card").filter({ hasText: title })

  // Cards: id on top, status icon, label pill, and the Updated line from git.
  const bench = card("Run benchmark")
  await expect(bench.getByTestId("task-card-id")).toHaveText("bench1")
  await expect(bench.getByTestId("task-status-icon")).toHaveAttribute("data-status", "wip")
  await expect(bench.getByTestId("task-label")).toHaveText("ml")
  await expect(bench.getByTestId("task-updated")).toHaveText(/^Updated (just now|\d+m ago)$/, {
    timeout: 15_000,
  })

  // The Display panel hides labels for the chosen project; Settings > Tasks keeps the default.
  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("option", { name: "repo", exact: true }).click()
  await window.getByRole("button", { name: "Display" }).click()
  const panel = window.getByTestId("tasks-display-panel")
  await expect(panel).toContainText("This changes this project only.")
  await expect(panel.getByRole("button", { name: "Git issue" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await panel.getByRole("button", { name: "Labels" }).click()
  await expect(bench.getByTestId("task-label")).toHaveCount(0)
  await window.keyboard.press("Escape")

  // A ghost card under a heading column writes a planned task at the end of that heading.
  const experiments = window.getByRole("group", { name: "TODO / Experiments" })
  await experiments.getByRole("button", { name: "Add task", exact: true }).click()
  await experiments.getByRole("textbox", { name: "New task title" }).fill("Collect figures")
  await experiments.getByRole("textbox", { name: "New task title" }).press("Enter")
  await expect
    .poll(todoFile)
    .toMatch(
      /- \[ \] Tune the rates #id\/tune1\n- \[ \] Collect figures #id\/\w+ #status\/planned\n/,
    )
  await expect(card("Collect figures")).toBeVisible()

  // List grouped by headings: done tasks are last; the section's Add task row writes there.
  await window.getByRole("button", { name: "List view" }).click()
  await window.getByRole("button", { name: "Display" }).click()
  await window.getByRole("button", { name: "Group by headings" }).click()
  await window.getByRole("button", { name: "Show done" }).click()
  await window.keyboard.press("Escape")
  const implementation = window
    .getByTestId("task-list-group")
    .filter({ has: window.getByTestId("task-list-heading").filter({ hasText: "Implementation" }) })
  const rows = implementation.getByTestId("task-row")
  await expect(rows).toHaveCount(3)
  await expect(rows.last()).toContainText("Old step")
  await expect(rows.last()).toHaveAttribute("data-done", "true")
  await implementation.getByRole("button", { name: "Add task", exact: true }).click()
  await implementation.getByRole("textbox", { name: "New task title" }).fill("Review the plots")
  await implementation.getByRole("textbox", { name: "New task title" }).press("Enter")
  await expect
    .poll(todoFile)
    .toMatch(
      /- \[ \] Write the docs #id\/docs1\n+- \[ \] Review the plots #id\/\w+ #status\/planned\n+## Experiments/,
    )

  // The project's choice was saved; Settings > Tasks still shows Labels in the default.
  await window.getByRole("link", { name: "Settings", exact: true }).click()
  await window.getByTestId("settings-nav-tasks").click()
  await expect(
    window.getByTestId("settings-task-display").getByRole("button", { name: "Labels" }),
  ).toHaveAttribute("aria-pressed", "true")
})

test("The board by status has four columns; a hidden column's tasks show in the one before it", async () => {
  await writeFile(
    join(repoDir, "TODO.md"),
    TODO.replace("- [ ] Tune the rates #id/tune1", "- [~] Tune the rates #id/tune1 #status/review"),
  )
  const window = await app.firstWindow()
  await openTasks(window)
  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("option", { name: "repo", exact: true }).click()
  await window.getByRole("button", { name: "Display" }).click()
  await window.getByRole("button", { name: "Group by Kanban" }).click()
  const lane = (name: string) => window.getByRole("group", { name, exact: true })
  for (const name of ["Todo", "In Progress", "Review", "Done"])
    await expect(lane(name)).toBeVisible()
  await expect(lane("Review").getByTestId("task-card")).toHaveText(/Tune the rates/)
  await expect(lane("In Progress").getByTestId("task-card")).toHaveCount(1)

  // Review hidden: its task shows inside In Progress. The choice is saved for the project.
  const columns = window.getByRole("group", { name: "Board columns" })
  // The box follows the saved setting, so it changes once the save is back.
  await columns.getByRole("checkbox", { name: "Review" }).click()
  await expect(columns.getByRole("checkbox", { name: "Review" })).not.toBeChecked()
  await expect(lane("Review")).toHaveCount(0)
  await expect(lane("In Progress").getByTestId("task-card")).toHaveCount(2)
  await expect(
    lane("In Progress").getByTestId("task-card").filter({ hasText: "Tune the rates" }),
  ).toBeVisible()
  await window.keyboard.press("Escape")
  await window.screenshot({ path: join(".cache", "screens", "tasks-board-columns.png") })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="library"]').click()
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await window.getByRole("button", { name: "Display" }).click()
  await window.getByRole("button", { name: "Group by Kanban" }).click()
  await expect(columns.getByRole("checkbox", { name: "Review" })).not.toBeChecked()
  await expect(lane("Review")).toHaveCount(0)

  // The last shown column can't be hidden.
  await columns.getByRole("checkbox", { name: "Todo" }).click()
  await expect(columns.getByRole("checkbox", { name: "Todo" })).not.toBeChecked()
  await columns.getByRole("checkbox", { name: "In Progress" }).click()
  await expect(columns.getByRole("checkbox", { name: "In Progress" })).not.toBeChecked()
  await expect(columns.getByRole("checkbox", { name: "Done" })).toBeChecked()
  await expect(columns.getByRole("checkbox", { name: "Done" })).toBeDisabled()
  await expect(lane("Done").getByTestId("task-card")).toHaveCount(5)
})

test("A [~] task shows a still bar; a running agent's task, one turned [~] while it runs, and one linked by hand pulse", async () => {
  test.setTimeout(120_000)
  const window = await app.firstWindow()
  await openTasks(window)
  const frame = (title: string) =>
    window.locator('[data-testid^="task-card-frame-"]').filter({ hasText: title })
  const bar = (title: string) => frame(title).getByTestId("task-worked-on-bar")

  // A [~] task with no agent: tint and a still bar.
  await expect(frame("Run benchmark").getByTestId("task-card")).toHaveAttribute(
    "data-worked-on",
    "wip",
  )
  await expect(bar("Run benchmark")).toHaveAttribute("data-state", "wip")
  await expect(bar("Parse human Markdown")).toHaveCount(0)

  // An agent started from a card: its bar is green and pulses, the initials open the session.
  await frame("Parse human Markdown").hover()
  await frame("Parse human Markdown").getByRole("button", { name: "Agent", exact: true }).click()
  await window.getByLabel("Agent to start").selectOption({ label: "Test Activity" })
  await window.getByLabel("Main checkout").check()
  await window.getByRole("button", { name: "Start" }).click()
  await expect(window.getByTestId("science-tasks")).toBeHidden({ timeout: 10_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(bar("Parse human Markdown")).toHaveAttribute("data-state", "working", {
    timeout: 30_000,
  })
  await expect(bar("Parse human Markdown")).toHaveClass(/motion-safe:animate-pulse/)
  await expect(frame("Parse human Markdown").getByTestId("task-agent-running")).toBeVisible()

  // A task an agent's edit turns [~] while that agent runs is linked to it.
  await writeFile(
    join(repoDir, "TODO.md"),
    (await todoFile()).replace(
      "- [ ] Plot the curves #id/plot1",
      "- [~] Plot the curves #id/plot1",
    ),
  )
  await expect(bar("Plot the curves")).toHaveAttribute("data-state", "working", {
    timeout: 30_000,
  })

  // Link to running agent on a card links it by hand, through the session's task columns.
  await frame("Tune the rates").hover()
  const linkAgent = frame("Tune the rates").getByRole("button", { name: "Link to running agent" })
  await expect(linkAgent).toHaveCount(0)
  await window.getByRole("link", { name: "Settings", exact: true }).click()
  await window.getByTestId("settings-nav-experimental").click()
  const toggle = window.getByTestId("settings-link-task-agent")
  await expect(toggle).toHaveAttribute("data-checked", "false")
  await toggle.click()
  await expect(toggle).toHaveAttribute("data-checked", "true")
  await window.getByTestId("settings-back").click()
  await frame("Tune the rates").hover()
  await frame("Tune the rates").getByRole("button", { name: "Link to running agent" }).click()
  await window
    .getByRole("menu", { name: "Link to running agent" })
    .getByRole("menuitem", { name: /Test Activity/ })
    .click()
  await expect(bar("Tune the rates")).toHaveAttribute("data-state", "working", {
    timeout: 30_000,
  })
  await expect(frame("Tune the rates").getByTestId("task-agent-running")).toBeVisible()

  // Reduced motion: the bar does not pulse.
  await window.emulateMedia({ reducedMotion: "reduce" })
  const animation = await bar("Tune the rates").evaluate(
    (element) => getComputedStyle(element).animationName,
  )
  expect(animation).toBe("none")
})
