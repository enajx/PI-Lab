import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { expectLowerRight } from "./fixtures/notices"
import { pinOneShotStandIn } from "./fixtures/oneShotPin"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

/** A valid 1x1 PNG, the file attached in the TODO view test. */
const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

let app: ElectronApplication
let dataDir: string
let repoDir: string

async function initRepo(dir: string): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main", dir])
  const run = (args: string[]) => execFileAsync("git", ["-C", dir, ...args])
  await run(["config", "user.email", "test@pi-lab.local"])
  await run(["config", "user.name", "PI Lab Test"])
  await writeFile(join(dir, "AGENTS.md"), "# Instructions\n\nThis repository is a test fixture.\n")
  await writeFile(
    join(dir, "TODO.md"),
    [
      "# TODO",
      "",
      "## Implementation",
      "",
      "- [ ] Parse human Markdown",
      "",
      "## Experiments",
      "",
      "- [~] Run benchmark #priority/high #label/ml #owner/alex #rq/RQ1.1",
      "",
    ].join("\n"),
  )
  await writeFile(
    join(dir, "RESEARCH.md"),
    "# Research\n\n### RQ1 · Warmup\n\nDoes a longer warmup help small models?\n",
  )
  await writeFile(
    join(dir, "EXPERIMENTS.md"),
    [
      "# Subquestions",
      "",
      "| Research question | Subquestion ID | Subquestion |",
      "| --- | --- | --- |",
      '| [RQ1 · Warmup](RESEARCH.md#rq1) | <a id="rq1.1"></a>RQ1.1 | Does warmup reduce loss spikes? |',
      "",
    ].join("\n"),
  )
  await run(["add", "."])
  await run(["commit", "-m", "initial"])
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-tasks-"))
  repoDir = join(dataDir, "repo")
  await initRepo(repoDir)
  // The file the native file picker returns in test mode ("Add link or file").
  await writeFile(join(dataDir, "figure.png"), Buffer.from(ONE_PIXEL_PNG, "base64"))
  // A stand-in GitHub CLI on PATH: every branch has pull request #54. No real gh runs.
  const ghDir = join(dataDir, "gh-bin")
  await mkdir(ghDir)
  await writeFile(
    join(ghDir, "gh"),
    `#!/bin/sh\nif [ "$1 $2" = "pr view" ]; then echo '{"number":54,"url":"https://github.com/example/repo/pull/54"}'; exit 0; fi\necho "stand-in gh: $*" >&2\nexit 1\n`,
  )
  await chmod(join(ghDir, "gh"), 0o755)
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
      PI_LAB_TEST_PICK_FILE: join(dataDir, "figure.png"),
      PATH: `${ghDir}:${process.env.PATH}`,
    },
  })
  // A spec check would run a stand-in, never the real agent.
  await expect((await app.firstWindow()).getByTestId("app-ready")).toBeVisible({
    timeout: 30_000,
  })
  await pinOneShotStandIn(dataDir)
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("Tasks reads and surgically updates the project's TODO Markdown", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })

  const tasksNav = window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]')
  await tasksNav.hover()
  await expect(window.getByTestId("sidebar-feature-help-label")).toHaveText("Tasks")
  await expect(window.getByTestId("sidebar-feature-help-description")).toHaveText(
    "Manage every project's TODO Markdown from one list or Kanban.",
  )
  await tasksNav.click()
  await expect(window.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })
  // The Kanban board is the default view.
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible()
  await window.getByRole("button", { name: "List view" }).click()
  await expect(window.getByTestId("task-row")).toHaveCount(2)
  await expect(window.getByText("Parse human Markdown")).toBeVisible()
  await expect(window.getByTestId("task-label").filter({ hasText: "ml" })).toBeVisible()
  // Group by sits in the Display panel.
  await expect(window.getByText("Group by", { exact: true })).toHaveCount(0)
  await openDisplay(window)
  await window.getByRole("button", { name: "No grouping" }).hover()
  await expect(window.getByTestId("sidebar-feature-help-label")).toHaveText("No grouping")
  await expect(window.getByTestId("sidebar-feature-help-description")).toHaveText(
    "Show all tasks in one flat list",
  )

  // List grouping clusters each project's tasks by their nearest Markdown heading.
  await window.getByRole("button", { name: "Group by headings" }).click()
  await expect(window.getByTestId("tasks-heading-list")).toBeVisible()
  await expect(window.getByTestId("task-list-heading")).toHaveText([
    "TODO / Implementation",
    "TODO / Experiments",
  ])
  await window.getByRole("button", { name: "No grouping" }).click()

  // Heading Kanban follows the document structure and includes both sections.
  await window.getByRole("button", { name: "Kanban view" }).click()
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible()
  await expect(window.getByText("TODO / Implementation")).toBeVisible()
  await expect(window.getByText("TODO / Experiments")).toBeVisible()

  // A single visible heading stays capped instead of stretching to its task's max-content width.
  await window.getByRole("button", { name: "Hide TODO / Experiments column" }).click()
  const singleHeadingWidth = await window
    .getByRole("group", { name: "TODO / Implementation" })
    .evaluate((column) => column.getBoundingClientRect().width)
  expect(singleHeadingWidth).toBeLessThanOrEqual(360)
  await window
    .getByRole("button", {
      name: "Restore hidden columns for repo (1 hidden, 1 task in hidden columns)",
    })
    .click()
  await window
    .getByRole("menuitemcheckbox", {
      name: "Show TODO / Experiments column (1 task)",
    })
    .click()

  // Kanban columns wrap at narrow widths, and cards stay inside their own non-overlapping column.
  await window.setViewportSize({ width: 800, height: 700 })
  await openDisplay(window)
  await window.getByRole("button", { name: "Group by Kanban" }).click()
  await window.keyboard.press("Escape")
  const stageLayout = await window.getByTestId("tasks-status-board").evaluate((board) => {
    const columns = [...board.querySelectorAll('[data-testid="adaptive-board-grid"] > fieldset')]
    return {
      columnCount: columns.length,
      scrollWidth: board.parentElement?.scrollWidth ?? 0,
      clientWidth: board.parentElement?.clientWidth ?? 0,
      columns: columns.map((column) => {
        const bounds = column.getBoundingClientRect()
        const card = column.querySelector('[data-testid="task-card"]')?.getBoundingClientRect()
        return {
          left: bounds.left,
          right: bounds.right,
          top: bounds.top,
          bottom: bounds.bottom,
          width: bounds.width,
          cardLeft: card?.left ?? null,
          cardRight: card?.right ?? null,
        }
      }),
    }
  })
  expect(stageLayout.columnCount).toBe(4)
  for (const lane of ["Todo", "In Progress", "Review", "Done"]) {
    await expect(window.getByRole("heading", { name: lane })).toBeVisible()
  }
  await expect(window.getByRole("button", { name: "Hide Todo column" })).toHaveCount(0)
  expect(stageLayout.scrollWidth).toBeLessThanOrEqual(stageLayout.clientWidth + 1)
  for (const [index, geometry] of stageLayout.columns.entries()) {
    expect(geometry.width).toBeLessThanOrEqual(360)
    for (const other of stageLayout.columns.slice(index + 1)) {
      const separated =
        geometry.right <= other.left ||
        other.right <= geometry.left ||
        geometry.bottom <= other.top ||
        other.bottom <= geometry.top
      expect(separated).toBe(true)
    }
    if (geometry.cardLeft !== null) {
      expect(geometry.cardLeft).toBeGreaterThanOrEqual(geometry.left)
      expect(geometry.cardRight).toBeLessThanOrEqual(geometry.right)
    }
  }

  // Return to the list and complete one task through the UI.
  await window.getByRole("button", { name: "List" }).click()
  await window.getByRole("button", { name: "Mark done" }).first().click()
  await expect
    .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
    .toMatch(/- \[x\] Parse human Markdown #id\/[a-f0-9]{12} #status\/done/)
  await expect(window.getByText("Parse human Markdown")).toBeHidden()
  await window.getByRole("button", { name: "Display" }).click()
  await window.getByRole("button", { name: "Show done" }).click()
  await window.keyboard.press("Escape")
  await expect(window.getByText("Parse human Markdown")).toBeVisible()

  // Creating a task writes it to TODO.md rather than an application database.
  await window.getByRole("button", { name: "New task" }).click()
  await window.getByLabel("Title").fill("Write the report")
  await window.getByLabel("Details").fill("Summarize the benchmark results.")
  await window.getByRole("button", { name: "Save" }).click()
  await expect
    .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
    .toContain("Write the report")
  await expect(window.getByText("Write the report")).toBeVisible()
})

type Window = Awaited<ReturnType<ElectronApplication["firstWindow"]>>

/** Open the Tasks Display panel (Group by and the fields on rows and cards), unless it is open. */
async function openDisplay(window: Window) {
  if (await window.getByTestId("tasks-display-panel").isVisible()) return
  await window.getByRole("button", { name: "Display" }).click()
  await expect(window.getByTestId("tasks-display-panel")).toBeVisible()
}

/** Where the TODO view opens: a tab in the Tasks right panel, or a pop-up. */
type TodoViewMode = "panel" | "popup"

/** Open the Tasks tab and show the board. */
async function openTasks(window: Window) {
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
}

/**
 * Open the Tasks tab and the TODO view of the "Run benchmark" task, in `mode`
 * (switched with the view's own button when it is not the default side panel).
 */
async function openBenchmarkTodo(window: Window, mode: TodoViewMode) {
  await openTasks(window)
  const card = window.getByTestId("task-card").filter({ hasText: "Run benchmark" })
  // The priority shows as a flag on the card.
  await expect(card.getByRole("img", { name: "Priority: High" })).toBeVisible()
  await card.click()
  await expect(window.getByTestId("panel-todo").getByTestId("todo-view")).toBeVisible()
  if (mode === "popup") {
    await window.getByTestId("todo-view").getByRole("button", { name: "Open as pop-up" }).click()
    await expect(window.getByTestId("todo-popup").getByTestId("todo-view")).toBeVisible()
  }
}

test("hovering a task title or padding highlights the whole card", async () => {
  const window = await app.firstWindow()
  await openTasks(window)
  const card = window.getByTestId("task-card").filter({ hasText: "Parse human Markdown" })
  const title = card.getByRole("button", { name: "Parse human Markdown" })
  const background = (element: typeof card) =>
    element.evaluate(async (node) => {
      await Promise.all(node.getAnimations().map((animation) => animation.finished))
      return getComputedStyle(node).backgroundImage
    })
  const idle = await background(card)
  const idleTitle = await background(title)
  await title.hover()
  const highlight = await background(card)
  expect(highlight).not.toBe(idle)
  expect(await background(title)).toBe(idleTitle)
  await card.hover({ position: { x: 6, y: 6 } })
  expect(await background(card)).toBe(highlight)
  const frame = window.getByTestId(/^task-card-frame-/).filter({ has: card })
  await frame.getByRole("button", { name: "Assign to agent" }).hover()
  expect(await background(card)).toBe(highlight)
})

test("Tasks starts on Summary and can pin a project file", async () => {
  const window = await app.firstWindow()
  await openTasks(window)
  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("listbox", { name: "Project filter" }).getByRole("option").nth(1).click()

  // The panel starts collapsed, and opens 20% wider than the one in Analysis.
  const sidebar = window.getByTestId("right-sidebar")
  await expect(sidebar).toBeHidden()
  await window.getByTestId("science-sessions-expand").click()
  await expect(window.getByTestId("science-sessions")).toHaveCSS("width", "282px")
  await expect(sidebar.getByRole("tab")).toHaveText(["Summary"])
  await expect(sidebar.getByTestId("panel-tab-summary")).toHaveAttribute("aria-selected", "true")
  await expect(sidebar.getByTestId("project-status-no-summary")).toBeVisible()

  await sidebar.getByTestId("right-sidebar-pin").click()
  await sidebar.getByTestId("pin-menu-search").fill("RESEARCH.md")
  await sidebar.getByTestId("pin-menu-result").filter({ hasText: "RESEARCH.md" }).click()
  const pinnedTab = sidebar.getByRole("tab", { name: "RESEARCH.md" })
  await pinnedTab.click()
  await expect(pinnedTab).toHaveAttribute("aria-selected", "true")
  await expect(sidebar.getByText("Does a longer warmup help small models?")).toBeVisible()
})

test("Tasks creates a pinned project file with +", async () => {
  const window = await app.firstWindow()
  await openTasks(window)
  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("listbox", { name: "Project filter" }).getByRole("option").nth(1).click()

  const sidebar = window.getByTestId("right-sidebar")
  await window.getByTestId("science-sessions-expand").click()
  await sidebar.getByTestId("right-sidebar-add-menu").click()
  await sidebar.getByRole("menuitem", { name: "New file" }).click()
  const name = window.getByLabel("File name")
  await name.fill("Notes.md")
  await name.press("Enter")

  await expect(sidebar.getByRole("tab", { name: "Notes.md" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  expect(await readFile(join(repoDir, "Notes.md"), "utf8")).toBe("")
  await sidebar.getByTestId("right-sidebar-pin").click()
  await expect(sidebar.getByRole("list", { name: "Pinned files" })).toContainText("Notes.md")
  await expect(sidebar.getByTestId("pin-menu-tab-pinned:Notes.md")).toHaveAttribute(
    "aria-checked",
    "true",
  )
})

test("A clicked task opens in the right panel, and its view switches to a pop-up and back", async () => {
  const window = await app.firstWindow()
  await openTasks(window)
  const board = window.getByTestId("tasks-heading-board")
  const panelTodo = window.getByTestId("panel-todo")

  // (a) The task opens in the Tasks right panel (with All projects chosen, in
  // place of the Sessions card); the board stays visible.
  await window.getByTestId("task-card").filter({ hasText: "Run benchmark" }).click()
  await expect(panelTodo.getByLabel("Title")).toHaveValue("Run benchmark")
  await expect(board).toBeVisible()

  // (b) Another task shows in the same tab.
  await window.getByTestId("task-card").filter({ hasText: "Parse human Markdown" }).click()
  await expect(panelTodo.getByLabel("Title")).toHaveValue("Parse human Markdown")
  await expect(window.getByTestId("todo-view")).toHaveCount(1)

  // (c) The view's button opens it as a pop-up over the board.
  await panelTodo.getByRole("button", { name: "Open as pop-up" }).click()
  const popup = window.getByTestId("todo-popup")
  await expect(popup.getByLabel("Title")).toHaveValue("Parse human Markdown")
  await expect(panelTodo).toHaveCount(0)

  // (e) Escape closes the pop-up; the board is where it was.
  await window.keyboard.press("Escape")
  await expect(popup).toHaveCount(0)
  await expect(board).toBeVisible()

  // (c) The choice is kept: the next task opens as a pop-up too, and ✕ closes it.
  await window.getByTestId("task-card").filter({ hasText: "Run benchmark" }).click()
  await expect(popup.getByLabel("Title")).toHaveValue("Run benchmark")
  await popup.getByRole("button", { name: "Close task" }).click()
  await expect(popup).toHaveCount(0)

  // (a, e) In the list, a row opens the pop-up too; a click outside closes it and
  // the list stays as it was.
  await window.getByRole("button", { name: "List view" }).click()
  await window
    .getByTestId("task-row")
    .filter({ hasText: "Parse human Markdown" })
    .getByRole("button", { name: /^Parse human Markdown/ })
    .click()
  await expect(popup.getByLabel("Title")).toHaveValue("Parse human Markdown")
  await window.mouse.click(8, 8)
  await expect(popup).toHaveCount(0)
  await expect(window.getByTestId("task-row")).toHaveCount(2)
  await window.getByRole("button", { name: "Kanban view" }).click()

  // (d) Settings > Tasks shows the same choice, and changing it there is used next.
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-tasks").click()
  const setting = window.getByLabel("Open tasks in")
  await expect(setting).toHaveValue("popup")
  await setting.selectOption("panel")
  await window.getByRole("button", { name: "Back" }).click()
  await expect(board).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("task-card").filter({ hasText: "Run benchmark" }).click()
  await expect(panelTodo.getByLabel("Title")).toHaveValue("Run benchmark")

  // (c) Back to a pop-up from the panel, and back to the panel from the pop-up.
  await panelTodo.getByRole("button", { name: "Open as pop-up" }).click()
  await popup.getByRole("button", { name: "Open in side panel" }).click()
  await expect(popup).toHaveCount(0)
  await expect(panelTodo.getByLabel("Title")).toHaveValue("Run benchmark")

  // ✕ in the panel closes the task.
  await panelTodo.getByRole("button", { name: "Close task" }).click()
  await expect(panelTodo).toHaveCount(0)
  await expect(board).toBeVisible()

  // With a project chosen, the task opens as a tab. Closing it returns to Summary.
  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("listbox", { name: "Project filter" }).getByRole("option").nth(1).click()
  await window.getByTestId("task-card").filter({ hasText: "Run benchmark" }).click()
  const tab = window.getByTestId("panel-tab-todo")
  await expect(tab).toHaveAttribute("data-active", "true")
  await expect(tab).toHaveText("Run benchmark")
  await expect(panelTodo.getByLabel("Title")).toHaveValue("Run benchmark")
  await expect(window.getByTestId("panel-tab-summary")).toBeVisible()
  await tab.hover()
  await window.getByTestId("panel-tab-close-todo").click()
  await expect(tab).toHaveCount(0)
  await expect(window.getByTestId("panel-tab-summary")).toHaveAttribute("data-active", "true")
})

for (const mode of ["panel", "popup"] as const) {
  test(`The TODO view (${mode}) writes edits, attachments and a heading move to the Markdown`, async () => {
    const window = await app.firstWindow()
    await openBenchmarkTodo(window, mode)
    const view = window.getByTestId("todo-view")
    await expect(view.getByLabel("Title")).toHaveValue("Run benchmark")
    await expect(view.getByRole("combobox", { name: "Priority" })).toHaveValue("high")

    // The right panel shows this TODO's branch: RQ1 → RQ1.1 → this TODO.
    const branch = view.getByTestId("todo-research-branch")
    await expect(branch).toContainText("RQ1")
    await expect(branch).toContainText("Does a longer warmup help small models?")
    await expect(branch).toContainText("RQ1.1")
    await expect(branch).toContainText("Does warmup reduce loss spikes?")

    // Viewing never rewrites the file.
    expect(await readFile(join(repoDir, "TODO.md"), "utf8")).toContain(
      "- [~] Run benchmark #priority/high #label/ml #owner/alex #rq/RQ1.1\n",
    )

    // Editing the title writes it to TODO.md.
    await view.getByLabel("Title").fill("Run the benchmark")
    await view.getByLabel("Title").press("Enter")
    await expect
      .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
      .toMatch(
        /- \[~\] Run the benchmark #id\/\w+ #status\/wip #priority\/high #label\/ml #owner\/alex #rq\/RQ1\.1/,
      )

    // Attaching a file copies it into md/attachments and adds it to the task's Resources: list.
    await view.getByRole("button", { name: "Add document or link" }).click()
    await window.getByRole("button", { name: "Choose file…" }).click()
    await expect
      .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
      .toContain("  Resources:\n  - ![figure.png](md/attachments/figure.png)")
    expect((await stat(join(repoDir, "md", "attachments", "figure.png"))).size).toBe(
      Buffer.from(ONE_PIXEL_PNG, "base64").length,
    )
    const artifact = view.getByTestId("todo-resource")
    await expect(artifact).toHaveAttribute("data-kind", "image")
    await expect(artifact.getByRole("img")).toHaveAttribute("src", /^data:image\/png;base64,/)

    // Choosing another heading moves the task block there.
    await view
      .getByRole("combobox", { name: "Heading" })
      .selectOption({ label: "TODO / Implementation" })
    await expect
      .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
      .toMatch(/## Implementation\n[\s\S]*Run the benchmark[\s\S]*## Experiments/)

    // Close returns to the board.
    await view.getByRole("button", { name: "Close task" }).click()
    await expect(view).toHaveCount(0)
    await expect(window.getByTestId("tasks-heading-board")).toBeVisible()
  })
}

for (const mode of ["panel", "popup"] as const) {
  test(`The TODO view (${mode}) adds and opens sub-tasks and shows the task's git activity`, async () => {
    const window = await app.firstWindow()
    await openBenchmarkTodo(window, mode)
    const view = window.getByTestId("todo-view")
    const activity = view.getByTestId("todo-activity")
    // The task has no #id/ yet, so no activity.
    await expect(activity).toContainText("No activity yet")

    // Add sub-task writes an indented checkbox under the task.
    await view.getByLabel("Add sub-task").fill("Plot loss curves")
    await view.getByLabel("Add sub-task").press("Enter")
    await expect
      .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
      .toMatch(
        /- \[~\] Run benchmark #priority\/high #label\/ml #owner\/alex #rq\/RQ1\.1\n {2}- \[ \] Plot loss curves #id\/\w+ #status\/planned\n/,
      )
    const subTasks = view.getByTestId("todo-subtasks")
    await expect(subTasks.getByRole("button", { name: "Plot loss curves" })).toBeVisible()
    await expect(view.getByLabel("Add sub-task")).toHaveValue("")

    // Its status toggles from the list.
    await subTasks.getByRole("button", { name: "Mark done" }).click()
    await expect
      .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
      .toMatch(/ {2}- \[x\] Plot loss curves #id\/\w+ #status\/done\n/)

    // A sub-task opens in the same place and links back to its parent.
    await subTasks.getByRole("button", { name: "Plot loss curves" }).click()
    await expect(view.getByLabel("Title")).toHaveValue("Plot loss curves")
    await expect(view.getByLabel("Add sub-task")).toHaveCount(0)
    await view.getByTestId("todo-parent").getByRole("button", { name: "Run benchmark" }).click()
    await expect(view.getByLabel("Title")).toHaveValue("Run benchmark")

    // A committed change shows in the activity, newest first.
    await view.getByRole("combobox", { name: "Priority" }).selectOption("urgent")
    await expect
      .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
      .toContain("#priority/urgent")
    await execFileAsync("git", ["-C", repoDir, "commit", "-qam", "Urgent benchmark"])
    await view.getByRole("button", { name: "Close task" }).click()
    await window.getByTestId("task-card").filter({ hasText: "Run benchmark" }).click()
    const items = window.getByTestId("todo-activity").getByRole("listitem")
    await expect(items).toHaveCount(2)
    await expect(items.nth(0)).toContainText("PI Lab Test")
    await expect(items.nth(0)).toContainText("Priority: high → urgent")
    await expect(items.nth(1)).toContainText("Created")
  })
}

for (const mode of ["panel", "popup"] as const) {
  test(`Assign to agent (${mode}) starts the chosen agent in a new worktree and marks the task WIP for that agent`, async () => {
    const window = await app.firstWindow()
    await openBenchmarkTodo(window, mode)
    await window.getByTestId("todo-view").getByRole("button", { name: "Assign to agent" }).click()
    // The test-mode stand-in agent, so no real agent CLI starts.
    await window.getByLabel("Agent to start").selectOption({ label: "Test Echo" })
    await window.getByLabel("New git worktree").check()
    await window.getByRole("button", { name: "Start" }).click()
    await expect
      .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
      .toMatch(
        /- \[~\] Run benchmark #id\/\w+ #status\/wip #priority\/high #label\/ml #owner\/alex #rq\/RQ1\.1/,
      )
    // The session opens in the project workspace.
    await expect(window.getByTestId("science-tasks")).toBeHidden({ timeout: 30_000 })
    await expect(
      window.getByTestId("central-tab-select").filter({ hasText: "Run benchmark" }),
    ).toBeVisible({ timeout: 30_000 })

    // A second start opens its session too, now that the project workspace has saved tabs.
    await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
    await window.getByTestId("task-card").filter({ hasText: "Parse human Markdown" }).click()
    await window.getByTestId("todo-view").getByRole("button", { name: "Assign to agent" }).click()
    await window.getByLabel("Agent to start").selectOption({ label: "Test Echo" })
    await window.getByLabel("Main checkout").check()
    await window.getByRole("button", { name: "Start" }).click()
    await expect(window.getByTestId("science-tasks")).toBeHidden({ timeout: 30_000 })
    await expect(
      window.getByTestId("central-tab-select").filter({ hasText: "Parse human Markdown" }),
    ).toBeVisible({ timeout: 30_000 })
  })
}

test("Assign to agent on a task card opens its session in Project view", async () => {
  test.setTimeout(120_000)
  const window = await app.firstWindow()
  await openTasks(window)
  const frame = window
    .locator('[data-testid^="task-card-frame-"]')
    .filter({ hasText: "Parse human Markdown" })
  await frame.hover()
  await frame.getByRole("button", { name: "Assign to agent" }).click()
  await window.getByLabel("Agent to start").selectOption({ label: "Test Activity" })
  await window.getByLabel("Main checkout").check()
  await window.getByRole("button", { name: "Start" }).click()

  await expect(window.getByTestId("science-tasks")).toBeHidden({ timeout: 10_000 })
  await expect(
    window.getByTestId("central-tab-select").filter({ hasText: "Parse human Markdown" }),
  ).toBeVisible()
  const session = window.locator('[data-testid="central-session"]:visible')
  await expect(session.getByTestId("terminal")).toContainText("AGENT-ACTIVE")
  await session.getByRole("button", { name: "Show task in Tasks" }).click()
  await expect(window.getByTestId("todo-view").getByLabel("Title")).toHaveValue(
    "Parse human Markdown",
  )
  await expect(window.getByTestId("tasks-agent-session")).toHaveCount(0)
  await expect(window.getByTestId("panel-tab-sessions")).toHaveCount(0)
  await expect
    .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
    .toMatch(/- \[~\] Parse human Markdown #id\/\w+ #status\/wip\n/)

  await expect(window.getByTestId("tasks-board")).toBeVisible()
  const running = frame.getByTestId("task-agent-running")
  await expect(running).toHaveAttribute("data-state", "working")
  await running.click()
  await expect(window.getByTestId("science-tasks")).toBeHidden()
  await expect(session.getByTestId("terminal")).toContainText("AGENT-ACTIVE")
})

test("A task whose agent works on a branch with a pull request links to it on its card and in its TODO view", async () => {
  test.setTimeout(120_000)
  const window = await app.firstWindow()
  await openBenchmarkTodo(window, "panel")
  await window.getByTestId("todo-view").getByRole("button", { name: "Assign to agent" }).click()
  await window.getByLabel("Agent to start").selectOption({ label: "Test Echo" })
  await window.getByLabel("New git worktree").check()
  await window.getByRole("button", { name: "Start" }).click()
  await expect(window.getByTestId("science-tasks")).toBeHidden({ timeout: 30_000 })

  // Back in Tasks: the card links to the pull request of the worktree's branch.
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  const frame = window
    .locator('[data-testid^="task-card-frame-"]')
    .filter({ hasText: "Run benchmark" })
  const link = frame.getByTestId("task-pull-request")
  await expect(link).toHaveText("#54", { timeout: 30_000 })
  await expect(link).toHaveAttribute("href", "https://github.com/example/repo/pull/54")
  // A task with no agent session has no link.
  await expect(
    window
      .locator('[data-testid^="task-card-frame-"]')
      .filter({ hasText: "Parse human Markdown" })
      .getByTestId("task-pull-request"),
  ).toHaveCount(0)

  // The TODO view shows it too (its title opens it; the pill in the card's middle is the PR link).
  await window
    .getByTestId("task-card")
    .filter({ hasText: "Run benchmark" })
    .getByRole("button", { name: "Run benchmark" })
    .click()
  const viewLink = window.getByTestId("todo-view").getByTestId("todo-pull-request")
  await expect(viewLink).toHaveText("#54")
  await expect(viewLink).toHaveAttribute("href", "https://github.com/example/repo/pull/54")

  // An agent started from a card also links the task to its worktree’s pull request.
  const other = window
    .locator('[data-testid^="task-card-frame-"]')
    .filter({ hasText: "Parse human Markdown" })
  await other.hover()
  await other.getByRole("button", { name: "Assign to agent" }).click()
  await window.getByLabel("Agent to start").selectOption({ label: "Test Activity" })
  await window.getByLabel("New git worktree").check()
  await window.getByRole("button", { name: "Start" }).click()
  await expect(window.getByTestId("science-tasks")).toBeHidden({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(other.getByTestId("task-pull-request")).toHaveText("#54", { timeout: 30_000 })
})

test("Run agent links its session to the task, and Assign to agent clears the task's review mark", async () => {
  test.setTimeout(120_000)
  const window = await app.firstWindow()
  await openTasks(window)
  const todo = join(repoDir, "TODO.md")

  // Run agent from a list row (a task with no id yet): its session is the task's.
  await window.getByRole("button", { name: "List view" }).click()
  await window.getByRole("button", { name: "Run agent for Parse human Markdown" }).click()
  // The test-mode agent that keeps printing, so no real agent CLI starts.
  const agent = window.getByLabel("Agent", { exact: true })
  await expect(agent).toBeFocused()
  await agent.selectOption({ label: "Test Activity" })
  await expect(window.getByRole("button", { name: "Run agent", exact: true })).toBeEnabled()
  await window.keyboard.press("Enter")
  await expect(window.getByTestId("science-tasks")).toBeHidden({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await window.getByRole("button", { name: "Kanban view" }).click()
  await expect(
    window
      .locator('[data-testid^="task-card-frame-"]')
      .filter({ hasText: "Parse human Markdown" })
      .getByTestId("task-agent-running"),
  ).toBeVisible({ timeout: 30_000 })

  // A task sent back after a review: assigning it to an agent again removes its #review/ tag.
  const sentBack = (await readFile(todo, "utf8")).replace(
    "#rq/RQ1.1\n",
    "#rq/RQ1.1 #review/changes\n",
  )
  await writeFile(todo, sentBack)
  const frame = window
    .locator('[data-testid^="task-card-frame-"]')
    .filter({ hasText: "Run benchmark" })
  await expect(frame.getByTestId("task-review-badge")).toHaveText("Sent back", { timeout: 30_000 })
  await frame.hover()
  await frame.getByRole("button", { name: "Assign to agent" }).click()
  await window.getByLabel("Agent to start").selectOption({ label: "Test Activity" })
  await window.getByLabel("Main checkout").check()
  await window.getByRole("button", { name: "Start" }).click()
  await expect
    .poll(async () => readFile(todo, "utf8"), { timeout: 30_000 })
    .toMatch(
      /- \[~\] Run benchmark #id\/\w+ #status\/wip #priority\/high #label\/ml #owner\/alex #rq\/RQ1\.1\n/,
    )
})

test("When the agent fails to start, the task's status is put back and the error shows", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("task-card").filter({ hasText: "Parse human Markdown" }).click()
  const view = window.getByTestId("todo-view")
  await expect(view).toBeVisible()
  await view.getByRole("button", { name: "Assign to agent" }).click()
  await window.getByLabel("Agent to start").selectOption({ label: "Test Echo" })
  await window.getByLabel("New git worktree").check()
  await expect(window.getByTestId("start-branch")).toBeVisible()
  // Without Git the new worktree cannot be made, so the agent does not start.
  await rm(join(repoDir, ".git"), { recursive: true, force: true })
  await window.getByRole("button", { name: "Start" }).click()
  const failure = window.getByRole("alert").filter({ hasText: "Worktree agents require Git" })
  await expect(failure).toBeVisible({ timeout: 10_000 })
  await expect(window.getByText("Worktree agents require Git", { exact: false })).toHaveCount(1)
  await expect(
    window.getByTestId("science-tasks").getByText("Worktree agents require Git", { exact: false }),
  ).toHaveCount(0)
  await expectLowerRight(failure)
  await failure.getByRole("button", { name: "Dismiss" }).click()
  await expect(failure).toBeHidden()
  await expect(view).toBeVisible()
  await expect
    .poll(async () => readFile(join(repoDir, "TODO.md"), "utf8"))
    .toMatch(/- \[ \] Parse human Markdown #id\/\w+ #status\/planned\n/)
  expect(await readFile(join(repoDir, "TODO.md"), "utf8")).not.toContain("#owner/test-echo")
})

test("Dragging tasks nests and un-nests them in the list and Kanban and writes the Markdown", async () => {
  const todo = join(repoDir, "TODO.md")
  await writeFile(
    todo,
    [
      "# TODO",
      "",
      "## Implementation",
      "",
      "- [ ] Parent task #id/parent #status/planned",
      "- [ ] Loose task #id/loose #status/planned",
      "- [ ] Last task #id/last #status/planned",
      "",
    ].join("\n"),
  )
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
  await window.getByRole("button", { name: "List view" }).click()
  const row = (title: string) => window.getByTestId("task-row").filter({ hasText: title })
  await expect(row("Loose task")).toHaveAttribute("data-sub-task", "false")

  // List: dropping a row onto the middle of another nests it as a sub-task.
  const parentBox = await row("Parent task").boundingBox()
  if (!parentBox) throw new Error("Parent row has no box")
  await row("Loose task").dragTo(row("Parent task"), {
    targetPosition: { x: 40, y: parentBox.height / 2 },
  })
  await expect
    .poll(async () => readFile(todo, "utf8"))
    .toContain(
      "- [ ] Parent task #id/parent #status/planned\n  - [ ] Loose task #id/loose #status/planned\n- [ ] Last task",
    )
  await expect(row("Loose task")).toHaveAttribute("data-sub-task", "true")
  await expect(row("Loose task").getByTestId("task-tree-line")).toHaveCount(1)

  // List: dropping the sub-task on the top edge of a top-level row un-nests it there.
  await row("Loose task").dragTo(row("Last task"), { targetPosition: { x: 40, y: 2 } })
  await expect
    .poll(async () => readFile(todo, "utf8"))
    .toContain(
      "- [ ] Parent task #id/parent #status/planned\n- [ ] Loose task #id/loose #status/planned\n- [ ] Last task",
    )
  await expect(row("Loose task")).toHaveAttribute("data-sub-task", "false")

  // Kanban: dropping a card onto a card nests it.
  await window.getByRole("button", { name: "Kanban view" }).click()
  const card = (title: string) => window.getByTestId("task-card").filter({ hasText: title })
  await card("Last task").dragTo(card("Parent task"))
  await expect
    .poll(async () => readFile(todo, "utf8"))
    .toContain(
      "- [ ] Parent task #id/parent #status/planned\n  - [ ] Last task #id/last #status/planned\n- [ ] Loose task",
    )
  await expect(card("Last task")).toHaveAttribute("data-sub-task", "true")

  // A task with sub-tasks can't become a sub-task: the move is refused with a message.
  const before = await readFile(todo, "utf8")
  await card("Parent task").dragTo(card("Loose task"))
  await expect(
    window.getByText("Tasks have two levels (task and sub-task)", { exact: false }),
  ).toBeVisible()
  expect(await readFile(todo, "utf8")).toBe(before)
})

test("Group by headings: dragging a row next to a task under another heading moves it there", async () => {
  const todo = join(repoDir, "TODO.md")
  await writeFile(
    todo,
    [
      "# TODO",
      "",
      "## Implementation",
      "",
      "- [ ] Parent task #id/parent #status/planned",
      "  - [ ] Child task #id/child #status/planned",
      "",
      "## Experiments",
      "",
      "- [ ] Run sweep #id/sweep #status/planned",
      "",
    ].join("\n"),
  )
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
  await window.getByRole("button", { name: "List view" }).click()
  await openDisplay(window)
  await window.getByRole("button", { name: "Group by headings" }).click()
  await window.keyboard.press("Escape")
  const row = (title: string) => window.getByTestId("task-row").filter({ hasText: title })

  // A row under the second heading, dragged with the mouse onto the top edge of a row above.
  await row("Run sweep").dragTo(row("Parent task"), { targetPosition: { x: 40, y: 2 } })
  await expect
    .poll(async () => readFile(todo, "utf8"))
    .toBe(
      [
        "# TODO",
        "",
        "## Implementation",
        "",
        "- [ ] Run sweep #id/sweep #status/planned",
        "- [ ] Parent task #id/parent #status/planned",
        "  - [ ] Child task #id/child #status/planned",
        "",
        "## Experiments",
        "",
        "",
      ].join("\n"),
    )
})

test("Deleting a task with sub-tasks asks first, deletes them too, and can remember the choice", async () => {
  const todo = join(repoDir, "TODO.md")
  const initial = [
    "# TODO",
    "",
    "## Implementation",
    "",
    "- [ ] First parent #id/p1 #status/planned",
    "  - [ ] Sub one #id/s1 #status/planned",
    "  - [ ] Sub two #id/s2 #status/planned",
    "- [ ] Second parent #id/p2 #status/planned",
    "  - [ ] Sub three #id/s3 #status/planned",
    "- [ ] Lone task #id/lone #status/planned",
    "",
  ].join("\n")
  await writeFile(todo, initial)
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
  const card = (title: string) =>
    window.locator(`[data-testid="task-card"][data-feature-label="${title}"]`)
  const view = window.getByTestId("todo-view")
  const dialog = window.getByRole("alertdialog")

  // A task with sub-tasks asks first and says how many go with it; Cancel changes nothing.
  await card("First parent").click()
  await view.getByRole("button", { name: "Delete task" }).click()
  await expect(dialog).toContainText("First parent and its 2 sub-tasks will be deleted.")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toHaveCount(0)
  expect(await readFile(todo, "utf8")).toBe(initial)

  // Confirming deletes the task with its sub-tasks; Remember my choice stops the question.
  await view.getByRole("button", { name: "Delete task" }).click()
  await dialog.getByLabel("Remember my choice").check()
  await dialog.getByRole("button", { name: "Delete" }).click()
  await expect
    .poll(async () => readFile(todo, "utf8"))
    .toBe(
      [
        "# TODO",
        "",
        "## Implementation",
        "",
        "- [ ] Second parent #id/p2 #status/planned",
        "  - [ ] Sub three #id/s3 #status/planned",
        "- [ ] Lone task #id/lone #status/planned",
        "",
      ].join("\n"),
    )

  await card("Second parent").click()
  await view.getByRole("button", { name: "Delete task" }).click()
  await expect
    .poll(async () => readFile(todo, "utf8"))
    .toBe(
      ["# TODO", "", "## Implementation", "", "- [ ] Lone task #id/lone #status/planned", ""].join(
        "\n",
      ),
    )
  await expect(dialog).toHaveCount(0)

  // Settings > Tasks shows the question switched off, and it can be turned back on.
  await window.getByRole("link", { name: "Settings", exact: true }).click()
  await window.getByTestId("settings-nav-tasks").click()
  const toggle = window.getByTestId("settings-task-confirm-subtask-delete")
  await expect(toggle).toHaveAttribute("data-checked", "false")
  await toggle.click()
  await expect(toggle).toHaveAttribute("data-checked", "true")
})

test("right-clicking in Tasks edits a card or row and creates tasks from empty space", async () => {
  const window = await app.firstWindow()
  await openTasks(window)
  const panel = window.getByTestId("panel-todo")
  await window
    .getByTestId("tasks-heading-board")
    .click({ button: "right", position: { x: 4, y: 4 } })
  await expect(panel.getByLabel("Title")).toBeVisible()
  await expect(panel.getByLabel("Stage")).toHaveCount(0)
  await expect(panel.getByLabel("TODO file")).toHaveCount(0)
  await panel.getByLabel("Title").fill("Inspect draft")
  await panel.getByRole("button", { name: "Priority", exact: true }).click()
  await panel.getByRole("button", { name: "High", exact: true }).click()
  await panel.getByRole("button", { name: "Labels", exact: true }).click()
  await panel.getByRole("textbox", { name: "Labels" }).fill("ui, parser")
  await panel.getByRole("button", { name: "Save" }).click()
  const card = window.getByTestId("task-card").filter({ hasText: "Inspect draft" })
  await expect(card).toContainText("parser")
  await card.click({ button: "right" })
  await expect(panel.getByLabel("Title")).toHaveValue("Inspect draft")
  await panel.getByLabel("Status", { exact: true }).selectOption("wip")
  await expect
    .poll(() => readFile(join(repoDir, "TODO.md"), "utf8"))
    .toMatch(/\[~\] Inspect draft.*#priority\/high/)
  await window.getByRole("button", { name: "List view" }).click()
  await window
    .getByTestId("task-row")
    .filter({ hasText: "Run benchmark" })
    .click({ button: "right" })
  await expect(panel.getByLabel("Title")).toHaveValue("Run benchmark")
})

test("Tasks marks a plain dash done without changing nearby Markdown", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const path = join(repoDir, "TODO.md")
  const original = "# Work\r\n-  Prepare draft\r\n\t- supporting note\r\n* [X]   Other"
  await writeFile(path, original)
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await window.getByRole("button", { name: "List view" }).click()
  const row = window.getByTestId("task-row").filter({ hasText: "Prepare draft" })
  await expect(row).toBeVisible()
  await row.getByRole("button", { name: "Mark done" }).click()
  await expect
    .poll(async () => (await readFile(path, "utf8")).replace(/ #id\/[a-f0-9]{12}/, ""))
    .toBe(original.replace("Prepare draft", "Prepare draft #status/done"))
})
