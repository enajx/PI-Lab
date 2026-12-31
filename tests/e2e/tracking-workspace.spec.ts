import { execFile } from "node:child_process"
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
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
import { connectServer } from "./fixtures/serverClient"

const desktop = join(dirname(fileURLToPath(import.meta.url)), "../../apps/desktop")
const executablePath = createRequire(join(desktop, "package.json"))("electron") as string
let app: ElectronApplication | undefined
let dataDir: string
let project: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-experiments-"))
  project = join(dataDir, "example")
  await promisify(execFile)("git", ["init", "-b", "main", project])
})

test.afterEach(async () => {
  await app?.close()
  app = undefined
  await rm(dataDir, { recursive: true, force: true })
})

/** Open the real Project sidebar with no separate tracker running. */
async function openList(): Promise<Page> {
  app = await electron.launch({
    executablePath,
    args: [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: project,
      EXPTRACK_CONFIG: join(dataDir, "missing.yaml"),
    },
  })
  const page = await app.firstWindow()
  await page.getByTestId("project-item").filter({ hasText: "example" }).click()
  await expect(page.getByTestId("right-sidebar")).toBeVisible()
  const tab = page.getByTestId("panel-tab-experiments")
  await expect(tab).toBeVisible()
  await tab.click()
  return page
}

/** Open the project's detail tab and the workspace it launches. */
async function openExperiments(): Promise<Page> {
  const page = await openList()
  await page.getByTestId("experiment-row-trial").click()
  await expect(page.getByTestId("experiment-detail")).toContainText("run1")
  const open = page.getByTestId("experiment-workspace")
  await expect(open).toBeVisible()
  await open.click()
  return page
}

/** Real run records, with one shared and one varying configuration value. */
async function seedRuns(): Promise<void> {
  await writeFile(
    join(project, "EXPERIMENTS.md"),
    [
      "| id | server | status |",
      "| --- | --- | --- |",
      "| trial | local | RUNNING |",
      "| baseline | local | COMPLETED |",
      "",
    ].join("\n"),
  )
  for (const experiment of ["trial", "baseline"]) {
    for (const n of [1, 2, 3]) {
      const dir = join(project, "results", experiment, `run${n}`)
      await mkdir(dir, { recursive: true })
      const loss = experiment === "trial" ? n : n + 3
      await writeFile(join(dir, "metrics.csv"), `step,loss,accuracy\n1,1,0.2\n2,0.${loss},0.7\n`)
      await writeFile(join(dir, "config.json"), JSON.stringify({ rate: n, batch: 16 }))
      await writeFile(
        join(dir, "run.json"),
        JSON.stringify({
          status: experiment === "trial" ? "RUNNING" : "COMPLETED",
          startedAt: `2026-03-0${n}T00:00:00Z`,
        }),
      )
    }
  }
}

test("Tracking workspace compares run configurations and keeps tags and notes", async () => {
  await seedRuns()
  const page = await openExperiments()
  await page.getByTestId("tracking-runs").click()
  const runs = page.getByTestId("run-comparison")
  const table = runs.getByTestId("comparison-config")
  await expect(table).toContainText("rate")
  await expect(table).toContainText("batch")
  await runs.getByRole("checkbox", { name: "Differences only" }).check()
  await expect(table).not.toContainText("batch")
  await expect(table).toContainText("rate")
  const edit = runs.getByRole("button", { name: "Edit tags and note for run1" })
  await edit.click()
  await runs.getByLabel("Tags (comma-separated)").fill("reference")
  await runs.getByRole("textbox", { name: "Note", exact: true }).fill("Longer schedule")
  await runs.getByRole("button", { name: "Save", exact: true }).click()
  await expect(runs).toContainText("reference")
  await page.getByTestId("tracking-curves").click()
  await page.getByTestId("tracking-runs").click()
  await edit.click()
  await expect(runs.getByRole("textbox", { name: "Note", exact: true })).toHaveValue(
    "Longer schedule",
  )
})

test("Tracking workspace compares live curves and analyses parameter effects", async () => {
  await seedRuns()
  const page = await openExperiments()
  await page.getByTestId("tracking-curves").click()
  await page.getByTestId("curve-metric").selectOption("loss")
  const chart = page.getByTestId("curve-chart")
  const paths = chart.locator("path.recharts-line-curve")
  await expect(paths).toHaveCount(3)
  await appendFile(join(project, "results/trial/run1/metrics.csv"), "3,0.05,0.9\n")
  await expect
    .poll(
      async () =>
        paths.evaluateAll((lines) =>
          lines.some((line) => /M.+L.+L/.test(line.getAttribute("d") ?? "")),
        ),
      { timeout: 15000 },
    )
    .toBe(true)
  await page.getByTestId("curve-aggregate").selectOption("mean")
  await expect(paths).toHaveCount(1)
  await page.getByTestId("curve-band").selectOption("std")
  await expect(chart.locator("path.recharts-area-area")).toBeVisible()
  // Stub only the OS save dialog. Chromium renders the plot and the app writes the output.
  if (!app) throw Error("No running desktop app")
  for (const format of ["PNG", "CSV"]) {
    const target = join(dataDir, `loss.${format.toLowerCase()}`)
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    }, target)
    await page.getByRole("button", { name: `Export ${format}`, exact: true }).click()
    await expect
      .poll(async () =>
        readFile(target).then(
          (bytes) => bytes.length,
          () => 0,
        ),
      )
      .toBeGreaterThan(24)
    const bytes = await readFile(target)
    if (format === "PNG") {
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a")
      expect(bytes.readUInt32BE(16)).toBeGreaterThan(100)
    } else expect(bytes.toString()).toContain("loss,Mean,3,0.05")
  }
  await page.getByTestId("tracking-analysis").click()
  await page.getByTestId("advanced-metric").selectOption("loss")
  await expect(page.getByTestId("advanced-heatmap")).toBeVisible()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "Distribution", exact: true }).click()
  await expect(page.getByTestId("advanced-distribution")).toBeVisible()
  await dialog.getByRole("button", { name: "Parallel coordinates", exact: true }).click()
  await expect(page.getByTestId("advanced-parallel")).toBeVisible()
  await dialog.getByRole("button", { name: "Parameter importance", exact: true }).click()
  await expect(page.getByTestId("advanced-importance")).toContainText("rate")
})

test("Tracking workspace reopens a report comparing two experiments", async () => {
  await seedRuns()
  const page = await openExperiments()
  await page.getByTestId("tracking-reports").click()
  const name = "Learning curves"
  await page.getByTestId("report-title").fill(name)
  await page.getByTestId("report-include-baseline").check()
  await page.getByTestId("report-add-figure").click()
  const chart = page.getByTestId("report-figure-0")
  await expect(chart.locator("path.recharts-line-curve")).toHaveCount(6)
  await page.getByTestId("report-save").click()
  const picker = page.getByTestId("report-picker")
  await expect(picker).toContainText(name)
  await page.getByTestId("tracking-runs").click()
  await page.getByTestId("tracking-reports").click()
  await picker.selectOption({ label: name })
  await expect(chart.locator("path.recharts-line-curve")).toHaveCount(6)
})

test("Tracking workspace renders a fixture agent's figure from real measurements", async () => {
  await seedRuns()
  const page = await openExperiments()
  const agent = join(dataDir, "fixture-agent")
  const answer = { answer: "Loss chart", metric: "loss", stat: "last", chart: "line" }
  await writeFile(agent, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(answer)}'\n`, { mode: 0o755 })
  const server = connectServer(dataDir)
  await server.client.settings.updateAgents.mutate({
    defaultAgentId: "claude-code",
    executableOverrides: { "claude-code": agent },
  })
  server.close()
  await page.getByTestId("tracking-assistant").click()
  await page.getByLabel("Ask about this experiment").fill("Plot loss by step for all three runs.")
  await page.getByRole("button", { name: "Ask", exact: true }).click()
  await expect(page.getByTestId("experiment-answer")).toContainText("Loss chart")
  await expect(
    page.getByTestId("experiment-answer-chart").locator("path.recharts-line-curve"),
  ).toHaveCount(3)
})

test("Tracking workspace shows a selected run's saved image and terminal output", async () => {
  await seedRuns()
  const dir = join(project, "results/trial/run1")
  await writeFile(
    join(dir, "frame.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  )
  await writeFile(join(dir, "pi-lab.log"), "Frame 42 saved\n")
  const page = await openExperiments()
  await page.getByTestId("tracking-media").click()
  await page.getByLabel("Media run").selectOption("run1")
  await expect(page.getByTestId("experiment-media-preview")).toHaveJSProperty("naturalWidth", 1)
  await expect(page.getByTestId("experiment-run-logs")).toContainText("Frame 42 saved")
})

test("Tracking workspace saves optional alerts for this project", async () => {
  await seedRuns()
  const page = await openExperiments()
  await page.getByTestId("tracking-alerts").click()
  const failed = page.getByRole("checkbox", { name: "Run failed" })
  await expect(failed).not.toBeChecked()
  await failed.check()
  await page.getByRole("button", { name: "Save alerts" }).click()
  await expect(page.getByText("Alerts saved", { exact: true })).toBeVisible()
  await page.getByTestId("tracking-runs").click()
  await page.getByTestId("tracking-alerts").click()
  await expect(failed).toBeChecked()
  await expect(page.getByRole("checkbox", { name: "Run completed" })).not.toBeChecked()
})

test("Tracking overview finds, archives and restores experiments across projects", async () => {
  await seedRuns()
  const other = join(dataDir, "other")
  await promisify(execFile)("git", ["init", "-b", "main", other])
  const index = join(other, "EXPERIMENTS.md")
  const markdown = "| id | server | status |\n| --- | --- | --- |\n| control | local | FAILED |\n"
  await writeFile(index, markdown)
  const page = await openList()
  const server = connectServer(dataDir)
  await server.client.projects.open.mutate({ path: other })
  server.close()
  await expect(page.getByTestId("experiment-overview")).toBeVisible()
  await page.getByTestId("experiment-overview").click()
  const view = page.getByTestId("tracking-overview")
  const rows = view.getByRole("table").locator("tbody tr")
  await expect(rows).toHaveCount(3)
  await view.getByRole("button", { name: "Experiment", exact: true }).click()
  await expect(rows.first()).toContainText("baseline")
  // Every control of the table is in one row, with the project first.
  const controls = [
    view.getByLabel("Project", { exact: true }),
    view.getByRole("button", { name: "Active", exact: true }),
    view.getByRole("searchbox"),
    view.getByRole("button", { name: "Filter", exact: true }),
  ]
  const boxes = await Promise.all(controls.map((control) => control.boundingBox()))
  const middles = boxes.map((box) => (box ? box.y + box.height / 2 : 0))
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(3)
  expect(boxes.map((box) => box?.x)).toEqual(
    boxes.map((box) => box?.x).sort((a, b) => (a ?? 0) - (b ?? 0)),
  )
  // A dragged column edge changes that column, and the width is kept.
  const header = view.getByRole("columnheader", { name: "Machine" })
  const before = (await header.boundingBox())?.width ?? 0
  const edge = await view.getByTestId("experiment-column-machine").boundingBox()
  if (!edge) throw Error("No column edge")
  await page.mouse.move(edge.x + 3, edge.y + 10)
  await page.mouse.down()
  await page.mouse.move(edge.x + 63, edge.y + 10, { steps: 4 })
  await page.mouse.up()
  await expect
    .poll(async () => Math.round((await header.boundingBox())?.width ?? 0))
    .toBe(Math.round(before) + 60)
  await page.getByRole("button", { name: "Close", exact: true }).click()
  await page.getByTestId("experiment-overview").click()
  await expect
    .poll(async () => Math.round((await header.boundingBox())?.width ?? 0))
    .toBe(Math.round(before) + 60)
  const search = view.getByRole("searchbox")
  await search.fill("other")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("control")
  await search.clear()
  await view.getByRole("button", { name: "Filter", exact: true }).click()
  await view.getByRole("button", { name: "FAILED", exact: true }).click()
  await expect(rows).toHaveCount(1)
  // Escape closes the filter panel, then the right-click menu, and leaves the window open.
  await page.keyboard.press("Escape")
  await expect(view.getByTestId("experiment-filter")).toHaveCount(0)
  await rows.first().click({ button: "right" })
  const menu = page.getByRole("menu", { name: "control" })
  await expect(menu.getByRole("menuitem", { name: "Start", exact: true })).toBeEnabled()
  await expect(menu.getByRole("menuitem", { name: "Reveal in Finder" })).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)
  await expect(view).toBeVisible()
  await view.getByRole("button", { name: "Archive control", exact: true }).click()
  await expect(view.getByRole("button", { name: "control", exact: true })).toHaveCount(0)
  await view.getByRole("button", { name: "Archived", exact: true }).click()
  const restore = view.getByRole("button", { name: "Restore control", exact: true })
  await restore.click()
  await expect(restore).toHaveCount(0)
  await view.getByRole("button", { name: "Active", exact: true }).click()
  await expect(view.getByRole("button", { name: "control", exact: true })).toBeVisible()
  expect(await readFile(index, "utf8")).toBe(markdown)
})

test("Experiments opens from the main sidebar with running experiments first", async () => {
  await seedRuns()
  await writeFile(
    join(project, "results/baseline/run3/run.json"),
    JSON.stringify({ status: "COMPLETED", startedAt: Date.now() }),
  )
  const page = await openList()
  const entry = page.locator('[data-testid="science-nav-item"][data-science-tab="experiments"]')
  await expect(entry).toBeVisible({ timeout: 3000 })
  await entry.click()
  const view = page.getByTestId("tracking-overview")
  await expect(view.locator("tbody tr").first()).toContainText("trial")
  await view.getByRole("button", { name: "trial", exact: true }).click()
  await expect(page.getByTestId("experiment-detail")).toContainText("run1")
})
