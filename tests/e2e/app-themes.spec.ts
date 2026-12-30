import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from "./fixtures/playwright"

/**
 * Theme accents in the real Electron build: picking an accent in Settings colors
 * the panel card borders and the panel titles, while Theme default keeps the
 * theme's quiet border and muted titles.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

const execFileAsync = promisify(execFile)

let app: ElectronApplication
let dataDir: string

async function initRepo(dir: string): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main", dir])
  const run = (args: string[]) => execFileAsync("git", ["-C", dir, ...args])
  await run(["config", "user.email", "test@pi-lab.local"])
  await run(["config", "user.name", "PI Lab Test"])
  await writeFile(join(dir, "README.md"), "# fixture\n")
  await run(["add", "."])
  await run(["commit", "-m", "initial"])
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-app-themes-"))
  const repoDir = join(dataDir, "repo")
  await initRepo(repoDir)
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
      PI_LAB_TEST_PICK_DIRECTORY: join(repoDir, "paper"),
    },
  })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

/** Pick a theme and an accent in Settings → Appearance and go back to the fixture project. */
async function pickAppearance(window: Page, themeId: string, accentId: string): Promise<void> {
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-appearance").click()
  for (const testId of [`settings-app-theme-${themeId}`, `settings-app-accent-${accentId}`]) {
    await window.getByTestId(testId).click()
    await expect(window.getByTestId(testId)).toHaveAttribute("aria-pressed", "true")
  }
  await window.getByTestId("settings-back").click()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
}

/** A CSS custom property of the root element, resolved to the `rgb(...)` form computed styles use. */
async function rootColor(window: Page, property: string): Promise<string> {
  return window.evaluate((name) => {
    const probe = document.createElement("span")
    probe.style.color = `var(${name})`
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }, property)
}

async function style(
  locator: Locator,
  property: "backgroundColor" | "borderTopColor" | "color",
): Promise<string> {
  return locator.evaluate((node, name) => getComputedStyle(node)[name], property)
}

test("Dark mode starts with Slate and keeps an explicit Classic choice", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-appearance").click()
  await window.getByTestId("settings-theme-mode").selectOption("dark")
  await expect(window.getByTestId("settings-app-theme-slate")).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  expect(await rootColor(window, "--background")).toBe("rgb(30, 30, 30)")
  const gallery = window.getByTestId("settings-app-themes")
  expect(
    await gallery
      .getByRole("button")
      .evaluateAll((items) => items.slice(0, 4).map((item) => item.getAttribute("aria-label"))),
  ).toEqual(["Slate", "Tokyo Night", "Graphite", "Catppuccin"])
  await gallery.getByRole("button", { name: "Classic", exact: true }).click()
  await expect.poll(async () => (await appearance(window)).savedTheme).toBe("default")
  await window.getByTestId("settings-back").click()
  await expect(window.getByTestId("app-ready")).toBeVisible()
  await window.reload()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  expect(await appearance(window)).toMatchObject({
    savedTheme: "default",
    savedMode: "dark",
    background: "",
  })
})

test("an accent colors the panel card borders and panel titles; Theme default does not", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })

  await pickAppearance(window, "nord", "ember")
  const panel = window.getByTestId("central-panel")
  const rightPanel = window.getByTestId("right-sidebar")
  await window.getByTestId("panel-tab-files").click()
  const filesTitle = window.getByTestId("file-tree-root")
  await expect(filesTitle).toBeVisible()

  const accent = await rootColor(window, "--panel-border")
  const quiet = await rootColor(window, "--border")
  expect(accent).not.toBe(quiet)
  expect(await style(panel, "borderTopColor")).toBe(accent)
  expect(await style(rightPanel, "borderTopColor")).toBe(accent)
  expect(await style(filesTitle, "color")).toBe(await rootColor(window, "--panel-title"))
  expect(await style(filesTitle, "color")).not.toBe(await rootColor(window, "--muted-foreground"))

  // Theme default leaves the accent tokens unset: Nord's quiet card border and muted titles.
  await pickAppearance(window, "nord", "default")
  await window.getByTestId("panel-tab-files").click()
  expect(await style(panel, "borderTopColor")).toBe(await rootColor(window, "--border"))
  expect(await style(filesTitle, "color")).toBe(await rootColor(window, "--muted-foreground"))
})

/** The saved theme, mode and accent, and the colors the app shows now. */
async function appearance(window: Page) {
  return window.evaluate(() => ({
    savedTheme: localStorage.getItem("pi-lab.appTheme"),
    savedMode: localStorage.getItem("pi-lab.theme"),
    // Each theme keeps its own accent; this is the saved theme's.
    savedAccent: localStorage.getItem(
      `pi-lab.appAccent.${localStorage.getItem("pi-lab.appTheme") ?? "default"}`,
    ),
    dark: document.documentElement.classList.contains("dark"),
    background: document.documentElement.style.getPropertyValue("--background"),
    panelBorder: document.documentElement.style.getPropertyValue("--panel-border"),
  }))
}

/** The palette backdrop's color: a dim at the top level, transparent while previewing. */
async function backdrop(window: Page): Promise<string> {
  return style(window.getByTestId("command-palette-dim"), "backgroundColor")
}

const highlightedItem = (window: Page) =>
  window.locator('[data-testid="command-palette-item"][data-highlighted="true"]')

async function openChooseTheme(window: Page): Promise<void> {
  await window.keyboard.press("ControlOrMeta+Shift+p")
  await expect(window.getByTestId("command-palette")).toBeVisible()
  expect(await backdrop(window)).not.toBe("rgba(0, 0, 0, 0)")
  await window.getByTestId("command-palette-input").fill("Choose theme")
  await expect(window.getByTestId("command-palette-item").first()).toHaveAttribute(
    "data-command-id",
    "settings-choose-theme",
  )
  await window.keyboard.press("Enter")
  // Every theme in both modes, under Light and Dark headers; the current one highlighted.
  await expect(window.getByTestId("command-palette-group")).toHaveText(["Light", "Dark"])
  await expect(highlightedItem(window)).toHaveAttribute("data-command-id", "nord:light")
  // No dim while previewing, so the app shows the theme's real colors.
  expect(await backdrop(window)).toBe("rgba(0, 0, 0, 0)")
}

test("palette finds UX themes by name and opens individual settings across sections", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const find = async (query: string) => {
    await window.keyboard.press("ControlOrMeta+Shift+p")
    await window.getByTestId("command-palette-input").fill(query)
  }
  await find("Cypress")
  await expect(highlightedItem(window)).toContainText("UX theme")
  await window.keyboard.press("Enter")
  await expect(highlightedItem(window)).toContainText("Cypress")
  await window.keyboard.press("Enter")
  await expect(window.locator('[data-ux-theme="cypress"]').first()).toBeVisible()
  await find("attachments folder")
  await window.keyboard.press("Enter")
  await expect(window.getByTestId("settings-nav-tasks")).toHaveAttribute("aria-current", "page")
  await find("local echo")
  await window.keyboard.press("Enter")
  await expect(window.getByTestId("settings-local-echo")).toBeVisible()
})

test("palette keeps the Quick Editor return target while changing Settings sections", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.evaluate(() => {
    location.hash = "/settings?section=quick-editor&returnTarget=fixture"
  })
  await expect(window.getByTestId("settings-nav-quick-editor")).toHaveAttribute(
    "aria-current",
    "page",
  )
  await window.keyboard.press("ControlOrMeta+Shift+p")
  const input = window.getByTestId("command-palette-input")
  await input.fill("local echo")
  await window.keyboard.press("Enter")
  await expect(window.getByTestId("settings-local-echo")).toBeVisible()
  await expect(window).toHaveURL(/returnTarget=fixture/)
  await window.keyboard.press("ControlOrMeta+Shift+p")
  for (const [label, command] of [
    ["New session opens", "settings-open-shortcuts"],
    ["Your own checklist lines", "settings-open-tasks"],
    ["Keep running after window closes", "settings-keep-running-after-close"],
    ["Show Files panel", "settings-open-project-view"],
    ["Experimental v2 features", "settings-experimental-v2"],
  ] as const) {
    await input.fill(label)
    await expect(window.locator(`[data-command-id="${command}"]`)).toBeVisible()
  }
})

test("palette Choose theme previews themes in each mode with their own accent, Escape restores, Enter saves", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  await pickAppearance(window, "nord", "ember")
  const before = await appearance(window)
  expect(before).toMatchObject({
    savedTheme: "nord",
    savedMode: "light",
    savedAccent: "ember",
    dark: false,
  })
  expect(before.panelBorder).not.toBe("")

  await openChooseTheme(window)
  await window.mouse.move(15, 150)
  const dim = window.getByTestId("command-palette-dim")
  await expect(dim).toHaveCSS("background-image", "none")
  await window.keyboard.press("ArrowDown")
  await window.keyboard.press("ArrowDown")
  await expect.poll(async () => (await appearance(window)).background).not.toBe(before.background)
  // Previewed with that theme's own accent (none saved), and nothing saved yet.
  expect(await appearance(window)).toMatchObject({
    savedTheme: "nord",
    savedAccent: "ember",
    panelBorder: "",
  })
  await window.keyboard.press("Escape")
  await expect(window.getByTestId("command-palette")).toHaveCount(0)
  await expect.poll(() => appearance(window)).toEqual(before)

  // Nord under Dark previews dark mode without saving it; Enter saves theme and mode and
  // keeps Nord's accent.
  await openChooseTheme(window)
  await window.getByTestId("command-palette-input").fill("Nord")
  await window.keyboard.press("ArrowDown")
  await expect(highlightedItem(window)).toHaveAttribute("data-command-id", "nord:dark")
  await expect.poll(async () => (await appearance(window)).dark).toBe(true)
  expect((await appearance(window)).savedMode).toBe("light")
  await window.keyboard.press("Enter")
  await expect(window.getByTestId("command-palette")).toHaveCount(0)
  await expect
    .poll(async () => {
      const { savedTheme, savedMode, savedAccent, dark, panelBorder } = await appearance(window)
      return { savedTheme, savedMode, savedAccent, dark, panelBorder }
    })
    .toEqual({
      savedTheme: "nord",
      savedMode: "dark",
      savedAccent: "ember",
      dark: true,
      panelBorder: "#ff9a4d",
    })
})

test("palette lists one command per setting and switches Light and Dark mode directly", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const input = window.getByTestId("command-palette-input")
  const labels = () => window.getByTestId("command-palette-item").allTextContents()
  await window.keyboard.press("ControlOrMeta+Shift+p")
  await input.fill("them")
  expect((await labels()).some((label) => label.startsWith("Set "))).toBe(false)
  expect(await labels()).toEqual(expect.arrayContaining(["Choose theme", "Change editor theme"]))
  expect(await labels()).not.toContain("Change theme mode")

  // In Light mode only the switch to Dark is offered, and it applies at once.
  await input.fill("mode")
  expect(await labels()).toContain("Switch to Dark mode")
  expect(await labels()).not.toContain("Switch to Light mode")
  await window.locator('[data-command-id="settings-switch-dark-mode"]').click()
  await expect(window.getByTestId("command-palette")).toHaveCount(0)
  await expect.poll(async () => (await appearance(window)).savedMode).toBe("dark")
  expect((await appearance(window)).dark).toBe(true)

  // A command just used is listed first as recently used when the palette reopens.
  await window.keyboard.press("ControlOrMeta+Shift+p")
  await input.fill("Choose theme")
  await window.keyboard.press("Enter")
  await window.keyboard.press("Escape")
  await window.keyboard.press("ControlOrMeta+Shift+p")
  const top = window.getByTestId("command-palette-item").first()
  await expect(top).toHaveAttribute("data-command-id", "settings-choose-theme")
  await expect(top).toContainText("recently used")
  await expect(top).toHaveAttribute("data-highlighted", "true")
  await input.fill("mode")
  expect(await labels()).toContain("Switch to Light mode")
  expect(await labels()).not.toContain("Switch to Dark mode")
  await window.keyboard.press("Escape")

  // With System mode (set in Settings) both switches are offered.
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-appearance").click()
  await window.getByTestId("settings-theme-mode").selectOption("system")
  await window.keyboard.press("ControlOrMeta+Shift+p")
  await input.fill("mode")
  expect(await labels()).toEqual(
    expect.arrayContaining(["Switch to Dark mode", "Switch to Light mode"]),
  )
  await window.keyboard.press("Escape")
})

test("with an accent, hovering a title bar icon button colors its icon; Theme default does not", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  const button = window.getByTestId("agent-status-control")

  await pickAppearance(window, "nord", "ember")
  await button.hover()
  await expect
    .poll(() => style(button, "color"))
    .toBe(await rootColor(window, "--hover-foreground"))
  expect(await rootColor(window, "--hover-foreground")).not.toBe(
    await rootColor(window, "--foreground"),
  )

  await pickAppearance(window, "nord", "default")
  await button.hover()
  await expect.poll(() => style(button, "color")).toBe(await rootColor(window, "--foreground"))
})

/** The corners of a tab in each UX theme. */
const TAB_RADIUS: Record<string, string> = {
  default: "8px",
  spruce: "0px",
  cypress: "4px",
  birch: "7px 7px 0px 0px",
}

/** Read the same menu users see so new layouts automatically get checked. */
async function uxThemeIds(page: Page): Promise<string[]> {
  await page.getByTestId("status-bar-ux-theme").click()
  const menu = page.getByRole("combobox", { name: "UX theme" })
  await expect(menu).toBeVisible()
  const ids = await menu.evaluate((select: HTMLSelectElement) =>
    Array.from(select.options, (option) => option.value),
  )
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()
  return ids
}

test("every UX theme aligns its project headers and matches tab shapes", async () => {
  const page = await app.firstWindow()
  const item = (id: string) => page.getByTestId(id)
  // Give all five labels room. Narrow panel ellipses are covered in project-sidebar-tabs.
  await page.addStyleTag({ content: '[data-testid="right-sidebar"] { flex: none; width: 460px; }' })
  await expect(item("app-ready")).toBeVisible({ timeout: 30_000 })
  await item("project-item").click()
  await item("panel-tab-files").click()
  await item("file-tree-file").filter({ hasText: "README.md" }).click()
  await expect(item("central-tab-select")).toContainText("README.md")
  const ids = await uxThemeIds(page)
  await item("status-bar-ux-theme").click()
  const menu = page.getByRole("combobox", { name: "UX theme" })
  for (const theme of ids) {
    await menu.selectOption(theme)
    const slider = page.getByRole("slider", { name: "Toolbar height" })
    for (const height of [28, 24, 48]) {
      if (height !== 28) await slider.press(height === 24 ? "Home" : "End")
      const layout = await page.evaluate(() => {
        const get = (selector: string) => {
          const element = document.querySelector<HTMLElement>(selector)
          if (!element) throw new Error(`Missing ${selector}`)
          return element
        }
        const rect = (selector: string) => get(selector).getBoundingClientRect().toJSON()
        return {
          editor: rect(".ux-dock .dv-tabs-and-actions-container"),
          sidebar: rect(".ux-panel-bar"),
          first: rect(".ux-panel-bar [role=tablist] > :first-child"),
          editorRadius: getComputedStyle(get(".ux-editor-tab")).borderRadius,
          outerRadius: getComputedStyle(get(".ux-dock .dv-tab")).borderRadius,
          clippedLabels: Array.from(
            document.querySelectorAll(
              '.ux-panel-bar [role="tab"], .ux-panel-bar [role="tab"] > .truncate',
            ),
          )
            .filter((node) => node.scrollWidth > node.clientWidth)
            .map((node) => node.textContent),
          sideRadius: getComputedStyle(
            get('.ux-panel-bar [role="tablist"] > :has([aria-selected="true"])'),
          ).borderRadius,
        }
      })
      expect.soft(layout.editor.height, theme).toBe(height)
      expect.soft(layout.sideRadius, theme).toBe(layout.editorRadius)
      // The selected tab is as round as the theme's panels. Spruce is square.
      expect.soft(layout.sideRadius, theme).toBe(TAB_RADIUS[theme])
      expect.soft(layout.outerRadius, theme).toBe(layout.editorRadius)
      expect.soft(layout.clippedLabels, theme).toEqual([])
      expect.soft(layout.sidebar.top, theme).toBe(layout.editor.top)
      // Cypress uses a vertical tab strip.
      if (theme !== "cypress") {
        expect.soft(layout.sidebar.bottom, theme).toBe(layout.editor.bottom)
      }
    }
  }
})

/** Compare the same project and panels after every trip through Appearance. */
test("UX themes change layout independently of colors and restore the original", async () => {
  const window = await app.firstWindow()
  const item = (id: string) => window.getByTestId(id)
  const group = window.getByRole("group", { name: "UX theme" })
  const tabs = item("right-sidebar").getByRole("tab")
  const geometry = async () => {
    await expect(item("panel-summary")).toBeVisible()
    return window.evaluate(() => {
      const node = (id: string) => {
        const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
        if (!element) throw new Error(`Missing ${id}`)
        return element
      }
      const rect = (id: string) => node(id).getBoundingClientRect()
      return {
        row: rect("project-row").height,
        gap: rect("right-sidebar").left - rect("central-panel").right,
        radius: getComputedStyle(node("central-panel")).borderRadius,
        panel: rect("panel-summary").toJSON(),
        tab: rect("panel-tab-summary").toJSON(),
        width: rect("right-sidebar").width,
      }
    })
  }
  await expect(item("app-ready")).toBeVisible({ timeout: 30000 })
  await window.evaluate(() => localStorage.setItem("pi-lab.uxTheme", "default"))
  await window.reload()
  await item("project-item").click()
  await pickAppearance(window, "nord", "ember")
  const colors = await appearance(window)
  const original = await geometry()
  const labels = await tabs.allTextContents()
  let previous = "default"
  const ids = await uxThemeIds(window)
  for (const id of [...ids.filter((id) => id !== "default"), "default"]) {
    await item("nav-settings").click()
    await window.getByRole("searchbox", { name: "Search settings" }).fill(`UX theme ${id}`)
    await item("settings-nav-appearance").click()
    await expect(group).toBeVisible()
    await expect(group.locator("[data-testid^=settings-ux-theme-]")).toHaveCount(ids.length)
    await expect(group.getByTestId(`settings-ux-theme-${previous}`)).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await group.getByTestId(`settings-ux-theme-${id}`).click()
    await expect(group.getByTestId(`settings-ux-theme-${id}`)).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await item("settings-back").click()
    if (id === "cypress") {
      await expect(item("panel-summary")).toBeVisible()
      await window.reload()
    }
    const layout = await geometry()
    expect(await appearance(window)).toEqual(colors)
    expect(await tabs.allTextContents()).toEqual(labels)
    expect(layout.width).toEqual(original.width)
    expect(layout.row, id).toBe(28)
    await expect(item("nav-dashboard")).toHaveCSS("height", "32px")
    if (id !== "default") {
      await expect(item("panel-tab-artefacts")).toBeInViewport({ ratio: 1 })
      await item("add-project").click()
      await expect(item("add-project-menu")).toBeInViewport({ ratio: 1 })
      await window.keyboard.press("Escape")
    }
    if (id === "spruce") {
      expect(layout.gap).toBeLessThan(original.gap)
    }
    if (id === "cypress") {
      expect(layout.tab.left).toBeGreaterThanOrEqual(layout.panel.right)
      await item("panel-tab-files").press("Alt+ArrowDown")
      expect(await tabs.allTextContents()).not.toEqual(labels)
      await item("panel-tab-files").press("Alt+ArrowUp")
      expect(await tabs.allTextContents()).toEqual(labels)
    }
    if (id === "default") expect(layout).toEqual(original)
    await item("right-sidebar-pin").click()
    await expect(item("pin-menu-search")).toBeInViewport()
    await item("pin-menu-search").press("Escape")
    await item("panel-tab-files").click()
    await expect(item("file-tree-file").filter({ hasText: "README.md" })).toBeVisible()
    await item("panel-tab-summary").click()
    previous = id
  }
})

test("UX themes keep the project, file tabs and menus accessible in a small window", async () => {
  const page = await app.firstWindow()
  const item = (id: string) => page.getByTestId(id)
  await expect(item("app-ready")).toBeVisible({ timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(900, 600))
  await page.evaluate(() => localStorage.setItem("pi-lab.projectView.rightSidebarWidth", "240"))
  /** Space between each button and the line above it. */
  const gapsBelowLines = () =>
    page.evaluate(() =>
      ["add-project", "nav-settings"].map((id) => {
        const button = document.querySelector(`[data-testid="${id}"]`)
        let line = button?.parentElement
        while (line && !line.clientTop) line = line.parentElement
        if (!button || !line) throw new Error(`Missing ${id}`)
        return button.getBoundingClientRect().top - line.getBoundingClientRect().top - 1
      }),
    )
  for (const theme of await uxThemeIds(page)) {
    await item("nav-settings").click()
    await item("settings-nav-appearance").click()
    await item(`settings-ux-theme-${theme}`).click()
    await item("settings-back").click()
    await expect(item("dashboard-grid")).toBeVisible()
    expect(await gapsBelowLines(), theme).toEqual([8, 8])
    await item("project-item").click()
    await expect(item("right-sidebar")).toHaveCSS("width", "240px")
    const clipped = await item("right-sidebar")
      .getByRole("tab")
      .evaluateAll((tabs) =>
        tabs
          .flatMap((tab) => [tab, ...tab.querySelectorAll(".truncate")])
          .filter((label) => label.scrollWidth > label.clientWidth)
          .map((label) => label.textContent),
      )
    expect.soft(clipped, theme).toEqual([])
    await item("panel-tab-artefacts").click()
    await item("panel-tab-files").click()
    await item("file-tree-file").filter({ hasText: "README.md" }).click()
    await expect(item("central-tab-select")).toContainText("README.md")
    if (theme === "birch") {
      for (const tab of [
        item("central-tab"),
        item("panel-tab-files").locator(".."),
        item("central-files-toggle"),
        item("right-sidebar-collapse"),
      ]) {
        await expect(tab).toHaveCSS("border-top-width", "1px")
        await expect(tab).toHaveCSS("border-bottom-width", "0px")
        await expect(tab).toHaveCSS("border-bottom-left-radius", "0px")
      }
    }
    await item("sidebar-collapse-toggle").click()
    expect(await gapsBelowLines(), theme).toEqual([8, 8])
    await item("add-project").click()
    await expect(item("add-project-menu")).toBeInViewport({ ratio: 1 })
    await page.keyboard.press("Escape")
    await item("sidebar-collapse-toggle").click()
    await item("nav-dashboard").click()
    await expect(item("dashboard-grid")).toBeVisible()
  }
})

test("Settings remembers the last section and control on a quick return", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-appearance").click()
  const control = page.getByTestId("settings-feature-help")
  await control.scrollIntoViewIfNeeded()
  await control.focus()
  const top = await control.evaluate((node) => node.getBoundingClientRect().top)
  await page.getByTestId("settings-back").click()
  await page.getByTestId("nav-settings").click()
  await expect(page.getByTestId("settings-nav-appearance")).toHaveAttribute("aria-current", "page")
  await expect(control).toBeFocused()
  await expect
    .poll(() => control.evaluate((node) => node.getBoundingClientRect().top))
    .toBeCloseTo(top, 0)
})

test("footer customizes each UX theme independently and restores its original size", async () => {
  const page = await app.firstWindow()
  const item = (id: string) => page.getByTestId(id)
  await expect(item("app-ready")).toBeVisible({ timeout: 30_000 })
  const menu = item("status-bar-ux-theme")
  await page.evaluate(() => localStorage.setItem("pi-lab.uxTheme", "default"))
  await page.reload()
  await expect(menu).toHaveText("Maple")
  await menu.press("Enter")
  const select = page.getByRole("combobox", { name: "UX theme" })
  const slider = page.getByRole("slider", { name: "Project row height" })
  const navigation = page.getByRole("slider", { name: "Navigation row height" })
  const nav = item("nav-dashboard")
  await expect(nav).toHaveCSS("height", "32px")
  await expect(item("project-row")).toHaveCSS("height", "28px")
  await navigation.press("End")
  await expect(nav).toHaveCSS("height", "44px")
  await expect(item("project-row")).toHaveCSS("height", "28px")
  await navigation.press("ArrowLeft")
  const rowHeight = () =>
    item("project-row")
      .first()
      .evaluate((node) => node.getBoundingClientRect().height)
  await slider.press("End")
  await expect.poll(rowHeight).toBeCloseTo(44, 1)
  await expect(nav).toHaveCSS("height", "43px")
  await select.selectOption("spruce")
  await expect.poll(rowHeight).toBeCloseTo(28, 1)
  await expect(nav).toHaveCSS("height", "32px")
  await slider.press("ArrowRight")
  await expect.poll(rowHeight).toBeCloseTo(29, 1)
  await page.reload()
  await expect(menu).toHaveText("Spruce")
  await expect.poll(rowHeight).toBeCloseTo(29, 1)
  await menu.press("Enter")
  await page.getByRole("button", { name: "Reset layout" }).press("Enter")
  await expect.poll(rowHeight).toBeCloseTo(28, 1)
  await expect(nav).toHaveCSS("height", "32px")
  await select.selectOption("default")
  await expect.poll(rowHeight).toBeCloseTo(44, 1)
  await expect(nav).toHaveCSS("height", "43px")
  await page.keyboard.press("Escape")
  await expect(select).toBeHidden()

  await page.getByRole("button", { name: "Hide status bar" }).press("Enter")
  await page.keyboard.press("ControlOrMeta+Shift+p")
  await item("command-palette-input").fill("Customize UX theme")
  await page.keyboard.press("Enter")
  await expect(slider).toHaveValue("44")
  await expect(menu).toBeHidden()
})

test("Birch is the UX theme until another one is chosen, also after a removed one", async () => {
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId("status-bar-ux-theme")).toHaveText("Birch")
  await page.evaluate(() => localStorage.setItem("pi-lab.uxTheme", "default"))
  await page.reload()
  await expect(page.getByTestId("status-bar-ux-theme")).toHaveText("Maple")
  await page.evaluate(() => localStorage.setItem("pi-lab.uxTheme", "aspen"))
  await page.reload()
  await expect(page.getByTestId("status-bar-ux-theme")).toHaveText("Maple")
  await expect(page.getByTestId("nav-dashboard")).toHaveCSS("border-radius", "10px")
  await page.evaluate(() => localStorage.setItem("pi-lab.uxTheme", "cedar"))
  await page.reload()
  await expect(page.getByTestId("status-bar-ux-theme")).toHaveText("Birch")
  expect(await uxThemeIds(page)).toEqual(["default", "spruce", "cypress", "birch"])
})

test("every panel has the same corners in each UX theme", async () => {
  const page = await app.firstWindow()
  const item = (id: string) => page.getByTestId(id)
  await expect(item("app-ready")).toBeVisible({ timeout: 30_000 })
  const corners = () =>
    page.locator("main").evaluate((main) => {
      const expected = document.createElement("div")
      expected.className = "ux-panel rounded-lg"
      main.append(expected)
      const read = (node: Element) => {
        const style = getComputedStyle(node)
        return [
          style.borderTopLeftRadius,
          style.borderTopRightRadius,
          style.borderBottomRightRadius,
          style.borderBottomLeftRadius,
        ].join(" ")
      }
      const want = read(expected)
      expected.remove()
      const panels = Array.from(main.querySelectorAll(".border-panel-border, .ux-panel")).filter(
        (node) => node.getBoundingClientRect().width > 0,
      )
      return {
        count: panels.length,
        wrong: panels
          .filter((node) => read(node) !== want)
          .map((node) => `${node.getAttribute("data-testid") ?? node.className}: ${read(node)}`),
      }
    })
  // The LaTeX Editor has panels once the project has a paper.
  await mkdir(join(dataDir, "repo", "paper"))
  await writeFile(
    join(dataDir, "repo", "paper", "main.tex"),
    "\\documentclass{article}\\begin{document}Hi\\end{document}",
  )
  await page.locator('[data-testid="science-nav-item"][data-science-tab="latex"]').click()
  await expect(item("central-panel")).toBeVisible({ timeout: 20_000 })
  for (const theme of await uxThemeIds(page)) {
    await page.evaluate((id) => localStorage.setItem("pi-lab.uxTheme", id), theme)
    await page.reload()
    await item("project-item").click()
    await expect(item("right-sidebar")).toBeVisible()
    const project = await corners()
    expect(project.count, theme).toBeGreaterThan(1)
    expect.soft(project.wrong, theme).toEqual([])
    for (const tab of ["library", "analysis", "tasks", "latex"]) {
      await page.locator(`[data-testid="science-nav-item"][data-science-tab="${tab}"]`).click()
      await expect.poll(async () => (await corners()).count, `${theme} ${tab}`).toBeGreaterThan(0)
      expect.soft((await corners()).wrong, `${theme} ${tab}`).toEqual([])
    }
  }
})

test("the button that closes a panel tab stays clear of the tab's name", async () => {
  const page = await app.firstWindow()
  const item = (id: string) => page.getByTestId(id)
  await expect(item("app-ready")).toBeVisible({ timeout: 30_000 })
  for (const width of [240, 320, 480]) {
    await page.evaluate(
      (value) => localStorage.setItem("pi-lab.projectView.rightSidebarWidth", String(value)),
      width,
    )
    for (const theme of ["default", "spruce", "birch"]) {
      await page.evaluate((id) => localStorage.setItem("pi-lab.uxTheme", id), theme)
      await page.reload()
      await item("project-item").click()
      for (const id of ["files", "todos", "artefacts"]) {
        const tab = item(`panel-tab-${id}`)
        const before = await tab.boundingBox()
        await tab.hover()
        await expect(item(`panel-tab-close-${id}`)).toHaveCSS("opacity", "1")
        const overlap = await tab.evaluate((node, close) => {
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
          const text = walker.nextNode()
          const button = document.querySelector(`[data-testid="${close}"]`)
          if (!text || !button) throw new Error("Missing tab")
          const range = document.createRange()
          range.selectNodeContents(text)
          let right = range.getBoundingClientRect().right
          // Truncated text ends at the content edge of the element that cuts it.
          for (let el = text.parentElement; el; el = el === node ? null : el.parentElement) {
            const style = getComputedStyle(el)
            if (style.overflowX !== "visible")
              right = Math.min(
                right,
                el.getBoundingClientRect().right - Number.parseFloat(style.paddingRight),
              )
          }
          return right - button.getBoundingClientRect().left
        }, `panel-tab-close-${id}`)
        expect.soft(overlap, `${theme} ${width}px ${id}`).toBeLessThanOrEqual(0.5)
        expect.soft((await tab.boundingBox())?.x, `${theme} ${width}px ${id}`).toBe(before?.x)
        expect
          .soft((await tab.boundingBox())?.width, `${theme} ${width}px ${id}`)
          .toBe(before?.width)
      }
    }
  }
})
