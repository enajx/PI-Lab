import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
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

/**
 * Whole-app E2E for the window status bar and the project header.
 * Launches the real build with one Git project and a fixture ssh config (the
 * `PI_LAB_TEST_SSH_CONFIG` seam, so the real `~/.ssh/config` is never read).
 */
const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

const SSH_CONFIG = `
Host gpu-box
  HostName 10.0.0.5
  User researcher

Host laptop
  HostName laptop.local

Host *
  ServerAliveInterval 60
`

let app: ElectronApplication
let dataDir: string
let repoDir: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-status-bar-"))
  repoDir = join(dataDir, "repo")
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  const run = (args: string[]) => execFileAsync("git", ["-C", repoDir, ...args])
  await run(["config", "user.email", "test@pi-lab.local"])
  await run(["config", "user.name", "PI Lab Test"])
  await writeFile(join(repoDir, "RESEARCH.md"), "# Fixture\n")
  await run(["add", "."])
  await run(["commit", "-m", "initial"])
  const sshConfig = join(dataDir, "ssh-config")
  await writeFile(sshConfig, SSH_CONFIG)
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
      PI_LAB_TEST_SSH_CONFIG: sshConfig,
    },
  })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

/** Open the project view from its Dashboard card. */
async function openProject(page: Page): Promise<void> {
  await page.getByTestId("nav-dashboard").click()
  await page.getByTestId("project-card").getByTestId("project-card-body").click()
  await expect(page.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
}

test("Machines and SSH hosts share the server icon", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  for (const button of ["status-bar-hosts", "machine-status-control"]) {
    await expect(page.getByTestId(button).locator("svg.lucide-server")).toBeVisible()
  }
})

test("footer buttons share Dictation's side padding", async () => {
  test.skip(process.platform !== "darwin", "Dictation is available on macOS")
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await openProject(page)
  const bar = page.getByTestId("window-status-bar")
  const padding = await bar
    .getByTestId("footer-dictation")
    .evaluate((button) => getComputedStyle(button).paddingInline)
  expect(parseFloat(padding)).toBeGreaterThan(0)
  for (const name of [
    "project",
    "branch",
    "agents",
    "caffeine",
    "hosts",
    "version",
    "ux-theme",
    "palette-hint",
  ]) {
    await expect(bar.getByTestId(`status-bar-${name}`)).toHaveCSS("padding-inline", padding)
  }
})

test("footer hides from its last button and can be restored from the palette", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const bar = page.getByTestId("window-status-bar")
  const hide = bar.getByRole("button", { name: "Hide status bar" })
  await expect(hide).toBeVisible()
  await expect(bar.getByRole("button").last()).toHaveAccessibleName("Hide status bar")
  await expect(bar).toHaveCSS("height", "20px")
  await expect(bar).toHaveCSS("font-size", "10px")
  await expect(page.getByTestId("footer-hidden-notice")).toHaveCount(0)
  await hide.click()
  await expect(bar).toHaveCount(0)
  const notice = page.locator("[data-window-alerts]").getByTestId("footer-hidden-notice")
  await expect(notice).toHaveText("Footer hidden. Go to Settings > Appearance to turn it on again.")
  await expect(notice.getByTestId("notice-countdown")).toHaveCSS("animation-duration", "4s")
  await expect(notice).toHaveCount(0, { timeout: 5_000 })
  await page.keyboard.press("ControlOrMeta+Shift+p")
  await page.getByTestId("command-palette-input").fill("status bar")
  await page.locator('[data-command-id="settings-status-bar"]').click()
  await expect(bar).toBeVisible()
  // Turning it on again ends the notice. Turning it off elsewhere shows none.
  const toggle = async () => {
    await page.keyboard.press("ControlOrMeta+Shift+p")
    await page.getByTestId("command-palette-input").fill("status bar")
    await page.locator('[data-command-id="settings-status-bar"]').click()
  }
  await hide.click()
  await expect(notice).toBeVisible()
  await toggle()
  await expect(bar).toBeVisible()
  await expect(notice).toHaveCount(0)
  await toggle()
  await expect(bar).toHaveCount(0)
  // Check once: a retry would pass when the notice closes by itself.
  expect(await notice.count()).toBe(0)
})

test("the status bar is on by default, toggles from the palette and Settings, and shows its items", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const bar = page.getByTestId("window-status-bar")
  await expect(bar).toBeVisible()
  await expect(bar.getByTestId("status-bar-connection")).toHaveCount(0)

  // The footer and keyboard both open the command palette.
  await bar.getByTestId("status-bar-palette-hint").click()
  await page.getByTestId("command-palette-input").fill("status bar")
  const command = page.locator('[data-command-id="settings-status-bar"]')
  await expect(command).toContainText("Turn off Status bar")
  await command.click()
  await expect(bar).toHaveCount(0)
  await page.keyboard.press("ControlOrMeta+Shift+p")
  await page.getByTestId("command-palette-input").fill("status bar")
  await expect(command).toContainText("Turn on Status bar")
  await command.click()
  await expect(bar).toBeVisible()

  await openProject(page)
  // It is the window's bottom row, below the sidebar and the project view.
  const height = await page.evaluate(() => window.innerHeight)
  const box = await bar.boundingBox()
  expect(box && Math.round(box.y + box.height)).toBe(height)

  await expect(bar.getByTestId("status-bar-project")).toHaveText("repo")
  const branch = bar.getByTestId("status-bar-branch")
  await expect(branch).toHaveText("main")
  await expect(branch).toHaveAttribute("data-dirty", "false")
  await writeFile(join(repoDir, "changed.txt"), "x\n")
  await expect(branch).toHaveAttribute("data-dirty", "true", { timeout: 20_000 })
  await expect(branch).toHaveText("main*")
  await branch.click()
  const branchDetails = page.getByRole("dialog", { name: "Git branch" })
  await expect(branchDetails).toContainText("The project has uncommitted changes.")
  await page.keyboard.press("Escape")
  await expect(branchDetails).toHaveCount(0)

  await expect(bar.getByTestId("status-bar-agents")).toHaveText("0 agents")
  const rect = await Promise.all(
    ["project", "branch", "agents", "caffeine", "hosts", "version", "palette-hint"].map((name) =>
      bar.getByTestId(`status-bar-${name}`).boundingBox(),
    ),
  )
  const positions = rect.map((box) => box?.x)
  expect(positions).toEqual([...positions].sort((a, b) => (a ?? 0) - (b ?? 0)))
  // The right group can span more than half the window. Check its spacing and right edge.
  const [, git, agents, caffeine] = rect
  const hide = await bar.getByRole("button", { name: "Hide status bar" }).boundingBox()
  if (!box || !git || !agents || !caffeine || !hide) throw new Error("Missing footer items")
  expect(agents.x - git.x - git.width).toBeGreaterThan(caffeine.x - agents.x - agents.width)
  const padding = await bar.evaluate((element) =>
    parseFloat(getComputedStyle(element).paddingRight),
  )
  expect(hide.x + hide.width).toBeCloseTo(box.x + box.width - padding, 0)
  // Both controls show and change the same caffeine mode.
  await expect(bar.getByTestId("status-bar-caffeine")).toHaveText("Caffeine off")
  await page.getByTestId("caffeine-control").first().click()
  await expect(bar.getByTestId("status-bar-caffeine")).toHaveText("Caffeine on")
  await bar.getByTestId("status-bar-caffeine").click()
  await expect(bar.getByTestId("status-bar-caffeine")).toHaveText("Caffeine auto")
  await expect(bar.getByTestId("status-bar-version")).toHaveText(/^PI Lab Alpha ([0-9a-f]{8}|dev)$/)
  await expect(bar.getByTestId("status-bar-palette-hint")).toHaveText(/P Commands$/)

  // Every item has a "What's this?" text, like other controls.
  const help = page.getByTestId("sidebar-feature-help")
  const expectHelp = async (testId: string, label: string): Promise<void> => {
    await bar.getByTestId(testId).hover()
    await expect(help.getByTestId("sidebar-feature-help-label")).toHaveText(label)
    await expect(help.getByTestId("sidebar-feature-help-description")).not.toHaveText("")
  }
  await expectHelp("status-bar-project", "Current project")
  await expectHelp("status-bar-branch", "Git branch")
  await expectHelp("status-bar-agents", "Running agents")
  await expectHelp("status-bar-caffeine", "Caffeine")
  await expectHelp("status-bar-version", "Channel and version")
  await expectHelp("status-bar-palette-hint", "Command palette")
  await expectHelp("status-bar-hosts", "Machines")

  // N hosts counts the machines with a PI Lab server: only this Mac, not the ssh config's hosts.
  const hosts = bar.getByTestId("status-bar-hosts")
  await expect(hosts).toHaveText("1 host")
  await hosts.click()
  const popover = page.getByTestId("status-bar-hosts-popover")
  await expect(popover.getByTestId("machine-status-local")).toContainText("This Mac")
  await expect(popover.getByTestId("machine-status-remote")).toHaveCount(0)
  // The ssh config's hosts have no server yet. A click opens Add machine for that host.
  await expect(popover.getByTestId("status-bar-host")).toHaveText([/^gpu-box/, /^laptop/])
  await page.screenshot({ path: test.info().outputPath("status-bar.png") })
  await popover.getByRole("button", { name: "gpu-box" }).click()
  await expect(popover.getByTestId("settings-add-machine-host")).toHaveValue("gpu-box")
  await expect(popover.getByTestId("settings-add-machine-name")).toHaveValue("gpu-box")
  // The form stays inside the smallest window.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(900, 600))
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(900)
  await expect(popover).toBeInViewport({ ratio: 1 })
  await page.keyboard.press("Escape")
  await expect(popover).toHaveCount(0)

  // Views with a project picker show the project they have selected, and its branch.
  for (const tab of ["latex", "analysis", "skills"]) {
    await page.locator(`[data-testid="science-nav-item"][data-science-tab="${tab}"]`).click()
    await expect(bar.getByTestId("status-bar-project")).toHaveText("repo")
    await expect(bar.getByTestId("status-bar-branch")).toHaveText("main*")
  }
  await bar.getByTestId("status-bar-project").click()
  await expect(page.getByTestId("project-view")).toBeVisible()
  // Tasks opens on the opened project; All projects and the Dashboard have no selected project.
  await page.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(bar.getByTestId("status-bar-project")).toHaveText("repo")
  await page.getByTestId("tasks-project-select").click()
  await page.getByRole("option", { name: "All projects", exact: true }).click()
  await expect(bar.getByTestId("status-bar-project")).toHaveCount(0)
  await page.getByTestId("nav-dashboard").click()
  await expect(bar.getByTestId("status-bar-project")).toHaveCount(0)

  await bar.getByTestId("status-bar-agents").click()
  const graph = page.getByTestId("agent-graph")
  await expect(graph).toContainText("No sessions to show.")
  await bar.getByTestId("status-bar-agents").click()
  await expect(graph).toBeHidden()

  // Settings > Appearance: the switch is on; turning it off hides the bar.
  await bar.getByTestId("status-bar-version").click()
  await expect(page.getByTestId("settings-app-version")).toBeVisible()
  await page.getByTestId("settings-nav-appearance").click()
  const toggle = page.getByTestId("settings-status-bar")
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await toggle.click()
  await expect(bar).toHaveCount(0)
  await toggle.click()
  await expect(bar).toBeVisible()
})

test("a LaTeX build shows in the editor's status bar only", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-latex").click()
  const provider = page.getByTestId("settings-latex-provider")
  await provider.selectOption("system")
  await expect(provider).toBeEnabled()
  await expect(provider).toHaveValue("system")
  await page.getByTestId("settings-back").click()

  await writeFile(
    join(repoDir, "main.tex"),
    String.raw`\documentclass{article}
\begin{document}
Report fixture.
\end{document}
`,
  )
  await openProject(page)
  await page.getByTestId("panel-tab-files").click()
  await page.getByTestId("file-tree-file").filter({ hasText: "main.tex" }).click()
  const source = page.getByTestId("central-panel").locator(".cm-content")
  await source.click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.insertText("\n% Updated report fixture.\n")
  await page.keyboard.press("ControlOrMeta+s")
  const build = page.getByTestId("editor-status-bar").getByTestId("latex-build-status")
  await expect(build).toContainText(/LaTeX build (complete|failed)/, { timeout: 30_000 })
  await expect(page.getByTestId("window-status-bar")).not.toContainText("LaTeX")
  await build.getByRole("button").click()
  await expect(page.getByTestId("latex-build-log")).toContainText(/Latexmk|PDFLaTeX/i)
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("latex-build-log")).toHaveCount(0)
})

test("every UX theme starts with a 28px toolbar and allows 24px through 48px", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  // Heights saved while the default was 32px do not carry over.
  await page.evaluate(() => localStorage.setItem("pi-lab.uxTheme.birch.bar", "32"))
  await page.reload()
  await openProject(page)
  // The name's tooltip has the full path.
  const name = page.getByTestId("project-view-title").getByRole("heading")
  await expect(name).toHaveText("repo")
  await expect(name).toHaveAttribute("title", /\/repo$/)
  expect((await page.getByTestId("project-view-header").boundingBox())?.height).toBeLessThan(32)
  await page.getByTestId("status-bar-ux-theme").press("Enter")
  const theme = page.getByRole("combobox", { name: "UX theme" })
  const slider = page.getByRole("slider", { name: "Toolbar height" })
  const reset = page.getByRole("button", { name: "Reset layout" })
  const toolbar = page.locator(".ux-project .ux-toolbar")
  const panelBar = page.locator(".ux-project .ux-panel-bar")
  const options = await theme.evaluate((select: HTMLSelectElement) =>
    Array.from(select.options, (option) => option.value),
  )
  expect(options).toContain("birch")
  for (const id of options) {
    await theme.selectOption(id)
    await expect(slider, id).toHaveValue("28")
    await expect(toolbar, id).toHaveCSS("height", "28px")
    await expect(panelBar, id).toHaveCSS(
      id === "cypress" ? "width" : "height",
      id === "cypress" ? "38px" : "28px",
    )
    await slider.press("Home")
    await expect(slider, id).toHaveValue("24")
    await expect(toolbar, id).toHaveCSS("height", "24px")
    await slider.press("End")
    await expect(slider, id).toHaveValue("48")
    await expect(toolbar, id).toHaveCSS("height", "48px")
    await expect(page.getByTestId("project-view-actions"), id).toBeVisible()
    await expect(page.getByTestId("project-view-stage"), id).toHaveCount(0)
    await reset.press("Enter")
    await expect(slider, id).toHaveValue("28")
  }
})
