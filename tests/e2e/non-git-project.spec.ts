import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { openAnalysisExperiment } from "./fixtures/analysis"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

let app: ElectronApplication
let dataDir: string
let folderDir: string

async function createPlainFolder(dir: string): Promise<void> {
  await mkdir(join(dir, "results", "data"), { recursive: true })
  await writeFile(join(dir, "README.md"), "# Plain folder\n\nFiles still work.\n")
  await writeFile(join(dir, "TODO.md"), "# TODO\n\n- [ ] Folder task\n")
  await writeFile(join(dir, "results", "data", "metrics.csv"), "epoch,label\n0,start\n1,end\n")
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-non-git-"))
  folderDir = join(dataDir, "plain-folder")
  await createPlainFolder(folderDir)

  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: folderDir,
      PI_LAB_TEST_AGENT_ID: "test-echo",
    },
  })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("plain folders work and Git features unlock after Initialize Git", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })

  const projectItem = window.getByTestId("project-item")
  await expect(projectItem).toContainText("plain-folder", { timeout: 30_000 })
  await projectItem.click()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })

  const notice = window.getByTestId("non-git-project-notice")
  await expect(notice).toContainText("This project is not git tracked.")
  await expect(window.getByTestId("project-view-plan-research")).toBeEnabled()
  await expect(window.getByTestId("project-view-fetch-experiments")).toHaveCount(0)

  await window.getByTestId("right-sidebar-pin").click()
  await expect(window.getByTestId("pin-menu-tab-changes")).toBeDisabled()
  await expect(window.getByTestId("pin-menu-tab-changes")).toHaveAttribute(
    "data-feature-help",
    /Initialize Git/,
  )
  await window.keyboard.press("Escape")

  await window.getByTestId("panel-tab-files").click()
  await window.getByTestId("file-tree-file").filter({ hasText: "README.md" }).click()
  await expect(window.getByTestId("editor-buffer")).toContainText("Files still work")

  await window.getByTestId("central-new-terminal").click()
  await expect(window.getByTestId("terminal")).toBeVisible({ timeout: 30_000 })

  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()
  const newSession = window.getByTestId("new-agent-dialog")
  await expect(newSession.getByLabel("Worktree", { exact: true })).toBeDisabled()
  await expect(newSession.getByLabel("Test Echo")).toBeChecked()
  await newSession.getByRole("button", { name: "Start agent" }).click()
  await expect(window.locator('[data-testid="terminal"]:visible')).toContainText("AGENT-UI-OK", {
    timeout: 30_000,
  })

  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByText("Folder task")).toBeVisible()

  await window.locator('[data-testid="science-nav-item"][data-science-tab="analysis"]').click()
  await expect(window.getByTestId("science-analysis")).toBeVisible({ timeout: 30_000 })
  await openAnalysisExperiment(window, "data")
  await expect(
    window.locator('[data-testid="analysis-file"][data-rel-path="results/data/metrics.csv"]'),
  ).toBeVisible({ timeout: 30_000 })

  await projectItem.click()
  await window.getByRole("button", { name: "Initialize Git" }).click()
  await expect
    .poll(async () =>
      access(join(folderDir, ".git")).then(
        () => true,
        () => false,
      ),
    )
    .toBe(true)
  await expect(notice).toBeHidden({ timeout: 30_000 })
  await expect(window.getByTestId("project-view-plan-research")).toBeEnabled()

  await window.getByTestId("right-sidebar-pin").click()
  await expect(window.getByTestId("pin-menu-tab-changes")).toBeEnabled()
  await window.keyboard.press("Escape")

  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()
  await expect(
    window.getByTestId("new-agent-dialog").getByLabel("Worktree", { exact: true }),
  ).toBeEnabled()
})

test("the Initialize Git notice uses the theme accent", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  const notice = window.getByTestId("non-git-project-notice")
  await expect(notice).toBeVisible()
  await expect(
    window.getByTestId("project-view").getByTestId("non-git-project-notice"),
  ).toHaveCount(0)
  const colors = await notice
    .getByRole("button", { name: "Initialize Git" })
    .evaluate((element) => {
      const box = element.closest('[role="status"]')?.getBoundingClientRect()
      if (!box) throw new Error("Git prompt should appear in a status notification")
      const lowerRight = innerWidth - box.right <= 32 && innerHeight - box.bottom <= 48
      const probe = document.createElement("span")
      probe.style.backgroundColor = "color-mix(in oklab, var(--accent-brand) 8%, transparent)"
      element.append(probe)
      const expected = getComputedStyle(probe).backgroundColor
      probe.remove()
      return { actual: getComputedStyle(element).backgroundColor, expected, lowerRight }
    })
  expect(colors.lowerRight).toBe(true)
  expect(colors.actual).toBe(colors.expected)
  await notice.getByRole("button", { name: "Initialize Git" }).click()
  await expect
    .poll(() =>
      access(join(folderDir, ".git")).then(
        () => true,
        () => false,
      ),
    )
    .toBe(true)
  await expect(notice).toBeHidden()
})

test("the Initialize Git icon and button follow a custom accent", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.evaluate(() => localStorage.setItem("pi-lab.appAccent.default", "#2266cc"))
  await window.reload()
  await window.getByTestId("project-item").click()
  const notice = window.getByTestId("non-git-project-notice")
  const colors = await notice.getByRole("button", { name: "Initialize Git" }).evaluate((button) => {
    const probe = document.createElement("span")
    probe.style.backgroundColor = "color-mix(in oklab, var(--primary) 8%, transparent)"
    probe.style.borderColor = "color-mix(in oklab, var(--primary) 35%, transparent)"
    button.append(probe)
    const background = getComputedStyle(probe).backgroundColor
    const border = getComputedStyle(probe).borderColor
    probe.remove()
    return {
      background: getComputedStyle(button).backgroundColor,
      border: getComputedStyle(button).borderColor,
      expected: { background, border },
    }
  })
  expect(colors.background).toBe(colors.expected.background)
  expect(colors.border).toBe(colors.expected.border)
  await expect(notice.locator("svg").first()).toHaveCSS("color", "rgb(34, 102, 204)")
})

test("a plain folder supports two live agents without initializing Git", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await expect(window.getByTestId("non-git-project-notice")).toBeVisible()
  const terminal = window.locator('[data-testid="terminal"][data-input-kind="agent"]:visible')
  let previous = ""
  for (let count = 1; count <= 2; count++) {
    await window.getByTestId("central-add-menu").click()
    await window.getByTestId("central-add-agent").click()
    const dialog = window.getByTestId("new-agent-dialog")
    await dialog.locator("label", { hasText: "Test Activity" }).click()
    await dialog.getByRole("button", { name: "Start agent" }).click()
    await expect(dialog).toBeHidden()
    await expect(terminal).not.toHaveAttribute("data-session-id", previous)
    await expect(terminal).toContainText("AGENT-ACTIVE")
    previous = (await terminal.getAttribute("data-session-id")) ?? ""
    expect(previous).toBeTruthy()
  }
  await expect(access(join(folderDir, ".git"))).rejects.toMatchObject({ code: "ENOENT" })
})
