import { execFile } from "node:child_process"
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"

const execFileAsync = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
let app: ElectronApplication
let dataDir: string
let repoDir: string
let todo: string

const INITIAL = ["# TODO", "", "## Implementation", "", "- [ ] Parse human Markdown", ""].join("\n")

test.beforeEach(async () => {
  dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-tm-")))
  repoDir = join(dataDir, "repo")
  todo = join(repoDir, "TODO.md")
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  await writeFile(todo, INITIAL)
  app = await electron.launch({
    executablePath: electronPath,
    args: [join(desktop, "out", "main", "index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
    },
  })
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("Tasks edits TODO Markdown in the right panel and protects disk changes", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("tasks-markdown-switch")).toHaveCount(0)
  await window.getByTestId("tasks-project-select").click()
  await window
    .getByRole("listbox", { name: "Project filter" })
    .getByRole("option", { name: "repo" })
    .click()
  await expect(window.getByTestId("task-card")).toHaveCount(1)

  const sidebar = window.getByTestId("right-sidebar")
  await window.getByTestId("science-sessions-expand").click()
  await expect(sidebar.getByRole("tab")).toHaveText(["Summary"])
  await sidebar.getByTestId("right-sidebar-pin").click()
  await sidebar.getByTestId("pin-menu-search").fill("TODO.md")
  await sidebar.getByTestId("pin-menu-result").filter({ hasText: "TODO.md" }).click()
  const pinnedTab = sidebar.getByRole("tab", { name: "TODO.md" })
  await pinnedTab.click()
  await expect(pinnedTab).toHaveAttribute("aria-selected", "true")

  const panel = sidebar.getByTestId("panel-pinned:TODO.md")
  await panel.getByRole("button", { name: "Source Markdown" }).click()
  const editor = panel.locator(".cm-content")
  await expect(editor).toContainText("Parse human Markdown")

  // The pinned Markdown panel saves the real TODO file.
  await editor.fill(`${INITIAL}- [ ] Typed in Markdown\n`)
  await panel.getByRole("button", { name: "Save", exact: true }).click()
  await expect.poll(() => readFile(todo, "utf8")).toBe(`${INITIAL}- [ ] Typed in Markdown\n`)

  // A stale save is refused and leaves the draft available for recovery.
  await editor.fill(`${INITIAL}- [ ] Typed in Markdown\n- [ ] My unsaved edit\n`)
  const changed = `${INITIAL}- [ ] Typed in Markdown\n- [ ] Changed again on disk\n`
  await writeFile(todo, changed)
  await panel.getByRole("button", { name: "Save", exact: true }).click()
  const conflict = window.getByTestId("panel-pinned:TODO.md-save-error")
  await expect(conflict).toContainText("changed on disk")
  await expect(panel).not.toContainText("changed on disk")
  await conflict.getByRole("button", { name: "Dismiss" }).click()
  await expect(conflict).toHaveCount(0)
  await expect(editor).toContainText("My unsaved edit")
  expect(await readFile(todo, "utf8")).toBe(changed)

  // Switching panels keeps the draft; Reload from file discards it.
  await sidebar.getByTestId("panel-tab-summary").click()
  await pinnedTab.click()
  await expect(editor).toContainText("My unsaved edit")
  await expect(conflict).toHaveCount(0)
  await panel.getByRole("button", { name: "Reload from file" }).click()
  await expect(editor).toContainText("Changed again on disk")
  await expect(editor).not.toContainText("My unsaved edit")
  expect(await readFile(todo, "utf8")).toBe(changed)
})
