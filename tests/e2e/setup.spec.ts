import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

let app: ElectronApplication | null = null
let dataDir = ""

async function launch(): Promise<ElectronApplication> {
  return electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_FIRST_RUN: "1",
      CODEX_HOME: join(dataDir, "codex"),
      CLAUDE_CONFIG_DIR: join(dataDir, "claude"),
      // Windows do not take focus on the developer's screen.
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
    },
  })
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-setup-"))
  app = await launch()
})

test.afterEach(async () => {
  await app?.close()
  app = null
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("install PI Lab hooks in setup and remove them in Settings", async () => {
  if (!app) throw new Error("Electron app did not launch")
  const window = await app.firstWindow()
  await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
  const rows = [
    [window.getByTestId("managed-hooks-codex"), join(dataDir, "codex", "hooks.json")],
    [window.getByTestId("managed-hooks-claude-code"), join(dataDir, "claude", "settings.json")],
  ] as const
  for (const [row, file] of rows) {
    await expect(row).toContainText(file)
    await row.getByRole("button", { name: "Install hooks" }).click()
    await expect(row).toContainText("Remove hooks")
  }
  await window.getByTestId("first-run-setup-finish").click()
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-agents").click()
  for (const [row, file] of rows) {
    await expect(row).toContainText(file)
    await row.getByRole("button", { name: "Remove hooks" }).click()
    await expect(row).toContainText("Install hooks")
  }
})

test("first launch finishes, stays complete after restart, and can reopen manually", async () => {
  if (!app) throw new Error("Electron app did not launch")
  let window = await app.firstWindow()

  await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
  if (process.platform === "darwin") {
    const titleLeft = await window
      .getByRole("heading", { name: "Set up PI Lab" })
      .evaluate((heading) => heading.getBoundingClientRect().left)
    expect(titleLeft).toBeGreaterThanOrEqual(96)
  }
  await expect(window.getByTestId("dashboard")).toHaveCount(0)
  await window.getByRole("button", { name: "Finish setup" }).click()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })

  await app.close()
  app = await launch()
  window = await app.firstWindow()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("first-run-setup")).toHaveCount(0)

  await window.keyboard.press("ControlOrMeta+p")
  await window.getByTestId("command-palette-input").fill("Run first-launch setup")
  const command = window.locator('[data-command-id="open-first-run-setup"]')
  await expect(command).toBeVisible()
  await command.click()
  await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
})

test("first-run setup window fits the wizard content and is restored after Finish", async () => {
  if (!app) throw new Error("Electron app did not launch")
  const window = await app.firstWindow()

  await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByText("Checking your local environment…")).toHaveCount(0, {
    timeout: 30_000,
  })
  const finish = window.getByTestId("first-run-setup-finish")
  await expect(finish).toBeInViewport({ ratio: 1 })
  // The window follows the content: narrow, and little blank space under the buttons.
  await expect.poll(async () => window.evaluate(() => innerWidth), { timeout: 10_000 }).toBe(614)
  const gap = await finish.evaluate(
    (element) => innerHeight - element.getBoundingClientRect().bottom,
  )
  expect(gap).toBeLessThanOrEqual(40)
  const scroll = window.getByTestId("first-run-setup-scroll")
  await expect
    .poll(() => scroll.evaluate((element) => element.scrollHeight - element.clientHeight))
    .toBeLessThanOrEqual(0)
  await window.screenshot({ path: resolve(".cache", "screens", "setup-wizard.png") })

  await finish.click()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await expect
    .poll(async () => window.evaluate(() => innerWidth), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(1270)
  expect(await window.evaluate(() => innerHeight)).toBeGreaterThanOrEqual(760)
})

test("Support remote machines is absent from setup and on by default in Settings", async () => {
  if (!app) throw new Error("Electron app did not launch")
  const window = await app.firstWindow()

  await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
  await expect(
    window.getByRole("switch", { name: /Multi-machine|Support remote machines/ }),
  ).toHaveCount(0)
  await window.getByTestId("first-run-setup-finish").click()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-machines").click()
  await expect(window.getByRole("switch", { name: "Support remote machines" })).toBeChecked()
  await expect(window.getByTestId("settings-add-machine")).toBeVisible()
})

test("first-launch setup is skippable", async () => {
  if (!app) throw new Error("Electron app did not launch")
  const window = await app.firstWindow()

  await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
  await window.getByRole("button", { name: "Skip setup" }).first().click()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("first-run-setup")).toHaveCount(0)
  await expect(window.getByTestId("setup-finished-notice")).toHaveCount(0)
})

test("language selection persists through setup and can change in Settings", async () => {
  if (!app) throw new Error("Electron app did not launch")
  const window = await app.firstWindow()
  await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
  await window.getByLabel("Language").selectOption("es")
  await expect(window.getByRole("heading", { name: "Configurar PI Lab" })).toBeVisible()
  await window.getByRole("button", { name: "Finalizar configuración" }).click()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })

  await window.keyboard.press("ControlOrMeta+p")
  await window.getByTestId("command-palette-input").fill("Ir a Biblioteca")
  await expect(window.locator('[data-command-id="nav-library"]')).toBeVisible()
  await window.keyboard.press("Escape")

  await window.locator('[data-science-tab="tasks"]').click()
  await expect(window.getByRole("heading", { name: "Tareas" })).toBeVisible()
  await expect(window.getByRole("button", { name: "Nueva tarea" })).toBeVisible()
  // Tasks opens on the Kanban board; the list view says when there are no tasks.
  await window.getByRole("button", { name: "Vista de lista" }).click()
  await expect(window.getByText("No se encontraron tareas")).toBeVisible()

  await window.keyboard.press("ControlOrMeta+Comma")
  await expect(window.getByTestId("settings-interface-language")).toHaveValue("es")
  await window.getByTestId("settings-interface-language").selectOption("ar")
  await expect(window.locator("html")).toHaveAttribute("dir", "rtl")
  await expect(window.getByText("السلوك العام للتطبيق.")).toBeVisible()

  await app.close()
  app = await launch()
  const reopened = await app.firstWindow()
  await expect(reopened.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await expect(reopened.locator("html")).toHaveAttribute("lang", "ar")
  const sidebar = await reopened.getByTestId("app-sidebar").boundingBox()
  const resizeHandle = await reopened.getByTestId("sidebar-edge-drag").boundingBox()
  const viewportWidth = await reopened.evaluate(() => window.innerWidth)
  expect(sidebar).not.toBeNull()
  expect(resizeHandle).not.toBeNull()
  expect(Math.abs((sidebar?.x ?? 0) + (sidebar?.width ?? 0) - viewportWidth)).toBeLessThan(4)
  expect(Math.abs((resizeHandle?.x ?? 0) - (sidebar?.x ?? 0))).toBeLessThan(4)
  await reopened.keyboard.press("ControlOrMeta+Comma")
  await expect(reopened.getByTestId("settings-interface-language")).toHaveValue("ar")
})

test("the wizard saves Chat as the default for new agents", async () => {
  if (!app) throw new Error("Electron app did not launch")
  const window = await app.firstWindow()
  await expect(window.getByTestId("setup-session-mode-terminal")).toBeChecked()
  await window.getByTestId("setup-session-mode-chat").check()
  await window.getByTestId("first-run-setup-finish").click()
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })

  await app.close()
  app = await launch()
  const reopened = await app.firstWindow()
  await expect(reopened.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await reopened.keyboard.press("ControlOrMeta+p")
  await reopened.getByTestId("command-palette-input").fill("Run first-launch setup")
  await reopened.locator('[data-command-id="open-first-run-setup"]').click()
  await expect(reopened.getByTestId("setup-session-mode-chat")).toBeChecked()
})

test("finishing setup tells the user they can run it again from Settings", async () => {
  if (!app) throw new Error("Electron app did not launch")
  const window = await app.firstWindow()

  await window.getByRole("button", { name: "Finish setup" }).click({ timeout: 30_000 })
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await expect(
    window.getByRole("status").filter({
      hasText: "You can run the setup wizard again at any time from Settings.",
    }),
  ).toBeVisible()
})

test("the Agents status tool opens agent Settings, where the wizard can be reopened", async () => {
  if (!app) throw new Error("Electron app did not launch")
  const window = await app.firstWindow()

  await window.getByRole("button", { name: "Finish setup" }).click({ timeout: 30_000 })
  await expect(window.getByTestId("dashboard")).toBeVisible({ timeout: 30_000 })
  await window.getByRole("button", { name: "Agents status" }).click()
  const panel = window.getByRole("dialog", { name: "Agents status" })
  const configure = panel.getByRole("button", { name: "Agents & worktrees" })
  await expect(configure).toBeVisible()
  await configure.click()
  await expect(panel).toHaveCount(0)
  const agents = window.getByTestId("settings-section-agents")
  await expect(agents.getByTestId("settings-default-agent")).toBeVisible()
  await agents.getByRole("button", { name: "Run setup again" }).click()
  await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
})

test("agent cards share one compact size, and the wizard fits in both looks and widths", async () => {
  test.skip(process.platform === "win32", "Stand-in CLIs are POSIX scripts")
  test.setTimeout(120_000)
  await app?.close()
  // Claude Code signed in, Gemini and OpenCode signed out, Codex failing its check, Pi and Oh My Pi missing.
  const bin = join(dataDir, "bin")
  const state = join(dataDir, "state")
  const zdot = join(dataDir, "zdot")
  for (const dir of [bin, state, zdot]) await mkdir(dir)
  for (const name of ["claude", "agy", "opencode"]) {
    await copyFile(join(HERE, "fixtures", "agentLoginStandIn.sh"), join(bin, name))
    await chmod(join(bin, name), 0o755)
  }
  await writeFile(join(bin, "codex"), "#!/bin/sh\necho unknown\n")
  await chmod(join(bin, "codex"), 0o755)
  await writeFile(join(state, "claude.signed-in"), "")
  // A key in the login shell gives Claude Code a warning.
  await writeFile(join(zdot, ".zshenv"), "export ANTHROPIC_API_KEY=fake-shell-anthropic\n")
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      SHELL: "/bin/zsh",
      ZDOTDIR: zdot,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_FIRST_RUN: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_STAND_IN_DIR: bin,
      CODEX_HOME: join(dataDir, "codex"),
      CLAUDE_CONFIG_DIR: join(dataDir, "claude"),
      STAND_IN_STATE: state,
    },
  })
  const window = await app.firstWindow()
  await expect(window.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
  const { client, close } = connectServer(dataDir)
  await client.settings.updateAgents.mutate({
    executableOverrides: {
      "claude-code": join(bin, "claude"),
      codex: join(bin, "codex"),
      gemini: join(bin, "agy"),
      opencode: join(bin, "opencode"),
      pi: join(bin, "missing-pi"),
      omp: join(bin, "missing-omp"),
    },
  })
  close()
  await window.reload()
  await expect(window.getByTestId("setup-import-claude-code")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("setup-shell-key-warning-claude-code-show")).toBeVisible({
    timeout: 30_000,
  })
  await expect(window.getByTestId("setup-error-show-codex")).toBeVisible()
  await expect(window.getByTestId("setup-sign-in-gemini")).toBeVisible()
  await expect(window.getByTestId("setup-sign-in-opencode")).toBeVisible()
  await expect(window.getByTestId("setup-install-show-pi")).toBeVisible()
  const cards = window.locator('[data-testid^="setup-agent-"]')
  await expect(cards).toHaveCount(6)
  await expect(
    window.locator('[data-testid^="setup-auth-"][data-testid$="-shell-key"]'),
  ).toHaveCount(0)

  const resize = (width: number, height: number) =>
    app?.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]?.setContentSize(w, h),
      [width, height] as const,
    )
  /** Text and controls that do not fit in their place, or reach past the wizard's edge. */
  const cutOff = () =>
    window.getByTestId("first-run-setup").evaluate((wizard) =>
      Array.from(wizard.querySelectorAll<HTMLElement>("*"))
        .filter((node) => {
          const clips = getComputedStyle(node).overflowX !== "visible"
          return (
            (clips && node.scrollWidth > node.clientWidth) ||
            node.getBoundingClientRect().right > innerWidth
          )
        })
        .map((node) => node.textContent),
    )
  for (const [width, height] of [
    [1280, 800],
    [614, 800],
    [560, 800],
  ] as const) {
    await resize(width, height)
    const heights = await cards.evaluateAll((all) =>
      all.map((card) => Math.round(card.getBoundingClientRect().height)),
    )
    expect(new Set(heights).size, `card heights at ${width}: ${heights.join(", ")}`).toBe(1)
    expect(heights[0]).toBeLessThanOrEqual(90)
    expect(await cutOff(), `cut off at ${width}`).toEqual([])
    for (const look of ["light", "dark"]) {
      await window.getByTestId(`setup-theme-${look}`).check()
      await expect(window.locator("html")).toHaveClass(look === "dark" ? /dark/ : /^(?!.*dark)/)
      await window.screenshot({
        path: resolve(".cache", "screens", `setup-wizard-${width}-${look}.png`),
        animations: "disabled",
      })
    }
  }
  // Every language fits at the window's own width, with Claude Code as the default and without one.
  await resize(614, 800)
  const language = window.locator("select").first()
  for (const code of ["es", "nb", "zh-CN", "ko", "ja", "ar", "en"]) {
    await language.selectOption(code)
    await expect(window.locator("html")).toHaveAttribute("lang", code)
    expect.soft(await cutOff(), code).toEqual([])
    await window
      .locator('[data-testid="setup-agent-claude-code"] [data-card-select]')
      .click({ position: { x: code === "ar" ? 200 : 20, y: 32 } })
    expect.soft(await cutOff(), `${code}, other default choice`).toEqual([])
  }
  // The choices take two rows, with the session mode beside the theme. The integrations take one.
  const sections = window.getByTestId("first-run-setup-scroll").locator("section")
  await expect(sections).toHaveCount(3)
  expect((await sections.nth(0).boundingBox())?.height).toBeLessThanOrEqual(100)
  expect((await sections.nth(2).boundingBox())?.height).toBeLessThanOrEqual(60)
  const theme = await sections.nth(0).getByRole("group", { name: "Theme" }).boundingBox()
  const mode = await sections
    .nth(0)
    .getByRole("group", { name: "Default session mode" })
    .boundingBox()
  expect(mode?.x).toBeGreaterThan((theme?.x ?? 0) + (theme?.width ?? 0))
  expect(Math.abs((mode?.y ?? 0) - (theme?.y ?? 0))).toBeLessThanOrEqual(4)
  // Import threads, Sign in and Install are small gray buttons.
  for (const id of ["import-claude-code", "sign-in-gemini", "install-show-pi"]) {
    const button = window.getByTestId(`setup-${id}`)
    await expect(button).toHaveCSS("height", "24px")
    await expect(button).toHaveCSS("font-size", "11px")
  }
})
