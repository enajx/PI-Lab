import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { join } from "node:path"
import { _electron as electron, expect, test } from "./fixtures/playwright"

/** A real project-open failure is reported without changing the sidebar layout. */
test("sidebar errors appear at the lower right and expire", async () => {
  test.setTimeout(45_000)
  const dir = await mkdtemp("/tmp/pi-sidebar-notice-")
  const desktop = join(process.cwd(), "apps/desktop")
  const app = await electron.launch({
    executablePath: createRequire(join(desktop, "package.json"))("electron"),
    args: [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_TEST_OPEN_PROJECT: join(dir, "missing-project"),
      PI_LAB_DATA_DIR: dir,
      PI_LAB_SOCKET_PATH: join(dir, "daemon.sock"),
    },
  })
  try {
    const page = await app.firstWindow()
    const error = page.getByRole("alert").filter({ hasText: "missing-project" })
    await expect(error).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId("app-sidebar").getByRole("alert")).toHaveCount(0)
    const lowerRight = await error.evaluate((element) => {
      const box = element.getBoundingClientRect()
      return (
        Math.abs(innerWidth - box.right) <= 32 &&
        Math.abs(innerHeight - box.bottom) <= 48 &&
        box.width <= 360 &&
        parseFloat(getComputedStyle(element.querySelector("p") ?? element).fontSize) <= 13
      )
    })
    expect(lowerRight).toBe(true)
    await expect(error).toBeHidden({ timeout: 7_000 })
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})
