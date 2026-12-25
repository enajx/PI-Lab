import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _electron as electron, expect, test } from "./fixtures/playwright"

const desktop = join(process.cwd(), "apps/desktop")
const executablePath = createRequire(join(desktop, "package.json"))("electron") as string

test("PI Lab menu checks for updates and shows GitHub release highlights", async () => {
  test.skip(process.platform !== "darwin", "macOS application menu")
  const dataDir = await mkdtemp(join(tmpdir(), "pi-lab-app-menu-"))
  try {
    const application = await electron.launch({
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
    try {
      const window = await application.firstWindow()
      await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
      const labels = await application.evaluate(({ Menu, app }) =>
        Menu.getApplicationMenu()
          ?.items.find((item) => item.label === app.getName())
          ?.submenu?.items.map((item) => item.label),
      )
      expect(labels).toEqual(expect.arrayContaining(["Check for Updates…", "What’s New…"]))
      await application.evaluate(({ Menu }) => {
        Menu.getApplicationMenu()?.getMenuItemById("check-for-updates")?.click()
      })
      await expect(window.getByText(/This build does not auto-update/)).toBeVisible()
      const dialogText = await application.evaluate(({ Menu, dialog }) => {
        // Use a fixed release response and capture the dialog without opening it.
        const originalFetch = globalThis.fetch
        globalThis.fetch = async (url, options) => {
          if (!String(url).startsWith("https://api.github.com/repos/enajx/PI-Lab/releases")) {
            return originalFetch(url, options)
          }
          if (String(url).includes("/tags/")) return new Response(null, { status: 404 })
          return Response.json([
            {
              tag_name: "v1.2.3-beta",
              name: "PI Lab 1.2.3 Beta",
              body: "### What's new\n\n- Save **agent chats**.\n\n### Included changes\n\n- Internal fixes",
            },
          ])
        }
        return new Promise<string>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error("Release dialog did not open")), 5_000)
          dialog.showMessageBox = async (options) => {
            clearTimeout(timeout)
            resolve(`${options.message}\n${options.detail}`)
            return { response: 1, checkboxChecked: false }
          }
          Menu.getApplicationMenu()?.getMenuItemById("whats-new")?.click()
        })
      })
      expect(dialogText).toBe("PI Lab 1.2.3 Beta\n• Save agent chats.")
      await application.evaluate(() => {
        const fetch = globalThis.fetch
        globalThis.fetch = async (url, options) => {
          if (String(url).startsWith("https://api.github.com/repos/enajx/PI-Lab/releases"))
            return new Response(null, { status: 503 })
          return fetch(url, options)
        }
      })
      const offline = () =>
        application.evaluate(({ Menu }) => {
          Menu.getApplicationMenu()?.getMenuItemById("whats-new")?.click()
        })
      const error = window.getByTestId("desktop-error-notice")
      await offline()
      await expect(error).toContainText("Could not load release notes from GitHub.")
      const inUpperRight = await error.evaluate((element) => {
        const box = element.getBoundingClientRect()
        return box.right > window.innerWidth - 50 && box.top < window.innerHeight / 4
      })
      expect(inUpperRight).toBe(true)
      await expect(error.getByRole("link", { name: "View on GitHub" })).toHaveAttribute(
        "href",
        "https://github.com/enajx/PI-Lab/releases",
      )
      await error.getByRole("button", { name: "Dismiss" }).click()
      await expect(error).toBeHidden()
      await offline()
      await expect(error).toBeVisible()
    } finally {
      await application.close()
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})
