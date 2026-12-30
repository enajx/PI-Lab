import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { openAnalysisExperiment } from "./fixtures/analysis"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)
// biome-ignore lint/suspicious/noUndeclaredEnvVars: Optional screenshot path for a review.
const PIN_MENU_SCREENSHOT = process.env.PI_LAB_PIN_MENU_SCREENSHOT

let app: ElectronApplication
let dataDir: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-analysis-panel-tabs-"))
  const repoDir = join(dataDir, "repo")
  await mkdir(join(repoDir, "notes"), { recursive: true })
  await mkdir(join(repoDir, "results", "run"), { recursive: true })
  await writeFile(join(repoDir, "results", "run", "metrics.txt"), "Mean 42\n")
  await writeFile(
    join(repoDir, "results", "run", "plot.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  )
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  await writeFile(join(repoDir, "RESEARCH.md"), "# Research fixture\n")
  await writeFile(join(repoDir, "notes", "plan.md"), "# Plan\n\nPinned plan notes.\n")
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
    },
  })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

/**
 * Real app: the Analysis right panel opens with Sessions, Files, Experiments and Diary. The
 * pin menu lists every tab with whether it is shown; showing Research is kept after a
 * reload; the menu's file search still pins a Markdown file as a tab.
 */
test("Analysis right panel shows Sessions, Files, Experiments and Diary, and the pin menu shows more tabs", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="analysis"]').click()
  await expect(window.getByTestId("science-analysis")).toBeVisible({ timeout: 30_000 })

  const panel = window.getByTestId("science-sessions")
  // Analysis opens with the right panel collapsed.
  await window.getByTestId("science-sessions-expand").click()
  const tabs = panel.getByRole("tab")
  await expect(tabs).toHaveText(["Sessions", "Files", "Experiments", "Research journal"], {
    timeout: 30_000,
  })

  await panel.getByTestId("right-sidebar-pin").click()
  const menu = panel.getByTestId("pin-menu")
  await expect(menu).toBeVisible()
  const rows = menu.getByRole("menuitemcheckbox")
  await expect(rows).toHaveText([
    "Sessions",
    "Files",
    "Research",
    "TODOs",
    "Experiments",
    "Research journal",
    "Code diffs",
  ])
  for (const [id, checked] of [
    ["sessions", "true"],
    ["files", "true"],
    ["research", "false"],
    ["todos", "false"],
    ["experiments", "true"],
    ["diary", "true"],
    ["changes", "false"],
  ]) {
    await expect(menu.getByTestId(`pin-menu-tab-${id}`)).toHaveAttribute("aria-checked", checked)
  }
  await expect(menu.getByTestId("pin-menu-search")).toBeFocused()
  // Compact: inside the right panel, not a wide dialog.
  const menuBox = await menu.boundingBox()
  const panelBox = await panel.boundingBox()
  if (!menuBox || !panelBox) throw new Error("No pin menu layout")
  expect(menuBox.x).toBeGreaterThanOrEqual(panelBox.x)
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width)
  if (PIN_MENU_SCREENSHOT) await window.screenshot({ path: PIN_MENU_SCREENSHOT })

  await menu.getByTestId("pin-menu-tab-research").click()
  await expect(menu.getByTestId("pin-menu-tab-research")).toHaveAttribute("aria-checked", "true")
  await expect(tabs).toHaveText([
    "Sessions",
    "Files",
    "Research",
    "Experiments",
    "Research journal",
  ])
  await window.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)

  // The reload stays on Analysis.
  await window.reload()
  await expect(window.getByTestId("science-analysis")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("science-sessions-expand").click()
  await expect(tabs).toHaveText(
    ["Sessions", "Files", "Research", "Experiments", "Research journal"],
    {
      timeout: 30_000,
    },
  )

  // The file search pins a Markdown file as a shown tab.
  await panel.getByTestId("right-sidebar-pin").click()
  await window.keyboard.type("plan")
  await expect(menu.getByTestId("pin-menu-result")).toHaveAttribute(
    "data-rel-path",
    "notes/plan.md",
    { timeout: 30_000 },
  )
  await window.keyboard.press("Enter")
  await expect(menu).toHaveCount(0)
  await expect(tabs).toHaveText([
    "Sessions",
    "Files",
    "Research",
    "Experiments",
    "Research journal",
    "plan.md",
  ])
  await panel.getByTestId("panel-tab-pinned:notes/plan.md").click()
  await expect(panel.getByTestId("panel-pinned:notes/plan.md")).toContainText("Pinned plan notes")
})

test("Analysis editor pins open on the right when selected in Files", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="analysis"]').click()
  await window.getByTestId("science-sessions-expand").click()
  const panel = window.getByTestId("science-sessions")
  const files = panel.getByTestId("panel-tab-files")
  const file = panel.getByTestId("file-tree-file").filter({ hasText: "RESEARCH.md" })
  await files.click()
  await file.click()
  const tab = panel.getByTestId("central-tab").filter({ hasText: "RESEARCH.md" })
  await tab.click({ button: "right" })
  const pin = window.getByRole("menuitem", { name: "Pin to right side panel" })
  await expect(pin).toBeVisible()
  await pin.click()
  await expect(panel.getByTestId("panel-tab-pinned:RESEARCH.md")).toBeVisible()
  await files.click()
  await file.click()
  await expect(panel.getByTestId("panel-pinned:RESEARCH.md")).toContainText("Research fixture")
})

test("Analysis preview pins reopen on the right from the results list", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="analysis"]').click()
  await openAnalysisExperiment(window, "run")
  const file = window.getByTestId("analysis-file").filter({ hasText: "metrics.txt" })
  await file.click()
  const preview = window.getByTestId("analysis-preview-column")
  await preview.getByTestId("central-tab").click({ button: "right" })
  const pin = window.getByRole("menuitem", { name: "Pin to right side panel" })
  await expect(pin).toBeVisible()
  await pin.click()
  const panel = window.getByTestId("science-sessions")
  const pinned = panel.getByTestId("panel-pinned:results/run/metrics.txt")
  await expect(pinned).toContainText("Mean 42")
  await panel.getByTestId("right-sidebar-collapse").click()
  await preview.getByTestId("central-tab-close").click()
  await file.click()
  await expect(pinned).toBeVisible()
  await expect(preview.getByTestId("central-tab")).toHaveCount(0)
})

test("Analysis keeps binary files in preview even with an existing pin", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="analysis"]').click()
  await openAnalysisExperiment(window, "run")
  await window.getByTestId("science-sessions-expand").click()
  const panel = window.getByTestId("science-sessions")
  await panel.getByTestId("right-sidebar-pin").click()
  await panel.getByTestId("pin-menu-search").fill("plot.png")
  await panel.getByTestId("pin-menu-result").click()
  await expect(panel.getByTestId("panel-tab-pinned:results/run/plot.png")).toBeVisible()
  await window.getByTestId("analysis-file").filter({ hasText: "plot.png" }).click()
  const preview = window.getByTestId("analysis-preview-column")
  await expect(preview.getByTestId("analysis-preview-image")).toBeVisible()
  await preview.getByTestId("central-tab").click({ button: "right" })
  await expect(window.getByRole("menuitem", { name: "Pin to right side panel" })).toHaveCount(0)
})
