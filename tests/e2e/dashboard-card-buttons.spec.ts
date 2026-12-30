import { execFile } from "node:child_process"
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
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

// The Settings > Dashboard card buttons list, through the real Electron build,
// IPC and SQLite settings row, including an app restart on the same data folder.

const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
// biome-ignore lint/suspicious/noUndeclaredEnvVars: Optional real packaged app verification.
const packagedBinary = process.env.PI_LAB_PACKAGED_BINARY

let dataDir: string
let repoDir: string

/** Initialize a repo with one commit on `main`, deterministic identity. */
async function initRepo(dir: string): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main", dir])
  const run = (args: string[]) => execFileAsync("git", ["-C", dir, ...args])
  await run(["config", "user.email", "test@pi-lab.local"])
  await run(["config", "user.name", "PI Lab Test"])
  await writeFile(join(dir, "README.md"), "# fixture\n")
  await run(["add", "."])
  await run(["commit", "-m", "initial"])
}

async function launchApp(): Promise<ElectronApplication> {
  return electron.launch({
    executablePath: packagedBinary ?? ELECTRON_PATH,
    args: packagedBinary ? [] : [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
      PI_LAB_TEST_AGENT_ID: "test-echo",
    },
  })
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-card-buttons-"))
  repoDir = join(dataDir, "repo")
  await initRepo(repoDir)
})

test.afterEach(async () => {
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("Settings > Dashboard chooses card buttons and the project timeline, which survive a restart", async () => {
  let app = await launchApp()
  let window = await app.firstWindow()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  let card = window.getByTestId("project-card")
  await expect(card).toBeVisible({ timeout: 30_000 })

  // Default: Tasks, Analysis and LaTeX Editor are buttons; Auto-research is off.
  await expect(card.getByTestId("project-card-tasks")).toBeVisible()
  await expect(card.getByTestId("project-card-analysis")).toBeVisible()
  await expect(card.getByTestId("project-card-latex")).toBeVisible()
  await expect(card.getByTestId("project-card-stage")).toHaveCount(0)
  await expect(card.getByTestId("project-card-auto-research")).toHaveCount(0)
  await card.getByTestId("project-card-body").click({ button: "right", position: { x: 24, y: 24 } })
  const menu = window.getByTestId("project-card-menu")
  await expect(menu.getByTestId("project-card-menu-auto-research")).toHaveCount(0)
  await expect(menu.getByTestId("project-card-menu-analysis")).toHaveCount(0)
  await window.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)

  // Turn Auto-research on and Analysis off in Settings > Dashboard.
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-dashboard").click()
  const auto = window.getByTestId("settings-card-button-auto-research")
  const analysis = window.getByTestId("settings-card-button-analysis")
  const timeline = window.getByTestId("settings-project-card-timeline")
  await expect(auto).toHaveAttribute("aria-checked", "false")
  await expect(analysis).toHaveAttribute("aria-checked", "true")
  await expect(timeline).toHaveAttribute("aria-checked", "false")
  await timeline.click()
  await expect(timeline).toHaveAttribute("aria-checked", "true")
  await auto.click()
  await expect(auto).toHaveAttribute("aria-checked", "true")
  await analysis.click()
  await expect(analysis).toHaveAttribute("aria-checked", "false")
  await window.getByTestId("settings-back").click()

  const expectChangedCard = async () => {
    await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
    card = window.getByTestId("project-card")
    await expect(card.getByTestId("project-card-auto-research")).toBeVisible({ timeout: 30_000 })
    await expect(card.getByTestId("project-card-analysis")).toHaveCount(0)
    await expect(card.getByTestId("project-card-stage")).toBeVisible()
    await card
      .getByTestId("project-card-body")
      .click({ button: "right", position: { x: 24, y: 24 } })
    const changedMenu = window.getByTestId("project-card-menu")
    await expect(changedMenu.getByTestId("project-card-menu-analysis")).toBeVisible()
    await expect(changedMenu.getByTestId("project-card-menu-auto-research")).toHaveCount(0)
    await window.keyboard.press("Escape")
  }
  await expectChangedCard()

  // Restart with the same data folder: the choice is read back from SQLite.
  await app.close()
  app = await launchApp()
  window = await app.firstWindow()
  await expectChangedCard()
  await app.close()
})

/** The menu entries, in order, of the open menu with `testId`. */
async function menuEntries(window: Page, testId: string): Promise<string[]> {
  return window.getByTestId(testId).getByRole("menuitem").allTextContents()
}

test("the project menus reveal the folder, and a hidden card can be unhidden by right-click", async () => {
  test.setTimeout(120_000)
  const app = await launchApp()
  const window = await app.firstWindow()
  const shot = (name: string) => window.screenshot({ path: test.info().outputPath(`${name}.png`) })
  // Record what would be shown in Finder instead of opening a Finder window.
  await app.evaluate(({ shell }) => {
    const revealed: string[] = []
    Object.assign(globalThis, { revealed })
    shell.showItemInFolder = (path: string) => void revealed.push(path)
  })
  const revealed = () =>
    app.evaluate(() => (globalThis as unknown as { revealed: string[] }).revealed)
  const folder = await realpath(repoDir)
  const card = window.getByTestId("project-card")
  await expect(card).toBeVisible({ timeout: 30_000 })
  const openCardMenu = () =>
    card.getByTestId("project-card-body").click({ button: "right", position: { x: 24, y: 24 } })
  const cardMenu = ["Edit project…", "Set thumbnail…", "Reveal in Finder", "Hide project"]

  // Pointing at a card opens no box.
  await card.getByTestId("project-card-body").hover()
  await window.waitForTimeout(1_000)
  await expect(window.getByRole("tooltip")).toHaveCount(0)

  await openCardMenu()
  expect(await menuEntries(window, "project-card-menu")).toEqual(cardMenu)
  await shot("card-menu")
  await window.getByTestId("project-card-menu-reveal").click()
  await expect.poll(revealed).toEqual([folder])

  await window.getByTestId("project-item").click({ button: "right" })
  expect(await menuEntries(window, "project-context-menu")).toEqual([
    "Edit project…",
    "Reveal in Finder",
    "Hide project",
    "Remove from PI Lab",
  ])
  await shot("sidebar-menu")
  await window.getByTestId("project-reveal").click()
  await expect.poll(revealed).toEqual([folder, folder])

  await openCardMenu()
  await window.getByTestId("project-card-menu-hide").click()
  await window.getByTestId("dashboard-show-hidden-projects").click()
  await expect(card).toHaveAttribute("data-hidden", "true")
  await shot("hidden-card")
  await openCardMenu()
  expect(await menuEntries(window, "project-card-menu")).toEqual([
    ...cardMenu.slice(0, -1),
    "Unhide project",
  ])
  // The whole menu is drawn on top, not clipped to the card or dimmed with it.
  const restore = window.getByTestId("project-card-menu-restore")
  const onTop = await restore.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return element.contains(hit)
  })
  expect(onTop).toBe(true)
  await shot("hidden-card-menu")
  await restore.click()
  await expect(card).toHaveAttribute("data-hidden", "false")
  await app.close()
})
