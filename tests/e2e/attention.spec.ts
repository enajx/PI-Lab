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
  test,
} from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

let app: ElectronApplication
let dataDir: string

/** A git repo with the given TODO.md. */
async function repo(dir: string, todo: string[]): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main", dir])
  const run = (args: string[]) => execFileAsync("git", ["-C", dir, ...args])
  await run(["config", "user.email", "test@pi-lab.local"])
  await run(["config", "user.name", "PI Lab Test"])
  await writeFile(join(dir, "TODO.md"), `${todo.join("\n")}\n`)
  await run(["add", "."])
  await run(["commit", "-m", "initial"])
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-attention-"))
  await repo(join(dataDir, "alpha"), [
    "# TODO",
    "- [ ] Write intro #id/intro #blocked-by/data",
    "- [ ] Collect data #id/data",
    "- [~] Urgent review #status/review #priority/urgent",
    "- [x] Old thing",
  ])
  await repo(join(dataDir, "beta"), ["# TODO", "- [~] Second review #status/review"])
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
  const server = connectServer(dataDir)
  await server.client.projects.open.mutate({ path: join(dataDir, "beta") })
  server.close()
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("Action needed lists every project's items; filter, group, dismiss, snooze and open them", async () => {
  const window = await app.firstWindow()
  const nav = window.locator('[data-testid="science-nav-item"][data-science-tab="attention"]')
  await nav.hover()
  await expect(window.getByTestId("sidebar-feature-help-label")).toHaveText("Action needed")
  await nav.click()
  await expect(window.getByTestId("attention-view")).toBeVisible()

  const items = window.getByTestId("attention-item")
  const item = (title: string) => items.filter({ hasText: title })
  // Grouped by project, most urgent first inside each project.
  await expect(items).toHaveText([/Urgent review/, /Write intro/, /Second review/], {
    timeout: 30_000,
  })
  await expect(window.getByTestId("attention-group").locator("h2")).toHaveText(["alpha2", "beta1"])
  await expect(item("Urgent review")).toHaveAttribute("data-kind", "task-review")
  await expect(item("Write intro")).toContainText("Blocked by data")
  await expect(window.getByTestId("attention-inbox-tab")).toContainText("3")

  // Only some projects.
  await window.getByTestId("attention-project-filter").click()
  await window.getByRole("menu").getByText("beta").click()
  await expect(items).toHaveText([/Second review/])
  await expect(window.getByTestId("attention-project-filter")).toHaveText("1 projects")
  await window.getByText("Show every project").click()
  await window.keyboard.press("Escape")
  await expect(items).toHaveCount(3)

  // Group by kind.
  await window.getByTestId("attention-grouping").selectOption("kind")
  await expect(window.getByTestId("attention-group").locator("h2")).toHaveText([
    "Waiting for your review2",
    "Blocked1",
  ])
  await window.getByTestId("attention-grouping").selectOption("project")

  // Dismiss, then bring it back from Dismissed and snoozed.
  await item("Second review").hover()
  await item("Second review").getByTestId("attention-dismiss").click()
  await expect(item("Second review")).toHaveCount(0)
  await window.getByTestId("attention-triaged-tab").click()
  await expect(items).toHaveText([/Second review/])
  await item("Second review").hover()
  await item("Second review").getByTestId("attention-restore").click()
  await expect(items).toHaveCount(0)
  await window.getByTestId("attention-inbox-tab").click()
  await expect(items).toHaveCount(3)

  // Keyboard: select a row, s snoozes it for a day.
  await item("Write intro").click({ position: { x: 4, y: 4 } })
  await window.keyboard.press("s")
  await expect(item("Write intro")).toHaveCount(0)
  await expect(window.getByTestId("attention-triaged-tab")).toContainText("1")

  // Opening a task item shows its project in Tasks.
  await item("Urgent review").getByTestId("attention-item-open").click()
  await expect(window.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })
  await expect(window).toHaveURL(/projectId=/)
})
