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
async function openExperiments(): Promise<Page> {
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

/** Seed a running experiment with real files in the selected layout. */
async function seedExperiment(index: string, folder: string): Promise<string> {
  await writeFile(join(project, "train.py"), "print('training sample')\n")
  const git = (args: string[]) => promisify(execFile)("git", ["-C", project, ...args])
  await git(["add", "train.py"])
  await git([
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-m",
    "Training script",
  ])
  const sha = (await git(["rev-parse", "HEAD"])).stdout.trim()
  await writeFile(
    join(project, index),
    [
      "| id | title | server | status | parents | code | commit |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      `| trial | First trial | local | RUNNING | initial-model | train.py | ${sha} |`,
      "",
    ].join("\n"),
  )
  const run = join(project, folder, "trial/run1")
  await mkdir(run, { recursive: true })
  await writeFile(
    join(run, "run.json"),
    JSON.stringify({
      status: "RUNNING",
      startedAt: new Date().toISOString(),
      phases: ["train", "eval"],
      branch: "main",
      command: "python train.py",
    }),
  )
  await writeFile(join(run, "run.log"), "training epoch 3\n")
  const csv = join(run, "metrics.csv")
  await writeFile(csv, "step,loss\n1,0.75\n2,0.25\n")
  return csv
}

/** Check that a new measurement updates the open chart without a manual refresh. */
async function checkLiveCurve(page: Page, id: string, csv: string): Promise<void> {
  await page.getByTestId(`experiment-row-${id}`).click()
  await expect(page.getByTestId(`panel-tab-experiment:${id}`)).toHaveAttribute(
    "aria-selected",
    "true",
  )
  const detail = page.getByTestId("experiment-detail")
  await expect(detail).toContainText(/running/i)
  const chart = detail.getByTestId("experiment-metric-loss")
  await expect(chart).toBeVisible()
  const line = chart.locator("path.recharts-line-curve")
  await expect(line).toHaveAttribute("d", /M.+L/)
  const original = await line.getAttribute("d")
  const latest = detail.getByTestId("experiment-value-loss")
  await expect(latest).toHaveText("0.25")
  await appendFile(csv, "3,0.125\n")
  await expect(latest).toHaveText("0.125", { timeout: 15000 })
  await expect(line).toHaveAttribute("d", /M.+L.+L/)
  expect(await line.getAttribute("d")).not.toBe(original)
}

test("Experiments shows a running experiment and refreshes its live loss curve", async () => {
  const csv = await seedExperiment("EXPERIMENTS.md", "results")
  const page = await openExperiments()
  await checkLiveCurve(page, "trial", csv)
  const detail = page.getByTestId("experiment-detail")
  await expect(detail).toContainText("First trial")
  await expect(detail).toContainText("initial-model")
  await expect(detail).toContainText("eval")
  await expect(detail).toContainText("python train.py")
  await expect(detail.getByTestId("experiment-history")).toContainText("run1")
  for (const [button, content] of [
    ["Logs", "training epoch 3"],
    ["Code", "print('training sample')"],
    ["Diff", "+print('training sample')"],
  ] as const) {
    await detail.getByRole("button", { name: button, exact: true }).click()
    await expect(detail).toContainText(content)
  }
  const tab = page.getByTestId("panel-tab-experiment:trial")
  await tab.hover()
  await page.getByTestId("panel-tab-close-experiment:trial").click()
  await expect(tab).toHaveCount(0)
})

test("Experiments reads live curves from manually configured paths", async () => {
  const csv = await seedExperiment("runs.md", "measurements")
  const page = await openExperiments()
  await page.getByRole("button", { name: "Experiment settings", exact: true }).click()
  await page.getByLabel("Experiments file", { exact: true }).fill("runs.md")
  await page.getByLabel("Results folder", { exact: true }).fill("measurements")
  await page.getByRole("button", { name: "Save settings", exact: true }).click()
  await checkLiveCurve(page, "trial", csv)
})

test("Experiments waits for confirmation before using a fixture agent's proposed paths", async () => {
  const csv = await seedExperiment("ledger.md", "samples")
  const page = await openExperiments()
  const agent = join(dataDir, "discovery-agent")
  const proposal = {
    runsFile: "ledger.md",
    resultsFolder: "samples",
    structure: "experiment-run",
    details: "Loss in CSV files.",
  }
  await writeFile(agent, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(proposal)}'\n`, {
    mode: 0o755,
  })
  const server = connectServer(dataDir)
  await server.client.settings.updateAgents.mutate({
    defaultAgentId: "claude-code",
    executableOverrides: { "claude-code": agent },
  })
  server.close()
  await page.getByRole("button", { name: "Experiment settings", exact: true }).click()
  await page.getByRole("button", { name: "Find with agent", exact: true }).click()
  await expect(page.getByLabel("Experiments file", { exact: true })).toHaveValue("ledger.md")
  await expect(page.getByLabel("Results folder", { exact: true })).toHaveValue("samples")
  await expect(page.getByText(proposal.details)).toBeVisible()
  await expect(page.getByTestId("experiment-row-trial")).toHaveCount(0)
  await page.getByRole("button", { name: "Apply suggestion", exact: true }).click()
  await checkLiveCurve(page, "trial", csv)
})

test("Experiments follows a new live run in the starter template", async () => {
  const page = await openExperiments()
  await page.getByRole("button", { name: "Experiment settings", exact: true }).click()
  await page.getByRole("button", { name: "Create template", exact: true }).click()
  const row = page.getByTestId("experiment-row-baseline")
  await expect(row).toContainText(/planned/i)
  const index = join(project, "EXPERIMENTS.md")
  const csv = join(project, "results/baseline/run1/metrics.csv")
  expect((await readFile(csv, "utf8")).trim()).toBe("step,loss")
  await appendFile(csv, "1,0.75\n2,0.25\n")
  await writeFile(index, (await readFile(index, "utf8")).replace("PLANNED", "RUNNING"))
  await checkLiveCurve(page, "baseline", csv)
})

/** Exercise the bundled wrapper without calling an agent. One status is shown. */
test("Experiments shows the wrapper's final status while the agent's Markdown update is pending", async () => {
  const index = join(project, "EXPERIMENTS.md")
  const markdown = "| id | server | status |\n| --- | --- | --- |\n| trial | local | RUNNING |\n"
  await writeFile(index, markdown)
  const page = await openExperiments()
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-experiments").click()
  const toggle = page.getByTestId("settings-experiment-wrapper")
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  const wrapper = join(desktop, "resources/skills/register-experiment/pilab")
  await promisify(execFile)(
    process.execPath,
    [
      wrapper,
      "track",
      "results/trial/run1",
      "--",
      process.execPath,
      "-e",
      "console.log('step=1 loss=0.5')",
    ],
    { cwd: project },
  )
  expect(await readFile(index, "utf8")).toBe(markdown)
  await page.getByTestId("settings-back").click()
  await page.getByTestId("project-item").filter({ hasText: "example" }).click()
  await page.getByTestId("panel-tab-experiments").click()
  const row = page.getByTestId("experiment-row-trial")
  await expect(row).toContainText("COMPLETED", { timeout: 15000 })
  await expect(row).not.toContainText("RUNNING")
  await expect(page.getByTestId("experiments-list").getByRole("alert")).toHaveCount(0)
  await row.click()
  await expect(page.getByTestId("experiment-value-loss")).toHaveText("0.5")
})

test("Experiments remembers project wrapper overrides and restores the global setting", async () => {
  const page = await openExperiments()
  const settings = page.getByRole("button", { name: "Experiment settings", exact: true })
  const wrapper = page.getByTestId("project-experiment-wrapper")
  await settings.click()
  await expect(wrapper).toHaveValue("global")
  for (const value of ["enabled", "disabled", "global"]) {
    await wrapper.selectOption(value)
    await page.getByRole("button", { name: "Save settings", exact: true }).click()
    await expect(settings).toHaveAttribute("aria-expanded", "false")
    await settings.click()
    await expect(wrapper).toHaveValue(value)
  }
  await page.getByText("Optional code changes", { exact: true }).click()
  await expect(page.getByLabel("Agent prompt", { exact: true })).toHaveValue(
    /enhance-experiment-tracking\/SKILL.md/,
  )
  await expect(page.getByRole("button", { name: "Remote monitoring", exact: true })).toBeVisible()
})

test("All experiments finds by description, keeps flags and hidden columns and opens a report in Analysis", async () => {
  await seedExperiment("EXPERIMENTS.md", "results")
  await writeFile(join(project, "results/trial/report.html"), "<h1>Trial report</h1>\n")
  const page = await openExperiments()
  await page.getByTestId("experiment-overview").click()
  const overview = page.getByTestId("tracking-overview")
  const row = overview.getByRole("row").filter({ hasText: "trial" })
  await expect(row).toBeVisible()
  await expect(row.locator('[data-column="started"]')).toHaveText(/\d\d\D\d\d\D\d\d\D+\d\d:\d\d/)
  const search = overview.getByRole("searchbox")
  await search.fill("frst tral")
  await expect(row).toBeVisible()
  await search.fill("absent")
  await expect(row).toHaveCount(0)
  await search.fill("")
  // All columns fit, so the pin covers no other header.
  const table = overview.getByRole("table")
  expect(
    await table.evaluate((node) => node.scrollWidth <= (node.parentElement?.clientWidth ?? 0)),
  ).toBe(true)
  await page.screenshot({ path: test.info().outputPath("all-columns.png") })
  await overview.getByRole("button", { name: "Columns" }).click()
  await overview.getByRole("menuitemcheckbox", { name: "Machine" }).click()
  await expect(overview.getByRole("columnheader", { name: "Machine" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(overview.getByRole("menu")).toHaveCount(0)
  await expect(overview).toBeVisible()
  const star = row.getByRole("button", { name: "Star trial" })
  await star.click()
  await expect(star).toHaveAttribute("aria-pressed", "true")
  await page.screenshot({ path: test.info().outputPath("overview.png") })
  await page.reload()
  await page.getByTestId("project-item").filter({ hasText: "example" }).click()
  await page.getByTestId("panel-tab-experiments").click()
  await page.getByTestId("experiment-overview").click()
  await expect(row).toBeVisible()
  await expect(overview.getByRole("columnheader", { name: "Machine" })).toHaveCount(0)
  await expect(star).toHaveAttribute("aria-pressed", "true")
  await row.getByRole("button", { name: "Report trial: report.html" }).click()
  await expect(page.frameLocator("iframe").getByText("Trial report")).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("report.png") })
})
