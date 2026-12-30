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
  type Locator,
  type Page,
  test,
} from "./fixtures/playwright"

/**
 * The visual look in the real Electron build: choosing ASCII or Halfdots redraws the
 * app's own covers, markers and pictures, survives a restart, and Default brings the
 * usual ones back.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

let app: ElectronApplication
let dataDir: string
let repoDir: string

function launch(files: string[]): Promise<ElectronApplication> {
  return electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY, ...files],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
      PI_LAB_TEST_SHOW_TRAY: "1",
      PI_LAB_TEST_AGENT_ID: "test-echo",
    },
  })
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-visual-look-"))
  repoDir = join(dataDir, "repo")
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  const git = (args: string[]) => execFileAsync("git", ["-C", repoDir, ...args])
  await git(["config", "user.email", "test@pi-lab.local"])
  await git(["config", "user.name", "PI Lab Test"])
  await writeFile(join(repoDir, "README.md"), "# fixture\n")
  await git(["add", "."])
  await git(["commit", "-m", "initial"])
  app = await launch([])
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

async function windowOf(file: string): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(() => {
      found = app.windows().find((page) => page.url().includes(file))
      return found !== undefined
    })
    .toBe(true)
  if (!found) throw new Error(`No window shows ${file}`)
  return found
}

async function chooseLook(page: Page, look: string): Promise<void> {
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-appearance").click()
  await page.getByTestId(`settings-visual-look-${look}`).click()
  await expect(page.getByTestId(`settings-visual-look-${look}`)).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await page.getByTestId("settings-back").click()
}

/** Share of the canvas pixels that are drawn on. */
function inked(page: Page, testId: string): Promise<number> {
  return page
    .getByTestId(testId)
    .first()
    .evaluate((element) => {
      const canvas = element as HTMLCanvasElement
      const context = canvas.getContext("2d")
      if (!context) throw new Error("No 2D context")
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
      let drawn = 0
      for (let index = 3; index < data.length; index += 4) if ((data[index] ?? 0) > 0) drawn += 1
      return drawn / (data.length / 4)
    })
}

test("a visual look redraws the app's visuals, survives a restart and turns off again", async () => {
  let page = await windowOf("index.html")
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })

  await chooseLook(page, "ascii")
  await page.getByTestId("nav-dashboard").click()
  await expect(page.getByTestId("project-card-look")).toHaveAttribute("data-look", "ascii")
  await expect(page.getByTestId("project-card-gradient")).toHaveCount(0)
  await expect.poll(() => inked(page, "project-card-look")).toBeGreaterThan(0.02)
  await expect(
    page.getByTestId("project-card-status").first().getByTestId("look-mark"),
  ).toHaveAttribute("data-mark", "idle")

  await app.close()
  app = await launch([])
  page = await windowOf("index.html")
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("html")).toHaveAttribute("data-visual-look", "ascii")

  // The palette changes it too.
  await page.keyboard.press("ControlOrMeta+Shift+p")
  await page.getByTestId("command-palette-input").fill("Halfdots")
  await expect(page.getByTestId("command-palette-item").first()).toContainText("Visual look")
  await page.keyboard.press("Enter")
  await page.getByTestId("command-palette-input").fill("Halfdots")
  await page.keyboard.press("Enter")
  await expect(page.locator("html")).toHaveAttribute("data-visual-look", "halfdots")
  await page.getByTestId("nav-dashboard").click()
  await expect(page.getByTestId("project-card-look")).toHaveAttribute("data-look", "halfdots")
  await expect.poll(() => inked(page, "project-card-look")).toBeGreaterThan(0.1)

  await chooseLook(page, "default")
  await page.getByTestId("nav-dashboard").click()
  await expect(page.getByTestId("project-card-gradient")).toBeVisible()
  await expect(page.getByTestId("project-card-look")).toHaveCount(0)
  await expect(page.getByTestId("look-mark")).toHaveCount(0)
})

test("a working agent moves the cover and the tray follows the look at once", async () => {
  test.setTimeout(60_000)
  const page = await windowOf("index.html")
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await page.getByTestId("project-item").click()
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-agent").click()
  const chooser = page.getByTestId("new-agent-dialog")
  await chooser.locator("label", { hasText: "Test Activity" }).click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(page.getByTestId("terminal")).toContainText("AGENT-ACTIVE")

  await chooseLook(page, "halfdots")
  await page.getByTestId("nav-dashboard").click()
  const cover = page.getByTestId("project-card-look")
  await expect(cover).toHaveAttribute("data-animating", "true", { timeout: 15_000 })
  await expect(
    page.getByTestId("project-card-status").first().getByTestId("look-mark"),
  ).toHaveAttribute("data-mark", "working")
  const picture = () => cover.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())
  const before = await picture()
  await expect.poll(picture).not.toBe(before)

  // The tray is another window. It is already open when the look changes.
  const tray = await windowOf("tray.html")
  await expect(tray.locator("html")).toHaveAttribute("data-visual-look", "halfdots")
  await chooseLook(page, "ascii")
  await expect(tray.locator("html")).toHaveAttribute("data-visual-look", "ascii")

  await page.getByTestId("nav-dashboard").click()
  await expect(cover).toHaveAttribute("data-animating", "true")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(cover).toHaveAttribute("data-animating", "false")
  const still = await picture()
  await page.waitForTimeout(400)
  expect(await picture()).toBe(still)
  const marker = page.getByTestId("project-card-status").first().getByTestId("look-mark")
  const markerMotion = (pseudo: string | null, selector: string | null) =>
    marker.evaluate(
      (element, [part, inner]) => {
        const target = inner ? element.querySelector(inner) : element
        if (!target) throw new Error("The marker has no such part")
        return getComputedStyle(target, part).animationName
      },
      [pseudo, selector] as const,
    )
  expect(await markerMotion("::before", null)).toBe("none")
  await chooseLook(page, "halfdots")
  await page.getByTestId("nav-dashboard").click()
  expect(await markerMotion(null, "circle")).toBe("none")

  await chooseLook(page, "default")
  await expect(tray.locator("html")).not.toHaveAttribute("data-visual-look")
})

test("what waits for the user is amber and animated in every look", async () => {
  test.setTimeout(90_000)
  const page = await windowOf("index.html")
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await page.getByTestId("project-item").click()
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-agent").click()
  const chooser = page.getByTestId("new-agent-dialog")
  await chooser.locator("label", { hasText: "Test Waiting" }).click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await page.getByTestId("nav-dashboard").click()

  const project = page.getByTestId("project-agent-status")
  const card = page.getByTestId("project-card-status").first()
  const pending = page.getByTestId("attention-pending")
  await expect(project).toHaveAttribute("data-status", "waiting", { timeout: 30_000 })
  await expect(project).toHaveAccessibleName("Agent waiting")
  await expect(card).toHaveText("Waiting")
  await expect(pending).toBeVisible({ timeout: 15_000 })

  /** The marker's color and its animation, in the element or pseudo-element that draws it. */
  const drawn = (marker: Locator, pseudo: string | null) =>
    marker.evaluate((element, part) => {
      const style = getComputedStyle(element, part)
      return {
        color: part || element.tagName === "circle" ? style.color : style.backgroundColor,
        animation: style.animationName,
        content: style.content,
      }
    }, pseudo)
  const amber = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"))
    probe.style.color = "var(--color-amber-500)"
    const { color } = getComputedStyle(probe)
    probe.remove()
    return color
  })
  const dots = [project, card.locator("[aria-hidden]"), pending.locator("span")]
  for (const dot of dots)
    expect(await drawn(dot, null)).toMatchObject({ color: amber, animation: "pulse" })

  for (const look of ["ascii", "halfdots"]) {
    await chooseLook(page, look)
    await page.getByTestId("nav-dashboard").click()
    for (const place of [project, card, pending]) {
      const marker = place.getByTestId("look-mark")
      await expect(marker).toHaveAttribute("data-mark", "waiting")
      if (look === "ascii")
        expect(await drawn(marker, "::before")).toEqual({
          color: amber,
          animation: "look-attention",
          content: '"?"',
        })
      else
        expect(await drawn(marker.locator("circle").first(), null)).toMatchObject({
          color: amber,
          animation: "look-attention",
        })
    }
  }

  await page.getByTestId("sidebar-collapse-toggle").click()
  await expect(pending.getByTestId("look-mark")).toBeVisible()
  await page.emulateMedia({ reducedMotion: "reduce" })
  expect((await drawn(pending.locator("circle").first(), null)).animation).toBe("none")
  await chooseLook(page, "default")
  expect((await drawn(pending.locator("span"), null)).animation).toBe("none")
})

test("the standalone Quick Editor window has the look too", async () => {
  const page = await windowOf("index.html")
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await chooseLook(page, "halfdots")
  await app.close()

  app = await launch([join(repoDir, "README.md")])
  const quick = await windowOf("quick.html")
  await expect(quick.getByTestId("quick-editor")).toBeVisible({ timeout: 30_000 })
  await expect(quick.locator("html")).toHaveAttribute("data-visual-look", "halfdots")
})
