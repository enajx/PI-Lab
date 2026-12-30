import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _electron as electron, expect, test } from "./fixtures/playwright"

const desktop = join(process.cwd(), "apps/desktop")
const executablePath = createRequire(join(desktop, "package.json"))("electron") as string

test("app keeps the compact layout at 100% on launch, reload and Actual Size", async () => {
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
        const win = BrowserWindow.getAllWindows().find(
          (w) => !w.webContents.getURL().includes("tray.html"),
        )
        const action = Menu.getApplicationMenu()
          ?.items.flatMap((item) => item.submenu?.items ?? [])
          .find((item) => item.role?.toLowerCase() === name || item.id === name)
        if (!win || !action) throw new Error("Missing window or zoom menu item")
        const start = win.webContents.getZoomLevel()
        action.click({}, win, win.webContents)
        return {
          start,
          end: win.webContents.getZoomLevel(),
        }
      }, role)
    const checkSize = async () => {
      await expect(bar).toBeVisible()
      const size = await bar.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return {
          scale: window.piLab?.getZoomFactor?.(),
          bottom: bounds.bottom - innerHeight,
          right: bounds.right - innerWidth,
        }
      })
      expect(size.scale).toBeCloseTo(1, 4)
      expect(Math.abs(size.bottom)).toBeLessThan(2)
      expect(Math.abs(size.right)).toBeLessThan(2)
    }
    await checkSize()
    await window.reload()
    await checkSize()
    // Chromium saves zoom per address, and every view has its own. A resize reads it again.
    const visit = async (hash: string, width: number) => {
      await window.evaluate((next) => {
        location.hash = next
      }, hash)
      const before = await window.evaluate(() => innerWidth)
      await application.evaluate(({ BrowserWindow }, next) => {
        BrowserWindow.getAllWindows()
          .find((w) => !w.webContents.getURL().includes("tray.html"))
          ?.setSize(next, 820)
      }, width)
      await expect.poll(() => window.evaluate(() => innerWidth)).not.toBe(before)
    }
    await visit("#/science/tasks", 1330)
    await checkSize()
    await expect(indicator).toHaveCount(0)
    await zoom("zoomin")
    await visit("#/settings", 1360)
    expect(await window.evaluate(() => window.piLab?.getZoomFactor?.())).toBeCloseTo(1.2 ** 0.5, 3)
    await zoom("resetzoom")
    await visit("#/", 1300)
    await checkSize()
    const entry = window.locator('[data-testid="science-nav-item"][data-science-tab="analysis"]')
    await entry.evaluate((el) =>
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 60, clientY: 180 })),
    )
    const menu = window.getByTestId("sidebar-view-menu")
    await expect(menu).toBeVisible()
    const popup = await menu.boundingBox()
    if (!popup) throw new Error("Missing sidebar position")
    expect(Math.abs(popup.y - 180)).toBeLessThan(2)
    await window.keyboard.press("Escape")
    const smaller = await zoom("zoomout")
    expect(smaller.start).toBeCloseTo(-0.5)
    await expect(indicator).toHaveText("91%")
    const started = Date.now()
    const larger = await zoom("resetzoom")
    await checkSize()
    expect(larger.end).toBeCloseTo(smaller.start)
    await expect(indicator).toHaveText("100%")
    await expect(indicator).toHaveCount(0, { timeout: 6500 })
    expect(Date.now() - started).toBeGreaterThanOrEqual(4900)
  } finally {
    await application.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
