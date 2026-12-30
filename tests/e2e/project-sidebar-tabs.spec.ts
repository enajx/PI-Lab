import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { onePagePdf } from "./fixtures/pdf"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

// Uses the real Electron build: the right-sidebar tab and the left Files column are
// remembered per project (Summary tab and the global left-column default when a project
// has none saved), and a dragged tab order is global and survives a relaunch.

const DESKTOP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

let app: ElectronApplication | undefined
let dataDir: string

async function initRepo(path: string): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main", path])
  const run = (args: string[]) => execFileAsync("git", ["-C", path, ...args])
  await run(["config", "user.email", "test@pi-lab.local"])
  await run(["config", "user.name", "PI Lab Test"])
  await writeFile(join(path, "RESEARCH.md"), "# Tabs fixture\n")
  await run(["add", "."])
  await run(["commit", "-m", "initial"])
}

/** Launch against the shared data dir (same Chromium profile), opening `project`. */
async function launch(project: string): Promise<Page> {
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: project,
    },
  })
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  return window
}

async function openProject(window: Page, name: string): Promise<void> {
  await window.getByTestId("project-item").filter({ hasText: name }).click()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("right-sidebar")).toBeVisible({ timeout: 30_000 })
}

/** Whether some saved project workspace state has this left-column value and selected tab. */
function savedViewState(window: Page, filesPanelOpen: boolean, activeId: string): Promise<boolean> {
  return window.evaluate(
    ({ open, tab }) => {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (!key?.startsWith("pi-lab.projectWorkspace.v2.")) continue
        const state = JSON.parse(localStorage.getItem(key) ?? "null") as {
          filesPanelOpen?: boolean
          rightSidebarActiveId?: string | null
        } | null
        if (state?.filesPanelOpen === open && state.rightSidebarActiveId === tab) return true
      }
      return false
    },
    { open: filesPanelOpen, tab: activeId },
  )
}

function tabOrder(window: Page): Promise<string[]> {
  return window
    .getByTestId("right-sidebar")
    .getByRole("tab")
    .evaluateAll((tabs) =>
      tabs.map((tab) => (tab.getAttribute("data-testid") ?? "").replace("panel-tab-", "")),
    )
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-sidebar-tabs-"))
})

test.afterEach(async () => {
  await app?.close()
  app = undefined
  await rm(dataDir, { recursive: true, force: true })
})

test("remembers the tab and left Files column per project and keeps a global dragged tab order", async () => {
  const alpha = join(dataDir, "alpha-tabs")
  const beta = join(dataDir, "beta-tabs")
  await initRepo(alpha)
  await initRepo(beta)
  await writeFile(join(alpha, "plot.svg"), "<svg/>")

  // A project with no saved state opens on Summary, first in the default order, with the
  // left Files column collapsed (the global default is off).
  const first = await launch(alpha)
  await openProject(first, "alpha-tabs")
  await expect
    .poll(() => tabOrder(first))
    .toEqual(["summary", "files", "todos", "experiments", "artefacts"])
  await expect(first.getByTestId("project-status-no-summary")).toBeVisible()
  await first.getByTestId("panel-tab-artefacts").click()
  await expect(first.getByTestId("panel-artefacts").getByText("plot.svg")).toBeVisible()
  await first.getByTestId("panel-tab-files").click()
  await expect(first.getByTestId("panel-tab-files")).toHaveAttribute("aria-selected", "true")
  await expect(first.getByTestId("panel-files")).toBeVisible()
  await expect(first.getByTestId("central-files-toggle")).toHaveAttribute("aria-pressed", "false")
  await expect(first.getByTestId("central-files-panel")).toHaveCount(0)

  // Drop TODOs on the left half of Files: it lands before Files. A drag does not select.
  await first
    .getByTestId("panel-tab-todos")
    .dragTo(first.getByTestId("panel-tab-files"), { targetPosition: { x: 2, y: 5 } })
  await expect
    .poll(() => tabOrder(first))
    .toEqual(["summary", "todos", "files", "experiments", "artefacts"])
  await expect(first.getByTestId("panel-tab-files")).toHaveAttribute("aria-selected", "true")

  // Select TODOs, then toggle alpha's left column on and off: alpha now has its own
  // value (collapsed), saved with its selected tab.
  await first.getByTestId("panel-tab-todos").click()
  await first.getByTestId("central-files-toggle").click()
  await expect(first.getByTestId("central-files-panel")).toBeVisible()
  await expect.poll(() => tabOrder(first)).toEqual(["summary", "todos", "experiments", "artefacts"])
  await first.getByTestId("central-files-toggle").click()
  await expect(first.getByTestId("central-files-panel")).toHaveCount(0)
  await expect.poll(() => savedViewState(first, false, "todos")).toBe(true)
  await app?.close()

  // Relaunch into beta: the order is global and persisted; beta has no saved tab, so it
  // opens on Summary, and no left-column value of its own, so it follows the global default.
  const second = await launch(beta)
  await openProject(second, "beta-tabs")
  await expect
    .poll(() => tabOrder(second))
    .toEqual(["summary", "todos", "files", "experiments", "artefacts"])
  await expect(second.getByTestId("panel-tab-summary")).toHaveAttribute("aria-selected", "true")
  await expect(second.getByTestId("central-files-panel")).toHaveCount(0)

  // Turn the global default on in Settings → Project view.
  await second.getByTestId("nav-settings").click()
  await second.getByTestId("settings-nav-project-view").click()
  await second.getByTestId("settings-tab-diary").click()
  await second.getByTestId("settings-show-files-panel").click()
  await second.getByTestId("settings-back").click()

  // Beta follows the new default; alpha keeps its own collapsed value and reopens on TODOs.
  await openProject(second, "beta-tabs")
  await expect(second.getByTestId("central-files-panel")).toBeVisible()
  await expect
    .poll(() => tabOrder(second))
    .toEqual(["summary", "todos", "experiments", "artefacts", "diary"])
  await openProject(second, "alpha-tabs")
  await expect(second.getByTestId("central-files-panel")).toHaveCount(0)
  await expect(second.getByTestId("panel-tab-todos")).toHaveAttribute("aria-selected", "true")
  await expect
    .poll(() => tabOrder(second))
    .toEqual(["summary", "todos", "files", "experiments", "artefacts", "diary"])
  await second.getByTestId("panel-tab-todos").hover()
  await second.getByTestId("panel-tab-close-todos").click()
  await expect(second.getByTestId("panel-tab-todos")).toHaveCount(0)
  await expect(second.getByTestId("panel-tab-summary")).toHaveAttribute("aria-selected", "true")
})

test("narrow panels ellipsize tab titles before the inset action divider", async () => {
  const project = join(dataDir, "narrow-tabs")
  await initRepo(project)
  const page = await launch(project)
  await openProject(page, "narrow-tabs")
  const sidebar = page.getByTestId("right-sidebar")
  await page.addStyleTag({ content: '[data-testid="right-sidebar"] { flex: none; width: 320px; }' })
  const list = sidebar.getByRole("tablist")
  const tab = sidebar.getByRole("tab", { name: "Artefacts" })
  await expect(tab).toHaveCSS("text-overflow", "ellipsis")
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  // Five labels need ellipses at 320px. The original four fit in full.
  const experiments = sidebar.getByTestId("panel-tab-experiments")
  await expect(experiments.locator(".truncate")).toHaveCSS("text-overflow", "ellipsis")
  await experiments.hover()
  await sidebar.getByTestId("panel-tab-close-experiments").click()
  await list.hover({ position: { x: 1, y: 1 } })
  expect(
    await list
      .getByRole("tab")
      .evaluateAll((tabs) =>
        tabs
          .flatMap((tab) => [tab, ...tab.querySelectorAll(".truncate")])
          .every((el) => el.scrollWidth <= el.clientWidth),
      ),
  ).toBe(true)
  const close = sidebar.getByTestId("panel-tab-close-artefacts")
  await expect(close).toHaveCSS("opacity", "0")
  const initial = await tab.boundingBox()
  await tab.hover()
  await expect(close).toHaveCSS("opacity", "1")
  expect(await tab.boundingBox()).toEqual(initial)
  await page.addStyleTag({ content: '[role="tab"] { font-size: 18px; }' })
  expect(await tab.locator(".truncate").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    true,
  )
  const divider = sidebar
    .getByRole("separator")
    .and(sidebar.locator('[aria-orientation="vertical"]'))
  await expect(divider).toBeVisible()
  const line = await divider.boundingBox()
  const tabs = await list.boundingBox()
  const plus = await sidebar.getByTestId("right-sidebar-add-menu").boundingBox()
  if (!line || !tabs || !plus) throw new Error("Missing tab bar controls")
  expect(line.x).toBeGreaterThanOrEqual(tabs.x + tabs.width)
  expect(line.x + line.width).toBeLessThanOrEqual(plus.x)
  expect(line.height).toBeLessThan(plus.height)

  await page.addStyleTag({ content: '[data-testid="right-sidebar"] { width: 240px; }' })
  await expect(divider).toBeHidden()
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await sidebar.getByTestId("right-sidebar-pin").click()
  await sidebar.getByTestId("pin-menu-tab-experiments").click()
  await page.keyboard.press("Escape")
  await expect(experiments).toBeVisible()
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test("Project Summary shows the summary, stats, and workspace environment in order", async () => {
  const repo = join(dataDir, "summary-fixture")
  await initRepo(repo)
  await writeFile(join(repo, "AGENTS.md"), "# Instructions\n")
  await symlink("AGENTS.md", join(repo, "CLAUDE.md"))
  await mkdir(join(repo, "GEMINI.md"))

  const window = await launch(repo)
  await openProject(window, "summary-fixture")
  const panel = window.getByTestId("panel-summary")
  await expect(panel.getByRole("heading", { level: 3 })).toHaveText([
    "Project summary",
    "Stats",
    "Environment",
  ])
  await expect(panel.getByTestId("project-status-no-summary")).toBeVisible()
  const stats = panel.getByRole("region", { name: "Stats" })
  await expect(stats.getByTestId("project-status-last-activity")).toContainText("Last activity")
  await expect(stats.getByTestId("project-status-experiment-runs")).toHaveText(
    "Experiment runs: No EXPERIMENTS.md",
  )
  await expect(stats.getByTestId("project-status-active-agents")).toHaveText("Active agents: 0")
  await expect(stats.getByTestId("project-status-open-tasks")).toHaveText("Open tasks: 0")
  const environment = panel.getByRole("region", { name: "Environment" })
  await expect(environment).toContainText("This Mac")
  await expect(environment).toContainText("AGENTS.md, CLAUDE.md")
  await expect(environment).not.toContainText("GEMINI.md")
  const zotero = panel.getByTestId("project-zotero")
  await expect(zotero).toBeVisible()
  const row = await zotero.boundingBox()
  const section = await environment.boundingBox()
  if (!row || !section) throw new Error("Missing summary sections")
  expect(row.y).toBeGreaterThan(section.y + section.height)
  expect(row.x).toBeCloseTo(section.x)
})

test("creates a named right tab, rejects collisions, renames and follows that tab", async () => {
  const project = join(dataDir, "named-tabs")
  await initRepo(project)
  const page = await launch(project)
  await openProject(page, "named-tabs")
  // The + offers the same three as the central panel; an agent or a terminal opens there.
  await page.getByTestId("right-sidebar-add-menu").click()
  const menu = page.getByTestId("right-sidebar-add-menu-options")
  await expect(menu.getByRole("menuitem")).toHaveText(["Start agent", "New terminal", "New file"])
  await expect(menu).toBeInViewport({ ratio: 1 })
  await menu.getByRole("menuitem", { name: "New terminal" }).click()
  await expect(page.getByTestId("central-panel").getByTestId("terminal")).toHaveAttribute(
    "data-session-id",
    /.+/,
  )
  await page.getByTestId("right-sidebar-add-menu").click()
  await menu.getByRole("menuitem", { name: "New file" }).click()
  const name = page.getByLabel("File name", { exact: true })
  await name.fill("RESEARCH.md")
  await name.press("Enter")
  await expect(page.getByTestId("file-name-error")).toBeVisible()
  await name.fill("draft.md")
  await name.press("Enter")
  const tab = page.getByTestId("panel-tab-pinned:draft.md")
  await expect(tab).toHaveAttribute("aria-selected", "true")
  await tab.click()
  await expect(page.getByRole("tablist").getByLabel("File name")).toBeFocused()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await name.fill("RESEARCH.md")
  await name.press("Enter")
  await expect(page.getByTestId("file-name-error")).toBeVisible()
  await name.fill("notes.md")
  await name.press("Enter")
  const renamed = page.getByTestId("panel-tab-pinned:notes.md")
  await expect(renamed).toHaveAttribute("aria-selected", "true")
  await expect(tab).toHaveCount(0)
  await expect(readFile(join(project, "RESEARCH.md"), "utf8")).resolves.toBe("# Tabs fixture\n")
  await expect(readFile(join(project, "notes.md"), "utf8")).resolves.toBe("")
  await page.getByTestId("panel-tab-files").click()
  const file = page.getByTestId("file-tree-file").filter({ hasText: "notes.md" })
  await file.click()
  await expect(renamed).toHaveAttribute("aria-selected", "true")
  await expect(page.getByTestId("central-tab").filter({ hasText: "notes.md" })).toHaveCount(0)
  await page.getByTestId("panel-tab-files").click()
  await file.click({ button: "right" })
  await page.getByTestId("file-tree-open").click()
  await page.getByTestId("central-tab").getByText("notes.md", { exact: true }).click()
  await expect(page.getByTestId("central-tab").getByLabel("File name")).toBeFocused()
  await name.press("Escape")
  await expect(page.getByTestId("central-tab").getByText("notes.md", { exact: true })).toBeVisible()
  await page.getByTestId("central-tab").getByText("notes.md", { exact: true }).click()
  await name.fill("revised.md")
  await name.press("Enter")
  await expect(page.getByTestId("central-tab").filter({ hasText: "revised.md" })).toBeVisible()
  await expect(page.getByTestId("panel-tab-pinned:revised.md")).toHaveCount(1)
  await expect(renamed).toHaveCount(0)
  await expect(readFile(join(project, "revised.md"), "utf8")).resolves.toBe("")
  const revised = page.getByTestId("panel-tab-pinned:revised.md")
  await revised.click()
  await expect(revised).toHaveAttribute("aria-selected", "true")
  await revised.click()
  await name.fill("finished.md")
  await name.press("Enter")
  await expect(page.getByTestId("panel-tab-pinned:finished.md")).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page.getByTestId("central-tab").filter({ hasText: "finished.md" })).toBeVisible()
  await expect(readFile(join(project, "finished.md"), "utf8")).resolves.toBe("")
})

test("pins any file from sidebar search, Files or an editor tab and unpins through the pin menu", async () => {
  const project = join(dataDir, "pin-files")
  await initRepo(project)
  await writeFile(join(project, "script.py"), "value = 42\n")
  await writeFile(join(project, "notes.txt"), "plain **text**\n")
  const window = await launch(project)
  await openProject(window, "pin-files")

  const pinButton = window.getByTestId("right-sidebar-pin")
  const menu = window.getByTestId("pin-menu")
  const search = menu.getByPlaceholder("Search for files to pin on the right side panel")
  await pinButton.click()
  await expect(search).toBeFocused()
  await expect(menu.getByText("Type to search files")).toHaveCount(0)
  await expect(menu.getByText("Skills", { exact: true })).toHaveCount(0)
  await expect(window.getByTestId("right-sidebar-settings")).toHaveCount(0)
  await search.fill("script.py")
  await menu.getByTestId("pin-menu-result").click()
  await window.getByTestId("panel-tab-pinned:script.py").click()
  await expect(window.getByTestId("panel-pinned:script.py")).toContainText("value = 42")
  const unpin = window.getByTestId("right-sidebar-unpin:script.py")
  await expect(unpin).toHaveCSS("opacity", "1")
  await pinButton.hover()
  await expect(unpin).toHaveCSS("opacity", "0")

  await window.getByTestId("panel-tab-files").click()
  const notes = window.getByTestId("file-tree-file").filter({ hasText: "notes.txt" })
  await notes.click({ button: "right" })
  await window.getByRole("menuitem", { name: "Pin to right side panel" }).click()
  await window.getByTestId("panel-tab-pinned:notes.txt").click()
  await expect(window.getByTestId("panel-pinned:notes.txt")).toContainText("plain **text**")

  await pinButton.click()
  await menu.getByRole("button", { name: "Unpin notes.txt" }).click()
  await expect(window.getByTestId("panel-tab-pinned:notes.txt")).toHaveCount(0)
  await expect(menu.getByRole("button", { name: "Unpin script.py" })).toBeVisible()
  await window.keyboard.press("Escape")

  await window.getByTestId("panel-tab-files").click()
  await notes.dblclick()
  await window.getByTestId("central-tab-select").filter({ hasText: "notes.txt" }).click({
    button: "right",
  })
  await window.getByRole("menuitem", { name: "Pin to right side panel" }).click()
  await expect(window.getByTestId("panel-tab-pinned:notes.txt")).toBeVisible()
})

test("shows enabled and previously run routines for the open project in an optional tab", async () => {
  const alpha = join(dataDir, "alpha-routines")
  const beta = join(dataDir, "beta-routines")
  await initRepo(alpha)
  await initRepo(beta)
  const window = await launch(alpha)
  await openProject(window, "alpha-routines")

  const { client, close } = connectServer(dataDir)
  const first = await client.projects.open.mutate({ path: alpha })
  const other = await client.projects.open.mutate({ path: beta })
  const create = (projectId: string, name: string, enabled: boolean) =>
    client.automations.create.mutate({
      projectId,
      name,
      enabled,
      agentId: "test-routine",
      executionMode: "noninteractive",
      prompt: "Use the synthetic fixture",
      recurrenceRule: "FREQ=DAILY",
      timezone: "UTC",
    })
  await create(first.id, "Enabled in alpha", true)
  const previous = await create(first.id, "Previously run in alpha", false)
  const run = await client.automations.runNow.mutate({ id: previous.id })
  expect(run.runId).not.toBeNull()
  await expect
    .poll(async () => {
      const runs = await client.automations.listRuns.query({ automationId: previous.id })
      return runs[0]?.state
    })
    .toBe("completed")
  await client.automations.update.mutate({ id: previous.id, projectId: other.id })
  const destination = await client.automations.list.query({ projectId: other.id })
  await create(first.id, "Disabled and unused in alpha", false)
  await create(other.id, "Enabled in beta", true)
  close()

  const tab = window.getByTestId("panel-tab-routines")
  const panel = window.getByTestId("panel-routines")
  await expect(tab).toHaveCount(0)
  await window.getByTestId("right-sidebar-pin").click()
  await window.getByTestId("pin-menu-tab-routines").click({ timeout: 5_000 })
  await tab.click()
  await expect(panel.getByText("Enabled in alpha", { exact: true })).toBeVisible()
  await expect(panel.getByText("Previously run in alpha", { exact: true })).toBeVisible()
  await expect(panel.getByText("Past runs", { exact: true })).toBeVisible()
  expect(destination.map((routine) => routine.id)).not.toContain(previous.id)
  await expect(panel.getByText("Disabled and unused in alpha", { exact: true })).toHaveCount(0)
  await expect(panel.getByText("Enabled in beta", { exact: true })).toHaveCount(0)
  await tab.hover()
  await window.getByTestId("panel-tab-close-routines").click()
  await expect(tab).toHaveCount(0)

  await window.getByTestId("nav-automations").click()
  const row = window.getByTestId("automation-row").filter({ hasText: previous.name })
  await row.getByTestId("toggle-runs").click()
  await expect(row.getByTestId("run-item")).toContainText("alpha-routines")
})

test("right tabs reveal close controls on hover or keyboard focus and pin Code diffs beside other tabs", async () => {
  const project = join(dataDir, "right-tabs")
  await initRepo(project)
  await writeFile(join(project, "new.txt"), "New file\n")
  const page = await launch(project)
  await openProject(page, "right-tabs")
  const sidebar = page.getByTestId("right-sidebar")
  const files = sidebar.getByTestId("panel-tab-files")
  const closeFiles = sidebar.getByTestId("panel-tab-close-files")
  await sidebar.getByTestId("panel-tab-summary").hover()
  await expect(sidebar.getByTestId("panel-tab-close-summary")).toHaveCount(0)
  await expect(closeFiles).toHaveCSS("opacity", "0")
  await files.hover()
  await expect(closeFiles).toHaveCSS("opacity", "1")
  await sidebar.getByTestId("right-sidebar-pin").hover()
  await expect(closeFiles).toHaveCSS("opacity", "0")
  // Tab opens Decisions mode. Shift+Tab moves focus back from the next tab.
  await sidebar.getByTestId("panel-tab-todos").focus()
  await page.keyboard.press("Shift+Tab")
  await expect(closeFiles).toBeFocused()
  await expect(closeFiles).toHaveCSS("opacity", "1")
  await page.keyboard.press("Enter")
  await expect(files).toHaveCount(0)

  await sidebar.getByTestId("right-sidebar-pin").click()
  const menu = sidebar.getByTestId("pin-menu")
  await expect(menu.getByText("View options")).toHaveCount(0)
  await expect(menu.getByText("Skills", { exact: true })).toHaveCount(0)
  const diffs = menu
    .getByRole("menu", { name: "Tabs" })
    .getByRole("menuitemcheckbox", { name: "Code diffs" })
  await expect(diffs).toHaveAttribute("aria-checked", "false")
  await diffs.click()
  await expect(diffs).toHaveAttribute("aria-checked", "true")
  await page.keyboard.press("Escape")
  const tab = sidebar.getByRole("tab", { name: "Code diffs" })
  await tab.click()
  await expect(sidebar.getByTestId("panel-changes")).toContainText("new.txt")
  await tab.hover()
  await sidebar.getByTestId("panel-tab-close-changes").click()
  await expect(tab).toHaveCount(0)
  await sidebar.getByTestId("right-sidebar-pin").click()
  await expect(diffs).toHaveAttribute("aria-checked", "false")
})

test("Zotero is optional, can be reordered and reopens from the project palette", async () => {
  const project = join(dataDir, "references")
  await initRepo(project)
  const page = await launch(project)
  await openProject(page, "references")
  const tab = page.getByTestId("panel-tab-zotero")
  await expect(tab).toHaveCount(0)
  await page.getByTestId("right-sidebar-pin").click()
  const choice = page.getByTestId("pin-menu-tab-zotero")
  await expect(choice).toHaveAttribute("aria-checked", "false")
  await choice.click()
  await tab.click()
  const connect = page.getByTestId("panel-zotero").getByTestId("project-zotero-connect")
  await expect(connect).toBeVisible()
  await tab.press("Alt+ArrowLeft")
  await expect
    .poll(() => tabOrder(page))
    .toEqual(["summary", "files", "todos", "experiments", "zotero", "artefacts"])
  await tab.hover()
  await page.getByTestId("panel-tab-close-zotero").click()
  await expect(tab).toHaveCount(0)
  await page.keyboard.press("ControlOrMeta+p")
  await page.getByText("Switch to Zotero panel", { exact: true }).click({ timeout: 5000 })
  await expect(connect).toBeVisible()
})

test("Artefacts shows compact image and PDF thumbnails, remembers large previews and refreshes", async () => {
  const project = join(dataDir, "gallery")
  await initRepo(project)
  const plot =
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="100"><circle cx="40" cy="40" r="20"/></svg>'
  await writeFile(join(project, "plot.svg"), plot)
  await writeFile(join(project, "report.pdf"), onePagePdf("Report"))
  const page = await launch(project)
  await openProject(page, "gallery")
  await page.getByTestId("panel-tab-artefacts").click()
  const panel = page.getByTestId("panel-artefacts")
  const thumbnail = (file: string) => panel.getByRole("button", { name: file }).locator("img")
  const width = () => thumbnail("plot.svg").evaluate((img) => img.getBoundingClientRect().width)
  await expect(thumbnail("plot.svg")).toBeVisible()
  await expect.poll(width).toBeLessThan(90)
  await expect(thumbnail("report.pdf")).toHaveJSProperty("complete", true)
  await expect
    .poll(() => thumbnail("report.pdf").evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0)
  await panel.getByRole("button", { name: "Large thumbnails" }).click()
  await expect.poll(width).toBeGreaterThan(140)
  await page.getByTestId("panel-tab-summary").click()
  await page.getByTestId("panel-tab-artefacts").click()
  await expect.poll(width).toBeGreaterThan(140)
  await panel.getByRole("button", { name: "Compact thumbnails" }).click()
  await expect.poll(width).toBeLessThan(90)
  await writeFile(
    join(project, "new.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  )
  await expect(thumbnail("new.png")).toBeVisible({ timeout: 20_000 })
})

for (const git of [false, true]) {
  test(`pin empty Code diffs in a ${git ? "clean repository" : "plain folder"}`, async () => {
    const project = join(dataDir, "empty-diffs")
    if (git) await initRepo(project)
    else await mkdir(project)
    const page = await launch(project)
    await openProject(page, "empty-diffs")
    const sidebar = page.getByTestId("right-sidebar")
    await sidebar.getByTestId("right-sidebar-pin").click()
    const toggle = sidebar.getByRole("menuitemcheckbox", { name: "Code diffs" })
    await expect(toggle).toBeEnabled()
    await toggle.click()
    await page.keyboard.press("Escape")
    await sidebar.getByRole("tab", { name: "Code diffs" }).click()
    await expect(sidebar.getByTestId("changes-empty")).toHaveText("No code diffs")
  })
}
