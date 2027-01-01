import { execFile } from "node:child_process"
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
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
import { connectServer, installChatHooks } from "./fixtures/serverClient"

/**
 * Whole-app E2E for the Dashboard and waiting-agent shortcuts. It launches the real
 * build in test mode with one opened project and uses the deterministic "Test
 * Waiting" agent (a local Node one-liner that prints a permission prompt and stays
 * alive), never a real agent CLI. The activity monitor classifies that prompt as
 * waiting for input, so ⌥Tab has a real waiting agent to go to.
 */
const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const STAND_IN_SCRIPT = join(HERE, "fixtures", "chatStandIn.cjs")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

let app: ElectronApplication
let dataDir: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-agent-shortcuts-"))
  const repo = join(dataDir, "repo")
  await execFileAsync("git", ["init", "-b", "main", repo])
  await writeFile(join(repo, "RESEARCH.md"), "# Fixture\n\nbody\n")
  await execFileAsync("git", ["-C", repo, "add", "."])
  await execFileAsync("git", [
    "-C",
    repo,
    "-c",
    "user.email=test@pi-lab.local",
    "-c",
    "user.name=PI Lab Test",
    "commit",
    "-m",
    "initial",
  ])
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repo,
      CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
    },
  })
  // Pin Claude Code to the stand-in, so "New agent" never starts the real CLI.
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const standIn = join(dataDir, "stand-in")
  await writeFile(
    standIn,
    `#!/bin/sh\nexec '${process.execPath}' '${STAND_IN_SCRIPT}' claude "$@"\n`,
  )
  await chmod(standIn, 0o755)
  const pinned = connectServer(dataDir)
  await installChatHooks(pinned.client, dataDir, "claude-code")
  await pinned.client.settings.updateAgents.mutate({
    executableOverrides: { "claude-code": standIn },
  })
  pinned.close()
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

/** Open the project view from the sidebar. */
async function openProject(window: Page): Promise<void> {
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
}

/** Move focus off any terminal, editor or field so Escape is free. */
async function blurFocus(window: Page): Promise<void> {
  await window.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
}

test("⌥Tab opens the agent waiting for input, from the Dashboard", async () => {
  test.setTimeout(90_000)
  const window = await app.firstWindow()
  await openProject(window)
  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()
  const chooser = window.getByTestId("new-agent-dialog")
  await chooser.locator("label", { hasText: "Test Waiting" }).click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(window.getByTestId("terminal")).toContainText("Do you want to proceed?")
  const agentTerminal = window.locator('[data-testid="terminal"][data-input-kind="agent"]')
  const sessionId = await agentTerminal.getAttribute("data-session-id")
  expect(sessionId).toBeTruthy()
  // The sidebar marker turns to "waiting" once the monitor confirms the agent is waiting.
  await expect(window.getByTestId("project-agent-status")).toHaveAttribute(
    "data-status",
    "waiting",
    { timeout: 30_000 },
  )

  // Open a plain terminal so the agent tab is no longer the active one.
  await window.getByTestId("central-new-terminal").click()
  await expect(window.locator('[data-testid="central-tab"][data-active="true"]')).toHaveAttribute(
    "data-tab-kind",
    "terminal",
  )

  await window.getByTestId("nav-dashboard").click()
  await expect(window.getByTestId("dashboard")).toBeVisible()
  await window.keyboard.press("Alt+Tab")

  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  await expect(window.locator('[data-testid="central-tab"][data-active="true"]')).toHaveAttribute(
    "data-tab-kind",
    "agent",
  )
  await expect(
    window.locator(`[data-testid="terminal"][data-session-id="${sessionId}"]`),
  ).toBeVisible()
})

test("the footer highlights a waiting agent and opens Action needed", async () => {
  test.setTimeout(90_000)
  const window = await app.firstWindow()
  await openProject(window)
  const bar = window.getByTestId("window-status-bar")
  await expect(bar).toBeVisible()
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-appearance").click()
  const accentOption = window.getByTestId("settings-app-accent-ember")
  await accentOption.click()
  await expect(accentOption).toHaveAttribute("aria-pressed", "true")
  await window.getByTestId("settings-back").click()
  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()
  const chooser = window.getByTestId("new-agent-dialog")
  await chooser.locator("label", { hasText: "Test Waiting" }).click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(window.getByTestId("terminal")).toContainText("Do you want to proceed?")
  const waiting = bar.getByTestId("status-bar-needs-action")
  const running = bar.getByTestId("status-bar-agents")
  await expect(waiting).toHaveText("1 agent needs your attention", { timeout: 30_000 })
  await expect(running).toHaveText("1 agent")
  const actionBox = await waiting.boundingBox()
  const agentsBox = await running.boundingBox()
  if (!actionBox || !agentsBox) throw new Error("Missing agent counts")
  const gap = agentsBox.x - actionBox.x - actionBox.width
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThanOrEqual(8)
  await running.click()
  const graph = window.getByTestId("agent-graph")
  await expect(graph.getByRole("button", { name: /test[- ]waiting.*Waiting/i })).toBeAttached()
  await running.click()
  await expect(graph).toBeHidden()
  await expect(window.getByTestId("project-view")).toBeVisible()

  const accent = await waiting.evaluate((node) => {
    const swatch = document.createElement("span")
    swatch.style.color = "var(--panel-title)"
    node.append(swatch)
    const expected = getComputedStyle(swatch).color
    swatch.remove()
    return { actual: getComputedStyle(node).color, expected }
  })
  expect(accent.actual).toBe(accent.expected)

  await waiting.click()
  await expect(window).toHaveURL(/\/attention(?:[?#]|$)/)
})

test("⌥Tab with no waiting agent shows a notice and stays on the Dashboard", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("dashboard")).toBeVisible()
  await window.keyboard.press("Alt+Tab")
  const notice = window.locator("[data-window-alerts]").getByTestId("agent-shortcut-notice")
  await expect(notice).toHaveText("No agent is waiting for input")
  await expect(notice.getByTestId("notice-countdown")).toHaveCSS("animation-duration", "4s")
  await expect(window.getByTestId("dashboard")).toBeVisible()
})

test("⌘Escape opens the Dashboard from a project view and the Library, but not from the editor", async () => {
  const window = await app.firstWindow()
  await openProject(window)

  // Focus inside the CodeMirror editor keeps the key.
  await window.getByTestId("panel-tab-files").click()
  await window.getByTestId("file-tree-file").filter({ hasText: "RESEARCH.md" }).click()
  const editor = window.getByTestId("editor-buffer").locator(".cm-content")
  await editor.click()
  await expect(editor).toBeFocused()
  await window.keyboard.press("ControlOrMeta+Escape")
  await expect(window.getByTestId("project-view")).toBeVisible()
  await expect(window.getByTestId("dashboard")).toHaveCount(0)

  await blurFocus(window)
  await window.keyboard.press("ControlOrMeta+Escape")
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })

  // Plain Escape does nothing on the Library page, so this checks the shortcut itself.
  await window.getByRole("link", { name: "Library" }).click()
  await expect(window.getByTestId("dashboard")).toHaveCount(0)
  await blurFocus(window)
  await window.keyboard.press("ControlOrMeta+Escape")
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
})

test("⌘T in the project view does what the New agent button does", async () => {
  const window = await app.firstWindow()
  await openProject(window)
  await blurFocus(window)
  // The shortcut listener comes with the central panel, which renders after the project view.
  await expect(window.getByTestId("launcher-terminal")).toBeVisible()
  await window.keyboard.press("ControlOrMeta+t")
  await expect(window.getByTestId("new-agent-dialog")).toBeVisible({
    timeout: 30_000,
  })
  await expect(window.locator('[data-testid="central-tab"][data-tab-kind="terminal"]')).toHaveCount(
    0,
  )
})

test("⌘T opens a plain terminal when Settings > Shortcuts chooses Terminal", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-shortcuts").click()
  await expect(window.getByTestId("shortcut-new-session")).toHaveText("⌘T")
  await window.getByTestId("settings-new-session-kind").selectOption("terminal")
  await window.getByTestId("settings-back").click()
  await openProject(window)

  await blurFocus(window)
  // The shortcut listener comes with the central panel, which renders after the project view.
  await expect(window.getByTestId("launcher-terminal")).toBeVisible()
  await window.keyboard.press("ControlOrMeta+t")
  await expect(window.locator('[data-testid="central-tab"][data-tab-kind="terminal"]')).toHaveCount(
    1,
    { timeout: 30_000 },
  )
  await expect(window.locator('[data-testid="terminal"][data-input-kind="terminal"]')).toBeVisible()

  // A second ⌘T from inside the focused terminal opens another one (macOS: Cmd is not
  // a shell key; elsewhere Ctrl+T stays with the shell).
  if (process.platform === "darwin") {
    await window.locator(".xterm").first().click()
    await window.keyboard.press("Meta+t")
    await expect(
      window.locator('[data-testid="central-tab"][data-tab-kind="terminal"]'),
    ).toHaveCount(2, { timeout: 30_000 })
  }
})

test("⌘T in Tasks asks for a project, then opens the new session in Project view", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })

  await blurFocus(window)
  await window.keyboard.press("ControlOrMeta+t")
  await expect(window.getByText("Pick a project to open a session")).toBeVisible()

  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("listbox", { name: "Project filter" }).getByRole("option").nth(1).click()
  // Tasks opens with the right panel collapsed.
  await window.getByTestId("science-sessions-expand").click()
  await expect(window.getByTestId("right-sidebar")).toBeVisible()
  await expect(window.getByTestId("panel-tab-sessions")).toHaveCount(0)
  await blurFocus(window)
  await window.keyboard.press("ControlOrMeta+t")
  await expect(window.getByTestId("science-tasks")).toBeHidden({ timeout: 30_000 })
  await expect(window.getByTestId("new-agent-dialog")).toBeVisible({ timeout: 30_000 })
})

test("⌘T in Analysis opens a terminal in the Project view", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-shortcuts").click()
  await window.getByTestId("settings-new-session-kind").selectOption("terminal")
  await window.getByTestId("settings-back").click()

  await window.locator('[data-testid="science-nav-item"][data-science-tab="analysis"]').click()
  await expect(window.getByTestId("science-analysis")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("analysis-project-select")).toBeVisible({ timeout: 30_000 })
  // Analysis has no right side panel of its own.
  await expect(window.getByTestId("science-sessions")).toHaveCount(0)

  await blurFocus(window)
  await window.keyboard.press("ControlOrMeta+t")
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  await expect(window.locator('[data-testid="central-tab"][data-tab-kind="terminal"]')).toHaveCount(
    1,
  )
  await expect(
    window.locator('[data-testid="terminal"][data-input-kind="terminal"]'),
  ).toHaveAttribute("data-session-id", /.+/, { timeout: 30_000 })
})

test("an agent started from Analysis opens as a Project view tab, from its row and from ⌥Tab", async () => {
  test.setTimeout(120_000)
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  // An agent Analysis started, running with no tab open.
  const server = connectServer(dataDir)
  const project = (await server.client.projects.list.query())[0]
  if (!project) throw new Error("No project")
  const { sessionId } = await server.client.sessions.start.mutate({
    projectId: project.id,
    agentId: "test-waiting",
    workspaceMode: "main",
    origin: "analysis",
  })
  server.close()
  const agentTerminal = window.locator(`[data-testid="terminal"][data-session-id="${sessionId}"]`)

  await window.getByTestId("project-item").click()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  const row = window
    .getByTestId("project-agents-box")
    .locator('[data-testid="project-agent-row"][data-origin="analysis"]')
  await expect(row).toContainText("Test Waiting", { timeout: 30_000 })
  await expect(agentTerminal).toHaveCount(0)

  // Clicking the row opens the agent's tab here.
  await row.click()
  await expect(agentTerminal).toContainText("Do you want to proceed?", { timeout: 30_000 })
  await expect(window.getByTestId("project-view")).toBeVisible()
  await expect(window.locator('[data-testid="central-tab"][data-active="true"]')).toHaveAttribute(
    "data-tab-kind",
    "agent",
  )
  await expect(window.getByTestId("central-tab")).toHaveCount(1)

  // ⌥Tab from the Dashboard opens the waiting agent in the Project view too.
  await expect(window.getByTestId("project-agent-status")).toHaveAttribute(
    "data-status",
    "waiting",
    { timeout: 30_000 },
  )
  await window.getByTestId("nav-dashboard").click()
  await expect(window.getByTestId("dashboard")).toBeVisible()
  await window.keyboard.press("Alt+Tab")
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  await expect(agentTerminal).toBeVisible()
  await expect(window.getByTestId("central-tab")).toHaveCount(1)
})

test("tabs saved by the former Analysis panel open in the Project view with their running terminal", async () => {
  test.setTimeout(120_000)
  const window = await app.firstWindow()
  await openProject(window)
  await window.getByTestId("central-new-terminal").click()
  const terminal = window.locator('[data-testid="terminal"][data-input-kind="terminal"]')
  await expect(terminal).toHaveAttribute("data-session-id", /.+/, { timeout: 30_000 })
  const sessionId = await terminal.getAttribute("data-session-id")
  await terminal.locator("textarea").focus()
  await window.keyboard.type("MARK=still-running")
  await window.keyboard.press("Enter")

  // Save the tab the way earlier versions saved Analysis tabs, with none in the Project view.
  await window.getByTestId("nav-dashboard").click()
  await expect(window.getByTestId("dashboard")).toBeVisible()
  const saved = await window.evaluate(() => {
    const prefix = "pi-lab.projectWorkspace.v2."
    const key = Object.keys(localStorage).find((item) => item.startsWith(prefix))
    if (!key) throw new Error("No saved project tabs")
    const state = JSON.parse(localStorage.getItem(key) ?? "")
    const analysisKey = `${prefix}analysis:${key.slice(prefix.length)}`
    localStorage.setItem(analysisKey, JSON.stringify(state))
    localStorage.setItem(
      key,
      JSON.stringify({ ...state, sessions: [], active: null, layout: null }),
    )
    return analysisKey
  })
  await window.reload()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })

  await openProject(window)
  await expect(terminal).toHaveAttribute("data-session-id", sessionId ?? "", { timeout: 30_000 })
  await terminal.locator("textarea").focus()
  await window.keyboard.type('echo "[$MARK]"')
  await window.keyboard.press("Enter")
  await expect(terminal).toContainText("[still-running]", { timeout: 30_000 })
  await expect(window.getByTestId("central-tab")).toHaveCount(1)
  expect(await window.evaluate((key) => localStorage.getItem(key), saved)).toBeNull()
})

test("Project Agents lists external PTY stand-ins once and drops them on exit", async () => {
  test.skip(process.platform !== "darwin" && process.platform !== "linux", "Unix PTYs")
  test.setTimeout(60_000)
  const pty = createRequire(join(DESKTOP_DIR, "package.json"))(
    "node-pty",
  ) as typeof import("node-pty")
  const cwd = join(dataDir, "repo")
  const sessions = join(dataDir, "claude-config", "sessions")
  await mkdir(sessions, { recursive: true })
  // Use real process names and terminals without invoking a model or reading user sessions.
  const claude = join(dataDir, "claude")
  const codex = join(dataDir, "codex")
  for (const path of [claude, codex]) {
    await copyFile("/bin/sleep", path)
    if (process.platform === "darwin") await execFileAsync("codesign", ["-fs", "-", path])
  }
  const server = connectServer(dataDir)
  const terminals: ReturnType<typeof pty.spawn>[] = []
  const exits: Promise<void>[] = []
  function start(path: string): number {
    const terminal = pty.spawn(path, ["90"], { cwd })
    terminals.push(terminal)
    exits.push(
      new Promise<void>((resolve) => {
        terminal.onExit(() => resolve())
      }),
    )
    return terminal.pid
  }
  const window = await app.firstWindow()
  // Keep the one-second refresh active when another app covers the test window.
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.setBackgroundThrottling(false)
  })
  const external = window.locator('[data-testid="project-agent-row"][data-origin="external"]')
  try {
    const managed = join(dataDir, "managed")
    await writeFile(managed, `#!/bin/sh\nexec '${codex}' 90\n`, { mode: 0o755 })
    await server.client.settings.updateAgents.mutate({ executableOverrides: { codex: managed } })
    const [project] = await server.client.projects.list.query()
    if (!project) throw new Error("Missing fixture project")
    await server.client.sessions.start.mutate({
      projectId: project.id,
      agentId: "codex",
      origin: "analysis",
      workspaceMode: "main",
    })
    start(codex)
    for (const [entrypoint, status] of [
      ["cli", "busy"],
      ["claude-desktop", "idle"],
    ]) {
      const pid = start(claude)
      await writeFile(
        join(sessions, `${pid}.json`),
        JSON.stringify({
          pid,
          sessionId: String(pid),
          cwd,
          kind: "interactive",
          entrypoint,
          status,
        }),
      )
    }
    await openProject(window)
    await expect(
      window.locator('[data-testid="project-agent-row"][data-origin="analysis"]'),
    ).toContainText("Codex")
    await expect(external).toHaveCount(3, { timeout: 12_000 })
    await expect(external.filter({ hasText: "Claude Code" })).toContainText("busy")
    await expect(external.filter({ hasText: "Claude Desktop" })).toContainText("idle")
    await expect(external.filter({ hasText: "Codex" })).toContainText("running")
    await expect(external.getByRole("button")).toHaveCount(0)
  } finally {
    for (const terminal of terminals) terminal.kill("SIGTERM")
    await Promise.all(exits)
    server.close()
  }
  // The Claude files remain on disk, and the managed Codex is still alive.
  await expect(external).toHaveCount(0, { timeout: 12_000 })
  await expect(
    window.locator('[data-testid="project-agent-row"][data-origin="analysis"]'),
  ).toContainText("Codex")
})

test("project hover shows a waiting agent and its request time and follows Dashboard settings", async () => {
  test.setTimeout(90_000)
  const window = await app.firstWindow()
  await openProject(window)
  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()
  const chooser = window.getByTestId("new-agent-dialog")
  await chooser.locator("label", { hasText: "Test Waiting" }).click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(window.getByTestId("terminal")).toContainText("Do you want to proceed?")
  await expect(window.getByTestId("project-agent-status")).toHaveAttribute(
    "data-status",
    "waiting",
    { timeout: 30_000 },
  )

  await window.getByTestId("nav-dashboard").click()
  const tooltip = window.getByTestId("project-hover-summary")
  const card = window.getByTestId("project-card")
  // A Dashboard card opens no summary box.
  await card.hover()
  await window.waitForTimeout(1_000)
  await expect(tooltip).toHaveCount(0)
  await window.getByTestId("project-item").hover()
  await expect(tooltip).toContainText("Test Waiting")
  await expect(tooltip.locator("time")).toHaveAttribute("datetime", /^\d{4}-/)
  await expect(tooltip).toContainText("/repo")
  await tooltip.hover()
  await expect(tooltip).toContainText("Test Waiting")
  await window.keyboard.press("Escape")
  await expect(tooltip).toHaveCount(0)

  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-dashboard").click()
  const attentionSetting = window.getByTestId("settings-project-hover-attention")
  await expect(attentionSetting).toHaveAttribute("aria-checked", "true")
  await attentionSetting.click()
  await expect(attentionSetting).toHaveAttribute("aria-checked", "false")
  await window.getByTestId("settings-back").click()
  await expect(window.getByTestId("dashboard")).toBeVisible()
  await window.getByTestId("project-item").hover()
  await expect(tooltip).toContainText("No project summary yet")
  await expect(tooltip).not.toContainText("Test Waiting")
})
