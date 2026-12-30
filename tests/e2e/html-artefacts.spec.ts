import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from "./fixtures/playwright"

// Uses the real Electron build: an HTML artefact opens as a rendered page in the right
// side panel, switches to its code, reloads when the file changes, and moves to the
// central panel when its tab is dragged there.

const DESKTOP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

let app: ElectronApplication | undefined
let dataDir: string
let project: string

/** A page whose text is set by its own script and coloured by a separate stylesheet. */
function html(text: string): string {
  return `<!doctype html><link rel="stylesheet" href="page.css"><h1 id="out"></h1>
<script>document.getElementById("out").textContent = "${text}"</script>`
}

async function launch(): Promise<Page> {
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
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await page.getByTestId("project-item").filter({ hasText: "html-pages" }).click()
  await expect(page.getByTestId("right-sidebar")).toBeVisible({ timeout: 30_000 })
  return page
}

/** Drag in small steps: over an embedded page, `dragTo` arrives before the page lets go. */
async function dragByHand(page: Page, source: Locator, target: Locator): Promise<void> {
  const from = await source.boundingBox()
  const to = await target.boundingBox()
  if (!from || !to) throw new Error("The drag source and target must be visible")
  const x = to.x + to.width / 2
  const y = to.y + to.height / 2
  await page.mouse.move(from.x + 20, from.y + 10)
  await page.mouse.down()
  await page.mouse.move(from.x + 30, from.y + 15, { steps: 3 })
  await expect(page.locator("html[data-dragging-file]")).toHaveCount(1)
  await page.mouse.move(x, y, { steps: 10 })
  await page.mouse.move(x + 5, y, { steps: 5 })
  await page.mouse.up()
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-html-artefacts-"))
  project = join(dataDir, "html-pages")
  await mkdir(join(project, "site"), { recursive: true })
  await writeFile(join(project, "site", "page.html"), html("First version"))
  await writeFile(join(project, "site", "page.css"), "h1 { color: rgb(255, 0, 0) }")
})

test.afterEach(async () => {
  await app?.close()
  app = undefined
  await rm(dataDir, { recursive: true, force: true })
})

test("an HTML artefact renders in the right side panel, reloads, and drags to the centre", async () => {
  const page = await launch()
  const sidebar = page.getByTestId("right-sidebar")
  const centre = page.locator(".dockview-theme-pi-lab")
  await page.getByTestId("panel-tab-artefacts").click()
  await sidebar.getByRole("button", { name: "site/page.html" }).click()

  // The page's own script ran, in the right side panel and not in the centre.
  const heading = sidebar.frameLocator("iframe").locator("h1")
  await expect(heading).toHaveText("First version")
  await expect(heading).toHaveCSS("color", "rgb(255, 0, 0)")
  await expect(centre.locator("iframe")).toHaveCount(0)

  // An agent rewrites the page and its stylesheet: the page reloads by itself.
  await writeFile(join(project, "site", "page.css"), "h1 { color: rgb(0, 0, 255) }")
  await writeFile(join(project, "site", "page.html"), html("Second version"))
  await expect(heading).toHaveText("Second version")
  await expect(heading).toHaveCSS("color", "rgb(0, 0, 255)")

  // Code and back.
  await sidebar.getByRole("button", { name: "Code", exact: true }).click()
  await expect(sidebar.locator(".cm-content")).toContainText("Second version")
  await sidebar.getByRole("button", { name: "Preview", exact: true }).click()
  await expect(heading).toHaveText("Second version")

  // Dragging the tab moves the page to the central panel, with the same switch.
  await page.getByTestId("panel-tab-pinned:site/page.html").dragTo(centre)
  await expect(centre.frameLocator("iframe").locator("h1")).toHaveText("Second version")
  await expect(page.getByTestId("panel-tab-pinned:site/page.html")).toHaveCount(0)
  await page.getByRole("button", { name: "Code", exact: true }).click()
  await expect(centre.locator(".cm-content")).toContainText("Second version")
  await page.getByRole("button", { name: "Preview", exact: true }).click()

  // A file dropped onto a rendered page still lands in the centre: pages do not take the drag.
  await writeFile(join(project, "site", "other.html"), html("Other page"))
  await page.getByTestId("panel-tab-artefacts").click()
  const other = sidebar.getByRole("button", { name: "site/other.html" })
  await expect(other).toBeVisible({ timeout: 20_000 })
  await dragByHand(page, other, centre.locator("iframe"))
  await expect(centre.locator("iframe")).toHaveCount(2)
})

test("a page too large for the editor renders and stays in the right side panel", async () => {
  await writeFile(
    join(project, "site", "page.html"),
    `${html("Large page")}<!--${"x".repeat(10_000_001)}-->`,
  )
  const page = await launch()
  const sidebar = page.getByTestId("right-sidebar")
  await page.getByTestId("panel-tab-artefacts").click()
  await sidebar.getByRole("button", { name: "site/page.html" }).click()
  await expect(sidebar.frameLocator("iframe").locator("h1")).toHaveText("Large page")
  const tab = page.getByTestId("panel-tab-pinned:site/page.html")
  await tab.dragTo(page.locator(".dockview-theme-pi-lab"))
  await expect(page.getByText(/above the .* editor limit/).first()).toBeVisible()
  await expect(tab).toBeVisible()
})

test("a failed save shows its message in Preview", async () => {
  const page = await launch()
  const sidebar = page.getByTestId("right-sidebar")
  const pagePath = join(project, "site", "page.html")
  await page.getByTestId("panel-tab-artefacts").click()
  await sidebar.getByRole("button", { name: "site/page.html" }).click()
  await sidebar.getByRole("button", { name: "Code", exact: true }).click()
  await sidebar.locator(".cm-content").click()
  await page.keyboard.type("<!-- mine -->")
  await sidebar.getByRole("button", { name: "Preview", exact: true }).click()
  await writeFile(pagePath, html("From an agent"))
  await expect(sidebar.frameLocator("iframe").locator("h1")).toHaveText("From an agent")
  await sidebar.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByTestId("panel-pinned:site/page.html-save-error")).toBeVisible()
  expect(await readFile(pagePath, "utf8")).toBe(html("From an agent"))
})

test("only dragging a pinned tab itself takes it out of the right side panel", async () => {
  const page = await launch()
  const sidebar = page.getByTestId("right-sidebar")
  const centre = page.locator(".dockview-theme-pi-lab")
  const tab = page.getByTestId("panel-tab-pinned:site/page.html")
  const centreTab = page.getByTestId("central-tab").filter({ hasText: "page.html" })
  await page.getByTestId("panel-tab-artefacts").click()
  const row = sidebar.getByRole("button", { name: "site/page.html" })
  await row.click()
  await expect(tab).toBeVisible()

  // The file's row opens it in the centre too, and its tab here stays.
  await page.getByTestId("panel-tab-artefacts").click()
  await dragByHand(page, row, centre)
  await expect(centreTab).toHaveCount(1)
  await expect(centre.frameLocator("iframe").locator("h1")).toHaveText("First version")
  await expect(tab).toBeVisible()

  // The tab itself moves, also when the centre already shows the file.
  await dragByHand(page, tab, centre.locator("iframe"))
  await expect(tab).toHaveCount(0)
  await expect(centreTab).toHaveCount(1)
})

test("built-in tabs stay usable beside several open pages", async () => {
  for (const name of ["one", "two", "three"])
    await writeFile(join(project, "site", `${name}.html`), html(name))
  const page = await launch()
  const sidebar = page.getByTestId("right-sidebar")
  for (const name of ["one", "two", "three"]) {
    await page.getByTestId("panel-tab-artefacts").click({ timeout: 5_000 })
    await sidebar.getByRole("button", { name: `site/${name}.html` }).click()
  }
  for (const id of ["files", "todos", "artefacts"]) {
    const box = await page.getByTestId(`panel-tab-${id}`).boundingBox()
    expect(box?.width ?? 0, id).toBeGreaterThanOrEqual(24)
    await page.getByTestId(`panel-tab-${id}`).click({ timeout: 5_000 })
  }
})

test("a page cannot read the project's hidden files", async () => {
  await writeFile(join(project, ".env"), "TOKEN=secret")
  await writeFile(join(project, "notes.txt"), "visible")
  await writeFile(
    join(project, "root.html"),
    `<!doctype html><p id="env"></p><p id="notes"></p><script>
for (const [id, file] of [["env", ".env"], ["notes", "notes.txt"]])
  fetch(file).then(async (r) => { document.getElementById(id).textContent = r.status + " " + await r.text() })
</script>`,
  )
  const page = await launch()
  const sidebar = page.getByTestId("right-sidebar")
  await page.getByTestId("panel-tab-artefacts").click()
  await sidebar.getByRole("button", { name: "root.html" }).click()
  const frame = sidebar.frameLocator("iframe")
  await expect(frame.locator("#notes")).toHaveText("200 visible")
  await expect(frame.locator("#env")).toHaveText("404 Report asset not found")
  const notice = page.getByTestId("page-hidden-files-refused")
  await expect(notice).toContainText(".env")

  // Settings can allow it, after a warning.
  await notice.getByRole("button", { name: "Open Settings" }).click()
  const toggle = page.getByTestId("settings-editor-pages-read-hidden-files")
  await toggle.click()
  const warning = page.getByTestId("confirm-pages-read-hidden-files")
  await expect(warning).toContainText("API keys")
  await warning.getByRole("button", { name: "Allow" }).click()
  await expect(warning).toHaveCount(0)
  await page.keyboard.press("Escape")
  if (!(await page.getByTestId("right-sidebar").isVisible()))
    await page.getByTestId("project-item").filter({ hasText: "html-pages" }).click()
  await expect(frame.locator("#env")).toHaveText("200 TOKEN=secret")
})
