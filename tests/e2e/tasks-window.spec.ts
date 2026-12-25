import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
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

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

let app: ElectronApplication
let dataDir: string
let repoDir: string

async function initRepo(dir: string): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main", dir])
  const run = (args: string[]) => execFileAsync("git", ["-C", dir, ...args])
  await run(["config", "user.email", "test@pi-lab.local"])
  await run(["config", "user.name", "PI Lab Test"])
  await writeFile(join(dir, "TODO.md"), "# TODO\n\n- [ ] Draw the Kanban board\n")
  await run(["add", "."])
  await run(["commit", "-m", "initial"])
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-tasks-window-"))
  repoDir = join(dataDir, "repo")
  await initRepo(repoDir)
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
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

/** Bounds of the Tasks window (the one loaded with `window=tasks`), or null when none is open. */
async function tasksWindowBounds(): Promise<Bounds | null> {
  return app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(
      (entry) => !entry.isDestroyed() && entry.webContents.getURL().includes("window=tasks"),
    )
    return win ? win.getBounds() : null
  })
}

/** Click "Open in new window" in the main window's Tasks tab and return the Tasks window page. */
async function openTasksWindow(main: Page): Promise<Page> {
  if ((await main.getByTestId("tasks-open-window").count()) === 0) {
    await main.getByTestId("nav-settings").click()
    await main.getByTestId("settings-nav-tasks").click()
    const toggle = main.getByTestId("settings-task-open-window-button")
    if ((await toggle.getAttribute("aria-checked")) !== "true") await toggle.click()
    await main.getByRole("button", { name: "Back" }).click()
    await expect(main.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })
  }
  const opened = app.waitForEvent("window")
  await main.getByTestId("tasks-open-window").click()
  const page = await opened
  await expect(page.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("Draw the Kanban board").first()).toBeVisible({ timeout: 30_000 })
  return page
}

test("the Tasks window button is hidden by default and can be enabled in Settings", async () => {
  const main = await app.firstWindow()
  await expect(main.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await main.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(main.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })
  await expect(main.getByTestId("tasks-markdown-switch")).toHaveCount(0)
  await expect(main.getByTestId("tasks-open-window")).toHaveCount(0)

  await main.getByTestId("nav-settings").click()
  await main.getByTestId("settings-nav-tasks").click()
  const toggle = main.getByTestId("settings-task-open-window-button")
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await main.getByRole("button", { name: "Back" }).click()
  await expect(main.getByTestId("tasks-open-window")).toBeVisible({ timeout: 30_000 })
})

async function closeTasksWindow(page: Page): Promise<void> {
  const closed = page.waitForEvent("close")
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.webContents.getURL().includes("window=tasks")) win.close()
    }
  })
  await closed
  expect(await tasksWindowBounds()).toBeNull()
}

test("the Tasks window reopens where it was moved, and on a visible screen when that place is gone", async () => {
  const main = await app.firstWindow()
  await expect(main.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(main.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await main.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(main.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })

  const first = await openTasksWindow(main)
  // The Tasks window has no button to open itself again.
  await expect(first.getByTestId("tasks-open-window")).toHaveCount(0)

  // Move and resize it to a place inside the main screen's work area.
  const moved = await app.evaluate(({ BrowserWindow, screen }) => {
    const area = screen.getPrimaryDisplay().workArea
    const bounds = {
      x: area.x + 40,
      y: area.y + 30,
      width: Math.min(1000, area.width - 80),
      height: Math.min(700, area.height - 60),
    }
    const win = BrowserWindow.getAllWindows().find((entry) =>
      entry.webContents.getURL().includes("window=tasks"),
    )
    if (!win) throw new Error("No Tasks window")
    win.setBounds(bounds)
    return win.getBounds()
  })
  await closeTasksWindow(first)

  const second = await openTasksWindow(main)
  expect(await tasksWindowBounds()).toEqual(moved)
  await closeTasksWindow(second)

  // A saved place on a screen that is no longer connected (an iPad, say).
  const offScreen = { x: -100_000, y: -100_000, width: 1000, height: 700 }
  await writeFile(join(dataDir, "tasks-window.json"), JSON.stringify(offScreen))
  const third = await openTasksWindow(main)
  // A second click shows the open Tasks window; no new window. The main window keeps its Tasks tab.
  await main.getByTestId("tasks-open-window").click()
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(2)
  await expect(main.getByTestId("science-tasks")).toBeVisible()
  const reopened = await tasksWindowBounds()
  if (!reopened) throw new Error("No Tasks window")
  const onScreen = await app.evaluate(({ screen }, bounds) => {
    return screen.getAllDisplays().some(({ workArea: area }) => {
      const width =
        Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x)
      const height =
        Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y)
      return width >= 200 && height >= 100
    })
  }, reopened)
  expect(onScreen).toBe(true)
  // The saved place was dropped (default size), not only pulled back on screen by macOS.
  expect({ width: reopened.width, height: reopened.height }).not.toEqual({
    width: offScreen.width,
    height: offScreen.height,
  })
  await closeTasksWindow(third)
})

test("a file opened from Finder before does not take over a new Tasks window", async () => {
  const main = await app.firstWindow()
  await expect(main.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(main.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await app.evaluate(
    ({ app }, path) => app.emit("open-file", { preventDefault() {} }, path),
    join(repoDir, "TODO.md"),
  )
  await expect(main).toHaveURL(/#\/projects\//, { timeout: 30_000 })
  await main.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(main.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })

  const tasks = await openTasksWindow(main)
  // The open file's route would arrive after the first render; give it time.
  await tasks.waitForTimeout(2_000)
  await expect(tasks).toHaveURL(/#\/science\/tasks/)
  await expect(tasks.getByTestId("science-tasks")).toBeVisible()
})
