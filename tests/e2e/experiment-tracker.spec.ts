import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import type { AddressInfo } from "node:net"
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

/** Real Electron, synthetic tracker with the exp-tracking settings API. */
test("Experimental experiment tracker opens the matching local dashboard only on request", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-tracker-"))
  const repo = join(dir, "repo")
  await mkdir(repo)
  await promisify(execFile)("git", ["init", "-b", "main", repo])
  const requests: string[] = []
  const server = createServer((req, res) => {
    requests.push(req.url ?? "")
    if (req.url === "/api/settings") {
      res.end(JSON.stringify({ projects: [{ name: "Test & run", root: repo }] }))
      return
    }
    res.setHeader("Content-Type", "text/html")
    res.end("<h1>Live experiments</h1>")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const config = join(dir, "config.yaml")
  const settings = `port: ${(server.address() as AddressInfo).port}\n`
  await writeFile(config, settings)
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      executablePath: ELECTRON_PATH,
      args: [MAIN_ENTRY],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dir,
        PI_LAB_SOCKET_PATH: join(dir, "daemon.sock"),
        PI_LAB_TEST_OPEN_PROJECT: repo,
        EXPTRACK_CONFIG: config,
      },
    })
    const page = await app.firstWindow()
    await expect(page.getByTestId("project-item")).toBeVisible({ timeout: 30000 })
    const analysis = page.locator('[data-testid="science-nav-item"][data-science-tab="analysis"]')
    await analysis.click()
    await expect(page.getByTestId("science-analysis")).toBeVisible()
    const tracker = page.getByRole("button", { name: "Experiment tracker", exact: true })
    await expect(tracker).toHaveCount(0)
    await page.getByTestId("nav-settings").click()
    await page.getByTestId("settings-nav-experimental").click()
    const toggle = page.getByTestId("settings-experiment-tracker")
    await expect(toggle).toHaveAttribute("aria-checked", "false")
    await toggle.click()
    await page.getByTestId("settings-back").click()
    await analysis.click()
    await expect(tracker).toBeVisible()
    expect(requests).toEqual([])
    await tracker.click()
    const dashboard = page
      .frameLocator('iframe[title="Experiment tracker"]')
      .getByText("Live experiments")
    const dialog = page.getByRole("dialog", { name: "Experiment tracker" })
    const close = dialog.getByRole("button", { name: "Close experiment tracker" })
    await expect(dashboard).toBeVisible()
    expect(requests).toContain("/?project=Test%20%26%20run")
    await close.click()
    await expect(page.locator('iframe[title="Experiment tracker"]')).toHaveCount(0)
    await rm(config)
    await tracker.click()
    const error = dialog.getByRole("alert").filter({ hasText: "exptrack serve" })
    await expect(error).toBeVisible()
    await expect(error).toContainText("config.yaml")
    await expect(dialog.getByText(/exptrack serve/)).toHaveCount(1)
    const closeBottom = await close.evaluate((element) => element.getBoundingClientRect().bottom)
    const upperRight = await error.evaluate((element, bottom) => {
      const box = element.getBoundingClientRect()
      return box.top >= bottom && box.top <= bottom + 32 && Math.abs(innerWidth - box.right) <= 32
    }, closeBottom)
    expect(upperRight).toBe(true)
    await close.click()
    await tracker.click()
    await expect(error).toBeVisible()
    await writeFile(config, settings)
    await error.getByRole("button", { name: "Retry" }).click()
    await expect(dashboard).toBeVisible()
    await expect(error).toHaveCount(0)
    await close.click()
    await page.getByTestId("nav-settings").click()
    await page.getByTestId("settings-nav-experimental").click()
    await toggle.click()
    await page.getByTestId("settings-back").click()
    await analysis.click()
    await expect(page.getByTestId("science-analysis")).toBeVisible()
    await expect(tracker).toHaveCount(0)
  } finally {
    await app?.close()
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})
