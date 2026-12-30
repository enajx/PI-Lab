import { createHash } from "node:crypto"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { createServer, type ServerResponse } from "node:http"
import { createRequire } from "node:module"
import type { AddressInfo } from "node:net"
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

/**
 * The real electron-updater downloads from a feed on this computer that sends the file in
 * parts. Only the server's channel answer, the quit guard and Squirrel's setFeedURL (it needs
 * a signed app) are stand-ins.
 */
async function startDownload(sendsSize: boolean) {
  const file = Buffer.alloc(400_000, "x")
  const feed = [
    "version: 99.0.0",
    "files:",
    "  - url: update.zip",
    `    sha512: ${createHash("sha512").update(file).digest("base64")}`,
    `    size: ${file.length}`,
    "piLabCompatibility:",
    "  formatVersion: 1",
    "  migrations: []",
  ].join("\n")
  let response: ServerResponse | undefined
  const server = createServer((request, reply) => {
    if (!request.url?.startsWith("/update.zip")) {
      reply.end(feed)
      return
    }
    if (sendsSize) reply.setHeader("Content-Length", file.length)
    reply.flushHeaders()
    response = reply
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  const config = join(dataDir, "dev-app-update.yml")
  await writeFile(config, `provider: generic\nurl: ${url}\nupdaterCacheDirName: pi-update-test\n`)
  const main = join(desktop, "out/main")
  const chunk = (await readdir(main)).find((name) => /^start-.*\.js$/.test(name))
  if (!chunk) throw new Error("The built app has no updater chunk")
  await app.evaluate(
    async ({ autoUpdater }, input) => {
      const require = process.getBuiltinModule("node:module").createRequire(input.chunk)
      const updater = require("electron-updater").autoUpdater
      updater.forceDevUpdateConfig = true
      updater.updateConfigPath = input.config
      Object.defineProperty(updater.app, "baseCachePath", { value: input.cache })
      autoUpdater.setFeedURL = () => undefined
      await require(input.chunk).startPublicUpdates(
        {
          server: {
            updateCompatibility: { query: async () => ({ formatVersion: 1, migrations: [] }) },
            onPublicUpdateChannel: {
              subscribe: (_input: undefined, on: { onData: (channel: string) => void }) => {
                on.onData("stable")
                return { unsubscribe: () => undefined }
              },
            },
          },
        },
        {
          cancelUpdateInstall: () => undefined,
          requestUpdateInstall: () => undefined,
          setInstallOnApprovedQuit: () => undefined,
        },
        () => undefined,
      )
    },
    { chunk: join(main, chunk), config, cache: join(dataDir, "update-cache") },
  )
  await expect.poll(() => response !== undefined).toBe(true)
  const send = (from: number, to: number) =>
    response?.write(file.subarray((file.length * from) / 100, (file.length * to) / 100))
  return {
    /** Send the bytes between two shares (0 to 100) of the file. */
    send,
    /** Send up to `to`, then its last part after a second: electron-updater reports once a second. */
    sendAndReport: async (from: number, to: number) => {
      send(from, to - 1)
      await new Promise((resolve) => setTimeout(resolve, 1_200))
      send(to - 1, to)
    },
    finish: () => response?.end(),
    fail: () => response?.destroy(),
    close: () => server.close(),
  }
}

test("the notice's line follows the real download, then the notice says the update is ready", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const download = await startDownload(true)
  const notice = page.getByTestId("update-notice")
  const bar = notice.getByRole("progressbar", { name: "Download progress" })
  await expect(notice).toContainText("Downloading PI Lab 99.0.0")
  await expect(notice.getByTestId("notice-countdown")).toHaveCount(0)
  await download.sendAndReport(0, 25)
  await expect(bar).toHaveAttribute("aria-valuenow", "25")
  await page.waitForTimeout(4_500)
  await expect(notice).toBeVisible()
  await download.sendAndReport(25, 70)
  await expect(bar).toHaveAttribute("aria-valuenow", "70")
  const share = () =>
    bar.evaluate((track) => {
      const fill = track.firstElementChild as HTMLElement
      return Math.round((100 * fill.offsetWidth) / (track as HTMLElement).offsetWidth)
    })
  await expect.poll(share).toBeGreaterThanOrEqual(69)
  expect(await share()).toBeLessThanOrEqual(71)
  // Closing the notice does not stop the download, and its next steps do not reopen it.
  await notice.getByRole("button", { name: "Dismiss update notification" }).click()
  await download.sendAndReport(70, 90)
  await page.waitForTimeout(500)
  await expect(notice).toBeHidden()
  download.send(90, 100)
  download.finish()
  await expect(notice).toContainText("PI Lab 99.0.0 is ready to install on restart.")
  await expect(notice.getByTestId("notice-countdown")).toHaveCSS("animation-duration", "4s")
  await expect(bar).toHaveCount(0)
  download.close()
})

test("a download without a known size shows a moving line, and a failure replaces the notice", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const download = await startDownload(false)
  const notice = page.getByTestId("update-notice")
  const bar = notice.getByRole("progressbar", { name: "Download progress" })
  await download.sendAndReport(0, 50)
  await page.waitForTimeout(4_500)
  await expect(bar).toBeVisible()
  await expect(bar).not.toHaveAttribute("aria-valuenow")
  await expect(bar.locator("span")).toHaveCSS("animation-iteration-count", "infinite")
  download.fail()
  await expect(page.getByRole("alert")).toContainText("Could not download the update")
  await expect(bar).toHaveCount(0)
  download.close()
})
