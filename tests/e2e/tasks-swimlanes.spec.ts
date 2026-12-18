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
  type Page,
  test,
} from "./fixtures/playwright"

/**
 * Swimlanes on the Kanban board, in the built app: with All projects and the
 * board by status, one lane per project. Three synthetic projects: alpha (many
 * tasks, so the board scrolls), bravo (one task) and charlie (no tasks). No
 * agent starts; the spec check of a TODO view would use the one-shot stand-in.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

const ALPHA_TODO = [
  "# TODO",
  "",
  ...Array.from({ length: 14 }, (_, index) => `- [ ] Alpha step ${index + 1}`),
  "",
].join("\n")
const BRAVO_TODO = "# TODO\n\n- [~] Bravo run\n"
const CHARLIE_TODO = "# TODO\n"

let app: ElectronApplication
let dataDir: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-lanes-"))
  for (const [name, todo] of [
    ["alpha", ALPHA_TODO],
    ["bravo", BRAVO_TODO],
    ["charlie", CHARLIE_TODO],
  ] as const) {
    await mkdir(join(dataDir, name))
    await writeFile(join(dataDir, name, "TODO.md"), todo)
  }
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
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

/** Add a project through the renderer's `?openProject` test seam (reloads the window). */
async function addProject(page: Page, name: string, count: number): Promise<void> {
  await Promise.all([
    page.waitForEvent("load"),
    page.evaluate(
      (path) => {
        const url = new URL(window.location.href)
        url.searchParams.set("openProject", path)
        window.location.assign(url.toString())
      },
      join(dataDir, name),
    ),
  ])
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId("project-item")).toHaveCount(count)
}

const todoOf = (name: string) => readFile(join(dataDir, name, "TODO.md"), "utf8")

test("Swimlanes by project: lanes, which projects, drag within a lane, Add task, fold, hide, sticky headers", async () => {
  test.setTimeout(120_000)
  const window = await app.firstWindow()
  await expect(window.getByTestId("project-item")).toHaveCount(1, { timeout: 30_000 })
  await addProject(window, "bravo", 2)
  await addProject(window, "charlie", 3)
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("option", { name: "All projects", exact: true }).click()

  await window.getByRole("button", { name: "Display" }).click()
  await window.getByRole("button", { name: "Group by Kanban" }).click()
  const panel = window.getByTestId("tasks-display-panel")
  const toggle = panel.getByRole("checkbox", { name: "Swimlanes by project" })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()

  const lanes = window.getByTestId("task-swimlane")
  const lane = (name: string) => window.getByRole("region", { name: `${name} lane` })
  // Projects with tasks: alpha and bravo.
  await expect(lanes).toHaveCount(2)
  await expect(lane("alpha").getByTestId("swimlane-open-count")).toHaveText("14 open")
  await expect(lane("bravo").getByRole("group", { name: "bravo In Progress" })).toContainText(
    "Bravo run",
  )
  // All projects: charlie gets an empty lane.
  await panel.getByRole("radio", { name: "All projects" }).click()
  await expect(lanes).toHaveCount(3)
  await expect(lane("charlie")).toContainText("No tasks")
  await window.keyboard.press("Escape")

  // A drop on another project's lane is refused; the file does not change.
  const card = lane("bravo").getByTestId("task-card").filter({ hasText: "Bravo run" })
  const bravoBefore = await todoOf("bravo")
  await card.dragTo(lane("alpha").getByRole("group", { name: "alpha Done" }))
  await expect(lane("bravo").getByTestId("task-card")).toHaveCount(1)
  expect(await todoOf("bravo")).toBe(bravoBefore)
  expect(await todoOf("alpha")).toBe(ALPHA_TODO)
  // Within its own lane the status changes.
  await card.dragTo(lane("bravo").getByRole("group", { name: "bravo Done" }))
  await expect.poll(() => todoOf("bravo")).toContain("- [x] Bravo run")

  // Add task in charlie's Todo writes to charlie's TODO file.
  const charlieTodo = lane("charlie").getByRole("group", { name: "charlie Todo" })
  await charlieTodo.getByTestId("task-add").click()
  await charlieTodo.getByRole("textbox", { name: "New task title" }).fill("Charlie first step")
  await window.keyboard.press("Enter")
  await expect.poll(() => todoOf("charlie")).toContain("- [ ] Charlie first step")
  await expect(lane("charlie").getByTestId("swimlane-open-count")).toHaveText("1 open")

  // The column headers stay at the top while the lanes scroll.
  const headers = window.getByTestId("swimlane-column-headers")
  const top = (await headers.boundingBox())?.y
  await window.getByTestId("tasks-status-board").evaluate((board) => {
    const scroller = board.parentElement
    if (!scroller) throw new Error("The board has no scroll container")
    if (scroller.scrollHeight <= scroller.clientHeight) throw new Error("The board does not scroll")
    scroller.scrollTop = 400
  })
  await expect.poll(async () => (await headers.boundingBox())?.y).toBe(top)
  await expect.poll(async () => (await lane("alpha").boundingBox())?.y ?? 0).toBeLessThan(top ?? 0)
  await window.getByTestId("tasks-status-board").evaluate((board) => {
    if (board.parentElement) board.parentElement.scrollTop = 0
  })
  await window.screenshot({ path: join(".cache", "screens", "tasks-swimlanes.png") })

  // Fold alpha to one line; hide bravo from its header.
  await lane("alpha").getByRole("button", { name: /alpha/, expanded: true }).click()
  await expect(lane("alpha").getByRole("group", { name: "alpha Todo" })).toHaveCount(0)
  await expect(lane("alpha").getByTestId("swimlane-open-count")).toHaveText("14 open")
  await lane("bravo").getByRole("button", { name: "Hide bravo lane" }).click()
  await expect(lane("bravo")).toHaveCount(0)

  // Leaving Tasks and coming back keeps the lanes, the fold and the hidden lane.
  await window.locator('[data-testid="science-nav-item"][data-science-tab="library"]').click()
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await window.getByRole("button", { name: "Display" }).click()
  await window.getByRole("button", { name: "Group by Kanban" }).click()
  await expect(lanes).toHaveCount(2)
  await expect(lane("alpha").getByRole("button", { name: /alpha/, expanded: false })).toBeVisible()
  await expect(lane("bravo")).toHaveCount(0)

  // Display lists the hidden lane, which shows again from there.
  await panel
    .getByRole("group", { name: "Hidden lanes" })
    .getByRole("button", { name: "Show bravo lane" })
    .click()
  await expect(lane("bravo")).toBeVisible()

  // Chosen projects: only the checked ones get a lane.
  await panel.getByRole("radio", { name: "Chosen projects" }).click()
  const chosen = panel.getByRole("group", { name: "Projects in lanes" })
  await chosen.getByRole("checkbox", { name: "charlie" }).click()
  await expect(chosen.getByRole("checkbox", { name: "charlie" })).toBeChecked()
  await expect(lanes).toHaveCount(1)
  await expect(lane("charlie")).toBeVisible()

  // Off: today's mixed board.
  await toggle.click()
  await expect(lanes).toHaveCount(0)
  await expect(window.getByRole("group", { name: "Todo", exact: true })).toBeVisible()
})
