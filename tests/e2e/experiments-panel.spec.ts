import { execFile } from "node:child_process"
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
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

/** A click on an experiment opens Analysis with its folder open, marked and in view. */
async function openInAnalysis(page: Page, id: string): Promise<void> {
  await page.getByTestId(`experiment-row-${id}`).click()
  await expect(page.getByTestId("science-analysis")).toBeVisible()
  await expectFolder(page, id)
}

/** The experiment's folder is the marked row of the file list. */
async function expectFolder(page: Page, id: string): Promise<void> {
  const row = page.getByTestId("analysis-files-list").locator('[aria-current="true"]')
  await expect(row).toHaveText(id)
  await expect(row).toHaveAttribute("aria-expanded", "true")
  await expect(row).toBeInViewport()
}

test("A click on an experiment opens Analysis on its folder, which works like any other", async () => {
  await seedExperiment("EXPERIMENTS.md", "results")
  // Enough other experiments that the folder starts out of view.
  for (let n = 1; n <= 40; n++) {
    const dir = join(project, "results", `other-${String(n).padStart(2, "0")}`)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "metrics.csv"), "step,loss\n1,1\n")
  }
  const page = await openExperiments()
  await openInAnalysis(page, "trial")
  await expect(page.getByTestId("analysis-structure")).toHaveValue("folders")
  await expect(page.getByTestId("panel-tab-experiment:trial")).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath("experiment-in-analysis.png") })
  await page.locator('[data-folder="trial/run1"]').click()
  await page.locator('[data-rel-path="results/trial/run1/metrics.csv"]').click()
  await expect(
    page.getByTestId("analysis-preview-column").getByTitle("results/trial/run1/metrics.csv"),
  ).toBeVisible()
  // The user can close the folder. Another structure marks its own row for it.
  await page.locator('[data-folder="trial"]').click()
  await expect(page.locator('[data-folder="trial"]')).toHaveAttribute("aria-expanded", "false")
  await page.getByTestId("analysis-structure").selectOption("one-folder-per-experiment")
  await expect(page.locator('[data-experiment="trial"][aria-current="true"]')).toHaveText("trial")
})

test("An experiment without results opens Analysis with a notice, and opens its folder once it has files", async () => {
  await seedExperiment("EXPERIMENTS.md", "results")
  await appendFile(
    join(project, "EXPERIMENTS.md"),
    "| planned | Next trial | local | PLANNED | | | |\n",
  )
  const page = await openExperiments()
  await page.getByTestId("experiment-row-planned").click()
  await expect(page.getByTestId("science-analysis")).toBeVisible()
  await expect(page.getByTestId("analysis-no-files")).toContainText("planned")
  await page.screenshot({ path: test.info().outputPath("no-files.png") })
  await mkdir(join(project, "results/planned"), { recursive: true })
  await writeFile(join(project, "results/planned/metrics.csv"), "step,loss\n1,1\n")
  await page.getByTestId("project-item").filter({ hasText: "example" }).click()
  await page.getByTestId("panel-tab-experiments").click()
  await openInAnalysis(page, "planned")
  await expect(page.getByTestId("analysis-no-files")).toHaveCount(0)
})

for (const linked of [false, true])
  test(`A click finds the experiment's folder when its path differs from the list${linked ? ", with linked results" : ""}`, async () => {
    await seedExperiment("EXPERIMENTS.md", "results")
    // One without run files, one named in another case.
    await appendFile(
      join(project, "EXPERIMENTS.md"),
      "| nested | Nested | local | DONE | | | |\n| Upper | Upper | local | DONE | | | |\n",
    )
    await mkdir(join(project, "results/group/nested"), { recursive: true })
    await writeFile(join(project, "results/group/nested/config.json"), "{}\n")
    await writeFile(join(project, "results/group/nested/notes.txt"), "notes\n")
    await mkdir(join(project, "results/group/upper"), { recursive: true })
    await writeFile(join(project, "results/group/upper/config.json"), "{}\n")
    if (linked) {
      await mkdir(join(project, "data"))
      await rename(join(project, "results"), join(project, "data/out"))
      await symlink("data/out", join(project, "results"))
    }
    const page = await openExperiments()
    for (const [id, folder] of [
      ["trial", "trial"],
      ["nested", "nested"],
      ["Upper", "upper"],
    ] as const) {
      await page.getByTestId(`experiment-row-${id}`).click()
      await expect(page.getByTestId("science-analysis")).toBeVisible()
      await expectFolder(page, folder)
      await expect(page.getByTestId("analysis-no-files")).toHaveCount(0)
      await page.getByTestId("project-item").filter({ hasText: "example" }).click()
      await page.getByTestId("panel-tab-experiments").click()
    }
  })

test("Experiments opens results from manually configured paths", async () => {
  await seedExperiment("runs.md", "measurements")
  const page = await openExperiments()
  await page.getByRole("button", { name: "Experiment settings", exact: true }).click()
  await page.getByLabel("Experiments file", { exact: true }).fill("runs.md")
  await page.getByLabel("Results folder", { exact: true }).fill("measurements")
  await page.getByRole("button", { name: "Save settings", exact: true }).click()
  await openInAnalysis(page, "trial")
})

test("Experiments waits for confirmation before using a fixture agent's proposed paths", async () => {
  await seedExperiment("ledger.md", "samples")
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
  await openInAnalysis(page, "trial")
})

test("The agent button opens a session in Project to go through the experiment (stand-in agent)", async () => {
  await seedExperiment("EXPERIMENTS.md", "results")
  const page = await openExperiments()
  const agent = join(dataDir, "stand-in-agent")
  const received = join(dataDir, "received.txt")
  await writeFile(agent, `#!/bin/sh\nprintf '%s\\n' "$@" > '${received}'\necho ready\nexec cat\n`, {
    mode: 0o755,
  })
  const server = connectServer(dataDir)
  await server.client.settings.updateAgents.mutate({
    defaultAgentId: "claude-code",
    executableOverrides: { "claude-code": agent },
  })
  server.close()
  await page.getByTestId("science-nav-item").filter({ hasText: "Experiments" }).click()
  const button = page.getByRole("button", { name: "Ask agent trial", exact: true })
  await button.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath("agent-button.png") })
  await button.click()
  await expect(page.getByTestId("right-sidebar")).toBeVisible()
  await expect(page.getByTestId("central-tab")).toContainText("trial")
  await expect
    .poll(() => readFile(received, "utf8").catch(() => ""), { timeout: 15000 })
    .toContain("I'd like to go through this experiment together.")
  const prompt = await readFile(received, "utf8")
  expect(prompt).toContain("Experiment: trial")
  expect(prompt).toContain("Results: results/trial")
  await page.screenshot({ path: test.info().outputPath("agent-session.png") })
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
  await openInAnalysis(page, "baseline")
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
  await expectFolder(page, "trial")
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
