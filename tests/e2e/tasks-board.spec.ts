import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { pinOneShotStandIn } from "./fixtures/oneShotPin"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from "./fixtures/playwright"

/**
 * How the Kanban boards look, in the built app, with two synthetic projects:
 * alpha has a heading with many tasks next to one with a single task, bravo has
 * one task. No agent starts; the spec check of a TODO view would use the
 * one-shot stand-in.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

const TODO: Record<string, string> = {
  alpha: [
    "# TODO",
    "",
    "## Implementation",
    "",
    ...Array.from({ length: 8 }, (_, index) => `- [ ] Alpha step ${index + 1}`),
    "- [~] Tune tokenizer",
    "",
    "## Writing",
    "",
    "- [ ] Draft abstract",
    "",
  ].join("\n"),
  bravo: "# TODO\n\n## Experiments\n\n- [~] Bravo run\n",
}

let app: ElectronApplication
let dataDir: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-board-"))
  for (const [name, todo] of Object.entries(TODO)) {
    await mkdir(join(dataDir, name))
    await writeFile(join(dataDir, name, "TODO.md"), todo)
  }
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: join(dataDir, "alpha"),
    },
  })
  await expect((await app.firstWindow()).getByTestId("app-ready")).toBeVisible({
    timeout: 30_000,
  })
  await pinOneShotStandIn(dataDir)
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

/** Open Tasks on its Kanban board by headings, with alpha and bravo in the app. */
async function openBoard(): Promise<Page> {
  const window = await app.firstWindow()
  await expect(window.getByTestId("project-item")).toHaveCount(1, { timeout: 30_000 })
  // The renderer's `?openProject` test seam adds a project and reloads the window.
  await Promise.all([
    window.waitForEvent("load"),
    window.evaluate(
      (path) => {
        const url = new URL(globalThis.location.href)
        url.searchParams.set("openProject", path)
        globalThis.location.assign(url.toString())
      },
      join(dataDir, "bravo"),
    ),
  ])
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toHaveCount(2)
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
  return window
}

/** Choose a project, or "All projects", in the Tasks toolbar. */
async function chooseProject(window: Page, name: string): Promise<void> {
  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("option", { name, exact: true }).click()
}

test("The board by headings names its projects with All projects, and not with one project", async () => {
  const window = await openBoard()
  const boards = window.getByTestId("tasks-heading-project")

  await chooseProject(window, "All projects")
  await expect(boards).toHaveCount(2)
  await expect(boards.getByRole("heading", { level: 2 })).toHaveText(["alpha", "bravo"])
  await window.screenshot({ path: join(".cache", "screens", "tasks-board-all-projects.png") })

  await chooseProject(window, "alpha")
  await expect(boards).toHaveCount(1)
  await expect(boards.getByRole("heading", { level: 2 })).toHaveCount(0)
  // The column picker stays at the right end of the board.
  const picker = boards.getByRole("button", { name: /^Choose columns for alpha/ })
  await expect(picker).toBeVisible()
  const [board, button] = [await boards.boundingBox(), await picker.boundingBox()]
  if (!board || !button) throw new Error("The board is not shown")
  expect(Math.round(button.x + button.width)).toBe(Math.round(board.x + board.width))
  await window.screenshot({ path: join(".cache", "screens", "tasks-board-one-project.png") })
})

test("A board column's background ends below Add task, and the empty space under it still takes a drop", async () => {
  test.setTimeout(120_000)
  const window = await openBoard()
  await chooseProject(window, "alpha")
  const todo = () => readFile(join(dataDir, "alpha", "TODO.md"), "utf8")
  const card = (title: string) =>
    window.getByTestId("task-card").filter({ has: window.getByText(title, { exact: true }) })

  /** The short column is as tall as the long one next to it, but painted only around its content. */
  const expectShortBackground = async (short: Locator, long: Locator) => {
    const box = async (target: Locator) => {
      const bounds = await target.boundingBox()
      if (!bounds) throw new Error("A column is not shown")
      return { top: bounds.y, bottom: bounds.y + bounds.height }
    }
    const [drop, neighbour, painted, add] = [
      await box(short),
      await box(long),
      await box(short.getByTestId("board-column-background")),
      await box(short.getByTestId("task-add")),
    ]
    expect(Math.round(drop.bottom)).toBe(Math.round(neighbour.bottom))
    expect(painted.bottom - add.bottom).toBeGreaterThan(4)
    expect(painted.bottom - add.bottom).toBeLessThan(16)
    expect(drop.bottom - painted.bottom).toBeGreaterThan(60)
    await expect(short).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  }
  /** Drop a card at the very bottom of a column, far below its background. */
  const dropAtBottom = async (title: string, column: Locator) => {
    const bounds = await column.boundingBox()
    if (!bounds) throw new Error("The column is not shown")
    await card(title).dragTo(column, {
      targetPosition: { x: bounds.width / 2, y: bounds.height - 6 },
    })
  }
  const group = (name: string) => window.getByRole("group", { name, exact: true })

  // The board by headings: the drop moves the task under the heading.
  await expectShortBackground(group("TODO / Writing"), group("TODO / Implementation"))
  await window.screenshot({ path: join(".cache", "screens", "tasks-board-short-column.png") })
  await dropAtBottom("Alpha step 1", group("TODO / Writing"))
  await expect.poll(todo).toMatch(/## Writing[\s\S]*- \[ \] Alpha step 1/)

  // Split by state: the drop sets the state.
  await window.getByRole("button", { name: "Display" }).click()
  const panel = window.getByTestId("tasks-display-panel")
  await panel.getByRole("checkbox", { name: "Split by state" }).click()
  await window.keyboard.press("Escape")
  const implementation = window.getByRole("region", { name: "TODO / Implementation" })
  const part = (name: string) => implementation.getByRole("group", { name, exact: true })
  await expectShortBackground(part("In Progress"), part("Todo"))
  await window.screenshot({ path: join(".cache", "screens", "tasks-split-short-column.png") })
  await dropAtBottom("Alpha step 2", part("In Progress"))
  await expect.poll(todo).toContain("- [~] Alpha step 2")

  // The board by status.
  await window.getByRole("button", { name: "Display" }).click()
  await window.getByRole("button", { name: "Group by Kanban" }).click()
  await window.keyboard.press("Escape")
  await expectShortBackground(group("In Progress"), group("Todo"))
  await window.screenshot({ path: join(".cache", "screens", "tasks-status-short-column.png") })
  await dropAtBottom("Alpha step 3", group("In Progress"))
  await expect.poll(todo).toContain("- [~] Alpha step 3")

  // Swimlanes, with every project.
  await chooseProject(window, "All projects")
  await window.getByRole("button", { name: "Display" }).click()
  await panel.getByRole("checkbox", { name: "Swimlanes by project" }).click()
  await window.keyboard.press("Escape")
  await expectShortBackground(group("alpha In Progress"), group("alpha Todo"))
  await window.screenshot({ path: join(".cache", "screens", "tasks-swimlanes-short-column.png") })
  await dropAtBottom("Alpha step 4", group("alpha In Progress"))
  await expect.poll(todo).toContain("- [~] Alpha step 4")
})
