import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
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

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

let app: ElectronApplication
let dataDir: string
let project: string

async function script(name: string, lines: string[]): Promise<void> {
  const path = join(project, name)
  await writeFile(path, `#!/bin/sh\n${lines.join("\n")}\n`)
  await chmod(path, 0o755)
}

test.beforeEach(async () => {
  dataDir = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-e2e-signals-")))
  project = join(dataDir, "alpha")
  await execFileAsync("git", ["init", "-b", "main", project])
  await script("check.sh", [
    `echo '{"id":"loss","title":"Loss diverged in run 7","detail":"from '"$PI_LAB_PROJECT_PATH"'","priority":"urgent"}'`,
    `echo '{"id":"gpu","title":"GPU job waiting","link":"https://example.com/job/1"}'`,
  ])
  await script("bad.sh", ["echo 'this is not JSON'"])
  await script("repo.sh", [
    "touch ran.txt",
    `echo '{"id":"r","title":"Checked by the repo signal"}'`,
  ])
  await mkdir(join(project, ".pi-lab"))
  await writeFile(
    join(project, ".pi-lab", "config.json"),
    JSON.stringify({ signals: [{ name: "Repo check", command: "./repo.sh", intervalMinutes: 5 }] }),
  )
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: project,
      PI_LAB_TEST_SCHEDULER_INTERVAL_MS: "300",
    },
  })
  await expect((await app.firstWindow()).getByTestId("app-ready")).toBeVisible({
    timeout: 30_000,
  })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("custom signals: a script's lines show as items, bad output shows Signal failed, a repo signal runs only once approved", async () => {
  const window = await app.firstWindow()
  await window.locator('[data-testid="science-nav-item"][data-science-tab="attention"]').click()
  await expect(window.getByTestId("attention-view")).toBeVisible()
  const items = window.getByTestId("attention-item")
  const item = (text: string) => items.filter({ hasText: text })

  // The repo signal waits for approval and has not run.
  await expect(item("Repo check")).toContainText("Signal needs approval", { timeout: 30_000 })
  await expect(item("Repo check")).toContainText("./repo.sh")
  await window.waitForTimeout(1_500)
  expect(existsSync(join(project, "ran.txt"))).toBe(false)

  const add = window.getByRole("button", { name: "Add signal", exact: true })
  await add.click({ timeout: 5000 })
  const panel = window.getByRole("dialog", { name: "Add signal" })
  await expect(
    panel.getByText("Signals are routines that can call your attention when something happens."),
  ).toBeVisible()
  await expect(panel.getByLabel("Name")).toBeVisible()
  await panel.locator("summary").filter({ hasText: "Signals" }).click()
  await expect(panel.getByTestId("signal-repo-row")).toBeVisible()
  await expect(panel.getByTestId("signal-repo-row")).toContainText("Repo check")
  await window.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await add.click()
  await panel.getByLabel("Name").fill("Training")
  await panel.getByLabel("Command").fill("./check.sh")
  await panel.getByLabel("Every (minutes)").fill("5")
  await panel.getByTestId("signal-save").click()
  await expect(panel).toHaveCount(0)

  await expect(item("Loss diverged in run 7")).toHaveAttribute("data-kind", "signal", {
    timeout: 30_000,
  })
  await expect(item("Loss diverged in run 7")).toContainText(`Training: from ${project}`)
  await expect(item("GPU job waiting")).toBeVisible()

  // A signal with bad output shows one Signal failed item.
  await add.click()
  await panel.locator("summary").filter({ hasText: "Signals" }).click()
  await expect(panel.getByTestId("signal-global-row")).toBeVisible()
  await expect(panel.getByTestId("signal-global-row")).toContainText("Training")
  await panel.getByLabel("Name").fill("Broken")
  await panel.getByLabel("Command").fill("./bad.sh")
  await panel.getByLabel("Every (minutes)").fill("5")
  await panel.getByTestId("signal-save").click()
  await expect(item("Signal failed")).toHaveCount(1, { timeout: 30_000 })
  await expect(item("Signal failed")).toContainText("Broken")
  await expect(item("Signal failed")).toContainText("line 1")

  // Approving the repo signal from its item runs it.
  await item("Repo check").hover()
  await item("Repo check").getByTestId("attention-approve").click()
  await expect(item("Checked by the repo signal")).toBeVisible({ timeout: 30_000 })
  expect(existsSync(join(project, "ran.txt"))).toBe(true)
  await expect(item("Signal needs approval")).toHaveCount(0)
  await add.click()
  await panel.locator("summary").filter({ hasText: "Signals" }).click()
  await expect(panel.getByTestId("signal-repo-row")).toBeVisible()
  await expect(panel.getByTestId("signal-repo-row")).toContainText("Approved")
})
