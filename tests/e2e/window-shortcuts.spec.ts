import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"

const desktop = join(process.cwd(), "apps/desktop")
const executablePath = createRequire(join(desktop, "package.json"))("electron") as string
let app: ElectronApplication
let dataDir: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-window-shortcuts-"))
  app = await electron.launch({
    executablePath,
    args: [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
    },
  })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("Escape returns from Settings to the main view", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await window.keyboard.press("ControlOrMeta+,")
  await expect(window.getByTestId("settings-view")).toBeVisible()
  await window.keyboard.press("ControlOrMeta+p")
  await expect(window.getByTestId("command-palette")).toBeVisible()
  await window.keyboard.press("Escape")
  await expect(window.getByTestId("command-palette")).toHaveCount(0)
  await expect(window.getByTestId("settings-view")).toBeVisible()
  await window.getByTestId("settings-nav-shortcuts").click()
  await window.getByTestId("shortcut-command-palette-rebind").click()
  await window.keyboard.press("Shift+ControlOrMeta+p")
  await expect(window.getByTestId("command-palette")).toHaveCount(0)
  await expect(window.getByTestId("shortcut-command-palette-rebind")).toHaveText("Rebind")
  await window.keyboard.press("Escape")
  await expect(window.getByTestId("dashboard")).toBeVisible()
})

test("Cmd+W menu action on the Dashboard keeps the app and its window visible", async () => {
  test.skip(process.platform !== "darwin", "macOS app shortcut")
  const window = await app.firstWindow()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  const shortcut = await app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu()?.items.flatMap((item) => item.submenu?.items ?? [])
    const item = items?.find((entry) => entry.accelerator === "Command+W")
    if (!item) return false
    item.click()
    return true
  })
  expect(shortcut).toBe(true)
  // Longer than main's wait for the renderer's answer (1.5 s).
  await window.waitForTimeout(2_500)
  expect(await app.evaluate(({ app }) => app.isHidden())).toBe(false)
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((win) => !win.isDestroyed() && win.isVisible()),
    ),
  ).toBe(true)
  await expect(window.getByTestId("dashboard")).toBeVisible()
})

// Verify Chromium drag-region styles and control interaction.
// Actual OS window movement still needs a native pointer drag.
test("central headers drag the window while their controls stay clickable", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  for (const collapsed of [false, true]) {
    if (collapsed) await window.getByTestId("sidebar-collapse-toggle").click()
    const header = window.getByTestId("dashboard").locator("header")
    expect(
      await header.evaluate((element) =>
        getComputedStyle(element).getPropertyValue("-webkit-app-region"),
      ),
    ).toBe("drag")
    const caffeine = header.getByTestId("caffeine-control")
    expect(
      await caffeine.evaluate((element) =>
        getComputedStyle(element).getPropertyValue("-webkit-app-region"),
      ),
    ).toBe("no-drag")
    const previous = await caffeine.getAttribute("data-mode")
    await caffeine.click()
    await expect(caffeine).not.toHaveAttribute("data-mode", previous ?? "off")
  }
})

test("Settings groups sections and searches across groups without the help box", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await window.keyboard.press("ControlOrMeta+,")

  const nav = window.getByRole("navigation", { name: "Settings sections" })
  const search = nav.getByRole("searchbox", { name: "Search settings" })
  await expect(search).toBeVisible()
  await expect(nav.getByRole("group", { name: "App" }).getByRole("button").first()).toHaveText(
    "General",
  )
  await expect(nav.getByRole("group", { name: "Writing & papers" })).toBeVisible()
  await expect(nav.getByRole("region", { name: "Feature help" })).toHaveCount(0)

  await search.fill("  PDF  ")
  await expect(nav.getByRole("button", { name: "Library", exact: true })).toBeVisible()
  await expect(nav.getByRole("button", { name: "LaTeX", exact: true })).toBeVisible()
  await expect(nav.getByRole("group", { name: "App" })).toHaveCount(0)
  await nav.getByRole("button", { name: "Library", exact: true }).click()
  await expect(window.getByRole("heading", { name: "Library", exact: true })).toBeVisible()

  await search.fill("no matching section")
  await expect(nav.getByRole("status")).toHaveText("No matching settings")
  await search.fill("")
  await expect(nav.getByRole("button", { name: "General", exact: true })).toBeVisible()
})
