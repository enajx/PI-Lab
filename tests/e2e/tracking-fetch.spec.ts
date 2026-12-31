import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"

const desktop = join(dirname(fileURLToPath(import.meta.url)), "../../apps/desktop")
const executablePath = createRequire(join(desktop, "package.json"))("electron") as string
let app: ElectronApplication | undefined
let dataDir: string
let project: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-experiments-"))
  project = join(dataDir, "example")
  await promisify(execFile)("git", ["init", "-b", "main", project])
})

test.afterEach(async () => {
  await app?.close()
  app = undefined
  await rm(dataDir, { recursive: true, force: true })
})

/** Open the real Project sidebar with no separate tracker running. */
async function openList(): Promise<Page> {
  app = await electron.launch({
    executablePath,
    args: [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: project,
      EXPTRACK_CONFIG: join(dataDir, "missing.yaml"),
    },
  })
  const page = await app.firstWindow()
  await page.getByTestId("project-item").filter({ hasText: "example" }).click()
  await expect(page.getByTestId("right-sidebar")).toBeVisible()
  const tab = page.getByTestId("panel-tab-experiments")
  await expect(tab).toBeVisible()
  await tab.click()
  return page
}

/** No experiment references this alias, so saving and reloading never contacts a host. */
test("Tracking fetch keeps project SSH and Slurm settings without an external tracker", async () => {
  const page = await openList()
  const settings = page.getByRole("button", { name: "Experiment settings", exact: true })
  const monitoring = page.getByRole("button", { name: "Remote monitoring", exact: true })
  await settings.click()
  await monitoring.click()
  await page.getByRole("button", { name: "Add host", exact: true }).click()
  await page.getByLabel("SSH host", { exact: true }).fill("training.invalid")
  await page.getByLabel("Name in server column", { exact: true }).fill("cluster")
  await page.getByRole("combobox", { name: "Scheduler" }).selectOption("slurm")
  await page.getByLabel("Scratch project folder", { exact: true }).fill("/scratch/{job}/example")
  await page.getByRole("button", { name: "Save hosts", exact: true }).click()
  await expect(
    page.getByTestId("experiments-list").getByText("Saved", { exact: true }),
  ).toBeVisible()
  await settings.click()
  await settings.click()
  await monitoring.click()
  await expect(page.getByLabel("SSH host", { exact: true })).toHaveValue("training.invalid")
  await expect(page.getByLabel("Name in server column", { exact: true })).toHaveValue("cluster")
  await expect(page.getByLabel("Scratch project folder", { exact: true })).toHaveValue(
    "/scratch/{job}/example",
  )
})
