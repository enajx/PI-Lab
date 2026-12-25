import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"

const releases = [
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: Explicit isolated packaged Beta test target.
  { channel: "beta", binary: process.env.PI_LAB_PACKAGED_BETA_BINARY },
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: Explicit isolated packaged Stable test target.
  { channel: "stable", binary: process.env.PI_LAB_PACKAGED_STABLE_BINARY },
] as const

/** Exercise real packaged release metadata with an isolated profile. */
async function launch(binary: string, dataDir: string): Promise<ElectronApplication> {
  return electron.launch({
    executablePath: binary,
    args: [],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_FIRST_RUN: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
    },
  })
}

/** Read the saved choice through Settings, where the user can still change it. */
async function openChannelSetting(window: Page) {
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-general").click()
  return window.getByTestId("settings-update-channel")
}

for (const { channel, binary } of releases) {
  test(`packaged ${channel} setup leaves the update channel to Settings and keeps a change after restart`, async () => {
    test.skip(!binary, `Requires an isolated packaged ${channel} app`)
    if (!binary) throw new Error("Missing packaged app")
    const dataDir = await mkdtemp(join(tmpdir(), "pi-lab-update-setup-"))
    const other = channel === "beta" ? "stable" : "beta"
    let app: ElectronApplication | undefined
    try {
      app = await launch(binary, dataDir)
      const window = await app.firstWindow()
      await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
      await expect(window.getByTestId("first-run-setup-finish")).toBeEnabled()
      await expect(window.getByLabel("Update channel", { exact: true })).toHaveCount(0)
      // Leave the OS login item untouched in a packaged app.
      await window.getByRole("button", { name: "Skip setup" }).first().click()
      const setting = await openChannelSetting(window)
      await expect(setting).toHaveValue(channel)
      await setting.selectOption(other)
      await expect(setting).toHaveValue(other)
      await app.close()
      app = undefined

      app = await launch(binary, dataDir)
      await expect(await openChannelSetting(await app.firstWindow())).toHaveValue(other)
    } finally {
      await app?.close()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
}
