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
  test,
} from "./fixtures/playwright"

/**
 * Split by state on the Kanban board by headings, in the built app: each
 * heading column of a synthetic project's TODO file shows To do, In progress
 * and Done parts. No agent starts; the spec check of a TODO view would use the
 * one-shot stand-in.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

const TODO = [
  "# TODO",
  "",
  "## Development",
  "",
  "- [ ] Write parser",
  "- [~] Tune tokenizer",
  "- [x] Set up repo",
  "",
  "## Code Review",
  "",
  "- [~] Check grammar #status/review",
  "",
].join("\n")

let app: ElectronApplication
let dataDir: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-split-"))
  await mkdir(join(dataDir, "alpha"))
  await writeFile(join(dataDir, "alpha", "TODO.md"), TODO)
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

const todo = () => readFile(join(dataDir, "alpha", "TODO.md"), "utf8")
/** The part of the file under a heading, up to the next heading. */
const under = async (heading: string) => {
  const text = await todo()
  const start = text.indexOf(`## ${heading}`)
  const next = text.indexOf("\n## ", start + 1)
  return text.slice(start, next === -1 ? undefined : next)
}

test("Split by state: parts per heading column, drag sets the state and the heading, Add task, saved", async () => {
  test.setTimeout(120_000)
  const window = await app.firstWindow()
  await expect(window.getByTestId("project-item")).toHaveCount(1, { timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await window.getByRole("button", { name: "Show done" }).click()

  await window.getByRole("button", { name: "Display" }).click()
  const panel = window.getByTestId("tasks-display-panel")
  const toggle = panel.getByRole("checkbox", { name: "Split by state" })
  await expect(toggle).not.toBeChecked()
  // Off: today's board, one column per heading.
  await expect(window.getByRole("group", { name: "TODO / Development" })).toBeVisible()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await window.keyboard.press("Escape")

  const column = (title: string) => window.getByRole("region", { name: `TODO / ${title}` })
  const part = (title: string, name: string) =>
    column(title).getByRole("group", { name, exact: true })
  await expect(column("Development")).toContainText("TODO / Development (3)")
  await expect(column("Code Review")).toContainText("TODO / Code Review (1)")
  await expect(part("Development", "Todo")).toContainText("Write parser")
  await expect(part("Development", "In Progress")).toContainText("Tune tokenizer")
  await expect(part("Development", "Done")).toContainText("Set up repo")
  // Waiting for review is in progress.
  await expect(part("Code Review", "In Progress")).toContainText("Check grammar")
  await window.screenshot({ path: join(".cache", "screens", "tasks-split-columns.png") })

  const card = (title: string) => window.getByTestId("task-card").filter({ hasText: title })
  /** Drop a card on a part's empty bottom, not on a card (that makes a sub-task). */
  const dropOn = async (title: string, target: Locator) => {
    const box = await target.boundingBox()
    if (!box) throw new Error("The part is not shown")
    await card(title).dragTo(target, { targetPosition: { x: box.width / 2, y: box.height - 6 } })
  }
  // Same heading, another part: the state changes.
  await dropOn("Write parser", part("Development", "Done"))
  await expect.poll(() => under("Development")).toContain("- [x] Write parser")
  await expect(part("Development", "Done")).toContainText("Write parser")
  // Another heading's part: the task moves under that heading with that part's state.
  await dropOn("Tune tokenizer", part("Code Review", "Todo"))
  await expect.poll(() => under("Code Review")).toContain("- [ ] Tune tokenizer")
  expect(await under("Development")).not.toContain("Tune tokenizer")
  await expect(part("Code Review", "Todo")).toContainText("Tune tokenizer")

  // Add task in In progress writes a [~] task under the heading.
  const progress = part("Code Review", "In Progress")
  await progress.getByTestId("task-add").click()
  await progress.getByRole("textbox", { name: "New task title" }).fill("Read the diff")
  await window.keyboard.press("Enter")
  await expect.poll(() => under("Code Review")).toContain("- [~] Read the diff")
  await expect(part("Development", "Done").getByTestId("task-add")).toHaveCount(0)

  // Leaving Tasks and coming back keeps the switch.
  await window.locator('[data-testid="science-nav-item"][data-science-tab="library"]').click()
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(column("Development")).toBeVisible()

  // Off: today's board.
  await window.getByRole("button", { name: "Display" }).click()
  await panel.getByRole("checkbox", { name: "Split by state" }).click()
  await expect(column("Development")).toHaveCount(0)
  await expect(window.getByRole("group", { name: "TODO / Development" })).toBeVisible()
})
