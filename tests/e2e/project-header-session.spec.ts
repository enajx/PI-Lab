import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { homedir, hostname, tmpdir } from "node:os"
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
import { connectServer } from "./fixtures/serverClient"

/**
 * The project header (name, machine and path) and the New session dialog in the
 * real Electron build. The project lives in Playwright's output folder, which is
 * inside the home folder on a developer's machine, so its path starts with "~".
 */
const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

let app: ElectronApplication
let dataDir: string
let repoDir: string
let page: Page

// biome-ignore lint/correctness/noEmptyPattern: Playwright needs the fixtures argument to pass testInfo.
test.beforeEach(async ({}, testInfo) => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-header-"))
  repoDir = testInfo.outputPath("repo")
  await mkdir(repoDir, { recursive: true })
  const git = (args: string[]) => execFileAsync("git", ["-C", repoDir, ...args])
  await git(["init", "-b", "main"])
  await git(["config", "core.hooksPath", "/dev/null"])
  await git(["config", "user.email", "test@pi-lab.local"])
  await git(["config", "user.name", "PI Lab Test"])
  await writeFile(join(repoDir, "README.md"), "# fixture\n")
  await git(["add", "."])
  await git(["commit", "-m", "initial"])
  const standIn = join(dataDir, "stand-in")
  await writeFile(standIn, "#!/bin/sh\nexit 1\n")
  await chmod(standIn, 0o755)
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
      CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
    },
  })
  page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const server = connectServer(dataDir)
  await server.client.settings.updateAgents.mutate({
    executableOverrides: { "claude-code": standIn, omp: join(dataDir, "missing-omp") },
  })
  server.close()
  await page.getByTestId("project-item").click()
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

async function box(locator: Locator) {
  const found = await locator.boundingBox()
  if (!found) throw new Error("Not on screen")
  return found
}

/** True when the element shows all of its text. */
function uncut(locator: Locator): Promise<boolean> {
  return locator.evaluate((node) => node.scrollWidth <= node.clientWidth)
}

test("the header shows the machine and the path, and shortens the path before the machine and the name", async () => {
  const name = page.getByTestId("project-view-title").getByRole("heading")
  const machine = page.getByTestId("project-view-machine")
  const path = page.getByTestId("project-view-path")
  const header = page.getByTestId("project-view-header")
  await expect(machine).toHaveText(`machine:${hostname().replace(/\.local$/, "")}`)
  await expect(path).toHaveText(
    repoDir.startsWith(`${homedir()}/`) ? repoDir.replace(homedir(), "~") : repoDir,
  )
  await expect(name).toHaveAttribute("title", repoDir)
  expect((await box(header)).height).toBeLessThan(32)
  // The path can be selected; the machine, the dividers and the free space still drag the window.
  const region = (locator: Locator) =>
    locator.evaluate((node) => getComputedStyle(node).getPropertyValue("-webkit-app-region"))
  expect(await path.evaluate((node) => getComputedStyle(node).userSelect)).toBe("text")
  expect(await region(path)).toBe("no-drag")
  expect(await region(machine)).not.toBe("no-drag")

  /** What shows when the header is `width` pixels wide. */
  const shownAt = async (width: number) => {
    await header.evaluate((node, value) => {
      node.style.width = `${value}px`
    }, width)
    // A part that no longer fits is on a second line, below the title's own box.
    const { y, height } = await box(page.getByTestId("project-view-title"))
    const inLine = async (locator: Locator) => (await box(locator)).y < y + height
    return {
      name: await uncut(name),
      machine: (await inLine(machine)) && (await uncut(machine)),
      machineShows: await inLine(machine),
      path: (await inLine(path)) && (await uncut(path)),
      pathShows: await inLine(path),
      dividers: await page
        .getByTestId("project-view-divider")
        .evaluateAll(
          (nodes, bottom) =>
            nodes.filter((node) => node.getBoundingClientRect().top < bottom).length,
          y + height,
        ),
    }
  }
  const buttons = page.getByTestId("project-view-actions")
  const seen: Awaited<ReturnType<typeof shownAt>>[] = []
  const full = await box(header)
  for (let width = Math.floor(full.width); width >= 200; width -= 10) {
    const shown = await shownAt(width)
    seen.push(shown)
    // Each part gives way only after the one to its right, and takes its divider with it.
    if (shown.path) expect(shown.machine).toBe(true)
    if (shown.pathShows) expect(shown.machine).toBe(true)
    if (shown.machineShows) expect(shown.name).toBe(true)
    expect(shown.dividers).toBe(Number(shown.machineShows) + Number(shown.pathShows))
    expect((await box(header)).height).toBe(full.height)
    expect((await box(buttons)).x).toBeGreaterThan((await box(name)).x)
  }
  expect(seen.some((shown) => shown.pathShows && !shown.path)).toBe(true)
  expect(seen.some((shown) => shown.machineShows && !shown.pathShows)).toBe(true)
})

test("New session keeps its size, fits every label in all languages and keeps Remember choice at the lower left", async () => {
  test.setTimeout(120_000)
  const dialog = page.getByTestId("new-agent-dialog")
  const card = dialog.locator(":scope > div")
  for (const language of ["en", "ar", "es", "ja", "ko", "nb", "zh-CN"]) {
    await page.evaluate((value) => {
      localStorage.setItem("pi-lab.interface.language", value)
    }, language)
    await page.reload()
    await page.getByTestId("central-new-agent").click()
    await expect(page.getByTestId("start-branch")).toBeVisible()
    expect((await box(card)).width).toBeCloseTo(27.7 * 16, 0)
    expect(await uncut(card)).toBe(true)

    const agents = dialog.locator("label[data-available]")
    for (const agent of await agents.all()) {
      const name = agent.locator("span").first()
      // Only the six real agents have an icon file. Test mode adds others with longer names.
      if ((await agent.locator("img").count()) === 1)
        expect(await uncut(name), (await name.textContent()) ?? "").toBe(true)
      expect((await box(agent)).height).toBeLessThanOrEqual(36)
    }
    // A label that wraps would push its field below the one beside it.
    const top = async (id: string) => (await box(dialog.getByTestId(id))).y
    expect(await top("start-machine"), language).toBeCloseTo((await top("start-chat")) - 3, 0)
    expect(await top("start-permission"), language).toBeCloseTo((await top("start-main")) - 3, 0)
    for (const place of ["terminal", "chat", "main", "worktree"]) {
      const option = dialog.getByTestId(`start-${place}`).locator("..")
      expect((await box(option)).height, `${language}: ${place}`).toBeLessThan(29)
      expect(await uncut(option.locator("span")), `${language}: ${place}`).toBe(true)
    }
    expect((await box(page.getByTestId("start-permission"))).height).toBeLessThanOrEqual(31)

    const remember = await box(dialog.getByRole("checkbox").locator(".."))
    const cancel = await box(dialog.getByRole("button").nth(-2))
    const start = await box(dialog.getByRole("button").nth(-1))
    const outer = await box(card)
    const middle = (item: { y: number; height: number }) => item.y + item.height / 2
    expect(Math.abs(middle(remember) - middle(start))).toBeLessThan(3)
    expect(Math.abs(middle(cancel) - middle(start))).toBeLessThan(3)
    if (language === "ar") {
      expect(outer.x + outer.width - remember.x - remember.width).toBeLessThan(20)
      expect(start.x - outer.x).toBeLessThan(20)
    } else {
      expect(remember.x - outer.x).toBeLessThan(20)
      expect(outer.x + outer.width - start.x - start.width).toBeLessThan(20)
    }
    await page.keyboard.press("Escape")
  }
})

test("New session keeps its width with the missing agent help and a custom model", async () => {
  const dialog = page.getByTestId("new-agent-dialog")
  const card = dialog.locator(":scope > div")
  await page.getByTestId("central-new-agent").click()
  const { width } = await box(card)
  await dialog.getByLabel("Oh My Pi").locator("..").click()
  const help = dialog.getByRole("dialog", { name: /Oh My Pi/ })
  await expect(help).toContainText("missing-omp")
  await page.keyboard.press("Escape")
  await dialog.getByLabel("Claude Code").locator("..").click()
  // The stand-in cannot list its models, so the picker says so and offers the usual names.
  await expect(dialog.getByText("Could not read this agent's model list.")).toBeVisible()
  const model = page.getByTestId("start-model")
  await expect(model.getByRole("option", { name: "Sonnet" })).toHaveCount(1)
  await model.selectOption({ label: "Custom" })
  await page
    .getByTestId("start-custom-model")
    .fill("a-provider/a-model-with-a-very-long-name-2026-12-30")
  expect((await box(card)).width).toBe(width)
  expect(await uncut(card)).toBe(true)
  // The smallest window still shows the whole dialog, by scrolling if needed.
  await page.setViewportSize({ width: 900, height: 600 })
  for (const agent of ["Codex", "Claude Code", "Gemini", "Pi", "Oh My Pi", "OpenCode"])
    expect(await uncut(dialog.getByTitle(agent, { exact: true })), agent).toBe(true)
  await dialog.getByRole("button", { name: "Start agent" }).scrollIntoViewIfNeeded()
  await expect(dialog.getByRole("button", { name: "Start agent" })).toBeInViewport()
  const outer = await box(card)
  expect(outer.y).toBeGreaterThanOrEqual(0)
  expect(outer.y + outer.height).toBeLessThanOrEqual(600)
  expect(await uncut(card)).toBe(true)
})
