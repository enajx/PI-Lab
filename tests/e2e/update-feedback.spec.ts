import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expectLowerRight } from "./fixtures/notices"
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
  test.setTimeout(45_000)
  dataDir = await mkdtemp(join(tmpdir(), "pi-update-feedback-"))
  app = await electron.launch({
    executablePath,
    args: [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
    },
  })
})
test.afterEach(async () => {
  await app?.close()
  await rm(dataDir, { recursive: true, force: true })
})

test("Settings and command palette check updates through the real IPC bridge", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press("ControlOrMeta+,")
  await page.getByTestId("settings-check-for-updates").click({ timeout: 5000 })
  await expect(page.getByTestId("update-notice")).toContainText("This build does not auto-update")
  const countdown = page.getByTestId("update-notice").getByTestId("notice-countdown")
  await expect(countdown).toHaveCSS("animation-duration", "4s")
  await page.evaluate(() => document.documentElement.style.setProperty("--panel-border", "#1680ff"))
  await expect(countdown).toHaveCSS("background-color", "rgb(22, 128, 255)")
  const width = () => countdown.evaluate((line) => line.getBoundingClientRect().width)
  const initialWidth = await width()
  await expect.poll(width).toBeLessThan(initialWidth * 0.9)
  await expect(page.getByTestId("update-notice")).toBeHidden({ timeout: 20_000 })
  await page.keyboard.press("ControlOrMeta+p")
  await page.getByTestId("command-palette-input").fill("Check for updates")
  await page.keyboard.press("Enter")
  await expect(page.getByTestId("update-notice")).toContainText("This build does not auto-update")
})

test("injected update events render ready and installed notices through Electron IPC", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  for (const [index, message] of [
    "PI Lab 1.2 is ready to install on restart.",
    "Updated to PI Lab 1.2",
  ].entries()) {
    await app.evaluate(
      ({ BrowserWindow }, payload) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send("updates:changed", {
          available: true,
          checking: false,
          message: payload.message,
          revision: payload.revision,
        })
      },
      { message, revision: index + 10 },
    )
    const notice = page.getByTestId("update-notice")
    await expect(notice).toHaveText(message)
    await notice.getByRole("button", { name: "Dismiss update notification" }).click()
    await expect(notice).toBeHidden()
  }
})

/** A modal makes all other DOM nodes inert. A user must still be able to dismiss errors. */
test("an update error is actionable above a native modal and after it closes", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await page.evaluate(() => {
    const dialog = document.createElement("dialog")
    document.body.append(dialog)
    dialog.showModal()
  })
  for (const revision of [10, 11]) {
    await app.evaluate(({ BrowserWindow }, revision) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send("updates:changed", {
        available: true,
        checking: false,
        message: "Could not check for updates: offline",
        isError: true,
        revision,
      })
    }, revision)
    const notice = page.getByTestId("update-notice")
    await expect(notice).toHaveAttribute("role", "alert")
    await expectLowerRight(notice)
    await expect(notice.getByTestId("notice-countdown")).toHaveCSS("animation-duration", "4s")
    await notice.getByRole("button", { name: "Dismiss update notification" }).click()
    await expect(notice).toBeHidden()
    if (revision === 10) {
      await page.evaluate(() => {
        const dialog = document.querySelector("dialog")
        dialog?.close()
        dialog?.remove()
      })
    }
  }
})
