import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _electron as electron, expect, test } from "./fixtures/playwright"

const desktop = join(process.cwd(), "apps/desktop")
const executablePath = createRequire(join(desktop, "package.json"))("electron") as string

test("app starts one zoom step smaller and shows the new zoom in the footer for five seconds", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "app-zoom-"))
  const application = await electron.launch({
    executablePath,
    args: [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_NATIVE_ZOOM: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
    },
  })
  try {
    const window = await application.firstWindow()
    const bar = window.getByTestId("window-status-bar")
    await expect(bar).toBeVisible()
    const indicator = bar.getByTestId("app-zoom")
    await expect(indicator).toHaveCount(0)
    const zoom = (role: string) =>
      application.evaluate(({ Menu, BrowserWindow }, name) => {
        const win = BrowserWindow.getAllWindows()[0]
        const action = Menu.getApplicationMenu()
          ?.items.flatMap((item) => item.submenu?.items ?? [])
          .find((item) => item.role?.toLowerCase() === name)
        if (!win || !action) throw new Error("Missing window or zoom menu item")
        const start = win.webContents.getZoomLevel()
        action.click({}, win, win.webContents)
        return {
          start,
          end: win.webContents.getZoomLevel(),
          percent: Math.round(win.webContents.getZoomFactor() * 100),
        }
      }, role)
    const smaller = await zoom("zoomout")
    expect(smaller.start).toBeCloseTo(smaller.end - smaller.start)
    await expect(indicator).toHaveText(`${smaller.percent}%`)
    const started = Date.now()
    const larger = await zoom("zoomin")
    expect(larger.end).toBeCloseTo(smaller.start)
    await expect(indicator).toHaveText(`${larger.percent}%`)
    await expect(indicator).toHaveCount(0, { timeout: 6500 })
    expect(Date.now() - started).toBeGreaterThanOrEqual(4900)
  } finally {
    await application.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
