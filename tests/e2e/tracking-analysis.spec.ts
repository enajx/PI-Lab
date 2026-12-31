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
  type Page,
  test,
} from "./fixtures/playwright"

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

/** The same filenames occur in both runs. Only run1 contains the checked values. */
test("Tracking opens the chosen run in Analysis and queries its SQLite table", async () => {
  await writeFile(
    join(project, "EXPERIMENTS.md"),
    "| id | server | status |\n| --- | --- | --- |\n| trial | local | COMPLETED |\n",
  )
  for (const n of [1, 2]) {
    const run = join(project, "results/trial", `run${n}`)
    await mkdir(run, { recursive: true })
    await promisify(execFile)("sqlite3", [
      join(run, "runs.db"),
      `CREATE TABLE samples(step, loss); INSERT INTO samples VALUES(1,${n}),(2,10);`,
    ])
    await writeFile(join(run, "metrics.csv"), `phase,description\ntrain,source-${n}\n`)
    const arr = Buffer.alloc(96)
    arr.write("\x93NUMPY\x01\x00", "latin1")
    arr.writeUInt16LE(70, 8)
    arr.write(`${"{'descr': '<f8', 'fortran_order': False, 'shape': (1, 2), }".padEnd(69)}\n`, 10)
    arr.writeDoubleLE(n * 100 + 43, 80)
    arr.writeDoubleLE(0, 88)
    await writeFile(join(run, "sample.npy"), arr)
  }
  const page = await openExperiments()
  async function openFile(filename: string) {
    await page.getByTestId("experiment-row-trial").click()
    const open = page.getByTestId("experiment-workspace")
    await expect(open).toBeVisible()
    await open.click()
    await page.getByTestId("tracking-files").click()
    await page
      .getByRole("button", {
        name: `Open in Analysis: results/trial/run1/${filename}`,
        exact: true,
      })
      .click()
    await expect(page.getByTestId("science-analysis")).toBeVisible()
  }
  /** The Project view comes back on the experiment's own tab. */
  async function backToExperiments() {
    await page.getByTestId("project-item").click()
    await page.getByTestId("panel-tab-experiments").click()
  }
  await openFile("runs.db")
  await expect(page.getByTestId("analysis-preview-dataset")).toContainText("samples")
  await page.getByTestId("analysis-sql-toggle").click()
  await page.getByTestId("analysis-sql-input").fill("SELECT sum(loss) AS total_loss FROM samples")
  await page.getByTestId("analysis-sql-run").click()
  await expect(page.getByTestId("analysis-sql-results")).toContainText("11")
  await backToExperiments()
  await openFile("metrics.csv")
  await expect(
    page
      .getByTestId("analysis-table-scroll")
      .filter({ visible: true })
      .getByTestId("analysis-preview-table"),
  ).toContainText("source-1")
  await backToExperiments()
  await openFile("sample.npy")
  await expect(page.getByTestId("analysis-preview-array")).toContainText("143")
})
