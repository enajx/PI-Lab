import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { pinOneShotStandIn } from "./fixtures/oneShotPin"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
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
