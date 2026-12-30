import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { onePagePdf } from "./fixtures/pdf"
import { _electron as electron, expect, test } from "./fixtures/playwright"

test("Slides opts in above Cluster and creates, edits and reopens a deck with Quarto", async () => {
  test.setTimeout(120000)
  const dir = await mkdtemp(join(tmpdir(), "pi-slides-"))
  const project = join(dir, "project")
  const slides = join(project, "slides")
  await mkdir(slides, { recursive: true })
  await writeFile(join(slides, "talk.pdf"), onePagePdf("Slides PDF"))
  const talks = join(project, "talks")
  await mkdir(talks)
  await writeFile(join(talks, "other.pdf"), onePagePdf("Another PDF"))
  const quarto = spawnSync("which", ["quarto"], { encoding: "utf8" }).stdout.trim()
  if (quarto) {
    const bin = join(dir, "data/tools/quarto/bin")
    await mkdir(bin, { recursive: true })
    await symlink(quarto, join(bin, "quarto"))
  }
  const desktop = join(process.cwd(), "apps/desktop")
  const app = await electron.launch({
    executablePath: createRequire(join(desktop, "package.json"))("electron"),
    args: [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_AGENT_ID: "test-echo",
      PI_LAB_DATA_DIR: join(dir, "data"),
      PI_LAB_SOCKET_PATH: join(dir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: project,
      PI_LAB_TEST_PICK_DIRECTORY: talks,
    },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId("project-item")).toBeVisible({ timeout: 30000 })
    const nav = page.locator('[data-science-tab="slides"]')
    await expect(nav).toHaveCount(0)
    await page.getByTestId("nav-settings").click()
    await page.getByTestId("settings-nav-sections").click()
    const toggle = page.getByTestId("settings-show-slides-section")
    await expect(toggle).toHaveAttribute("aria-checked", "false")
    await toggle.click()
    await page.getByTestId("settings-back").click()
    await page.reload()
    await expect(nav).toBeVisible({ timeout: 30000 })
    const order = await page
      .getByTestId("science-nav")
      .locator("[data-science-tab]")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-science-tab")))
    expect(order.indexOf("slides")).toBe(order.indexOf("cluster") - 1)
    await nav.click()
    const pdf = page.getByTestId("slides-file").filter({ hasText: "talk.pdf" })
    await page.getByRole("button", { name: "Change…", exact: true }).click()
    await expect(page.getByTestId("slides-file").filter({ hasText: "other.pdf" })).toBeVisible()
    await expect(pdf).toHaveCount(0)
    await page.getByRole("button", { name: "Reset to default" }).click()
    await pdf.click()
    await expect(page.getByTestId("pdf-viewer")).toBeVisible()
    await page.getByRole("button", { name: "New deck" }).click()
    await page.getByLabel("Deck name").fill("Demo")
    await page.getByRole("button", { name: "Create", exact: true }).click()
    const file = join(slides, "Demo", "slides.qmd")
    const demo = page.getByTestId("slides-file").filter({ hasText: "Demo" })
    await expect(demo).toBeVisible()
    expect(await readFile(file, "utf8")).toContain("Presentation title")
    test.skip(!quarto, "Install Quarto on PATH to check live edits")
    const frame = page.frameLocator('iframe[title="Slides preview"]')
    await expect(frame.locator(".reveal.edit-mode")).toBeVisible({ timeout: 45000 })
    const source = frame.getByLabel("Slide source")
    await expect(source).toHaveValue(/Presentation title/, { timeout: 15000 })
    await frame.locator("body").press("e")
    await expect(source).toBeHidden()
    await frame.locator("body").press("e")
    await expect(source).toHaveValue(/Presentation title/)
    await source.fill((await source.inputValue()).replace("Presentation title", "Edited deck"))
    await expect(pdf).toBeDisabled()
    await source.press("ControlOrMeta+Enter")
    await expect(pdf).toBeEnabled({ timeout: 15000 })
    await expect.poll(() => readFile(file, "utf8"), { timeout: 15000 }).toContain("Edited deck")
    await expect(frame.locator("#title-slide h1")).toHaveText("Edited deck", { timeout: 30000 })
    await expect(frame.locator(".el-status")).toHaveText("Up to date", { timeout: 20000 })
    await expect(source).toHaveValue(/Edited deck/)
    const preview = await page.getByTitle("Slides preview").getAttribute("src")
    if (!preview) throw Error("Missing preview address")
    await pdf.click()
    await expect(page.getByTestId("pdf-viewer")).toBeVisible()
    await expect(page.getByTitle("Slides preview")).toHaveCount(0)
    const helper = new URL(preview)
    helper.port = String(Number(helper.port) + 1)
    for (const address of [preview, new URL("/ping", helper).href]) {
      await expect
        .poll(
          () =>
            fetch(address).then(
              () => true,
              () => false,
            ),
          { timeout: 10000 },
        )
        .toBe(false)
    }
    // Keep the native print dialog out of the hidden-window test.
    await page.addInitScript(() => {
      window.print = () => {
        document.body.dataset.printRequested = "true"
      }
    })
    await demo.click()
    await expect(source).toHaveValue(/Edited deck/, { timeout: 45000 })
    // At this window width, automatic Reveal scroll mode used to clip the slide.
    await expect(frame.locator("#title-slide")).toBeInViewport({ ratio: 0.99 })
    const body = frame.locator("body")
    await body.press("p")
    await frame.locator('[data-export="pdf"]').click()
    await expect(
      frame.frameLocator('iframe[title="Print slides"]').locator("body"),
    ).toHaveAttribute("data-print-requested", "true", { timeout: 8000 })
    await body.press("e")
    await body.press("o")
    await expect(frame.locator(".reveal.overview")).toBeVisible()
    await body.press("e")
    await expect(source).toHaveValue(/## Bullets[\s\S]*## Step by step/)

    await frame
      .locator("#step-by-step")
      .dragTo(frame.locator("#bullets"), { timeout: 6000, targetPosition: { x: 15, y: 8 } })
    await expect
      .poll(() => readFile(file, "utf8"), { timeout: 10000 })
      .toMatch(/## Step by step[\s\S]*## Bullets/)
    await expect(source).toHaveValue(/## Step by step[\s\S]*## Bullets/, { timeout: 15000 })
    await body.press("ControlOrMeta+z")
    await expect
      .poll(() => readFile(file, "utf8"), { timeout: 10000 })
      .toMatch(/## Bullets[\s\S]*## Step by step/)
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})
