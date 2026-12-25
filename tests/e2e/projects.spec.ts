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
  test,
} from "./fixtures/playwright"

// Uses the real Electron build with a temporary repo and test agent.

const AGENT_MARKER = "AGENT-UI-OK"
const RESEARCH_HEADING = "Photon Drift Study"
const RESEARCH_BODY = "The drift was statistically significant."
const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

const execFileAsync = promisify(execFile)

let app: ElectronApplication
let dataDir: string
let repoDir: string

/** Initialize a throwaway git repo with one commit on `main`. */
async function initRepo(dir: string): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main", dir])
  const run = (args: string[]) => execFileAsync("git", ["-C", dir, ...args])
  await run(["config", "user.email", "test@pi-lab.local"])
  await run(["config", "user.name", "PI Lab Test"])
  await writeFile(join(dir, "README.md"), "# fixture\n")
  // A RESEARCH.md so the right-sidebar Research panel has content to show.
  await writeFile(join(dir, "RESEARCH.md"), `# ${RESEARCH_HEADING}\n\n${RESEARCH_BODY}\n`)
  await run(["add", "."])
  await run(["commit", "-m", "initial"])
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-proj-"))
  repoDir = join(dataDir, "repo")
  await initRepo(repoDir)

  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      // Open the temp repo as a project on load, and launch the deterministic
      // test agent when "Open agent" is clicked (both via renderer query seams).
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
      PI_LAB_TEST_AGENT_ID: "test-echo",
    },
  })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("open a project, launch an agent, and see its changes", async () => {
  const window = await app.firstWindow()

  // Boot gate.
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })

  // The `?openProject` seam opens the repo; it shows up in the sidebar as a
  // single project item (repo folder name is "repo").
  const projectItem = window.getByTestId("project-item")
  await expect(projectItem).toBeVisible({ timeout: 30_000 })
  await expect(projectItem).toContainText("repo")

  // Clicking the project lands DIRECTLY on the rich project view — no intermediate
  // "open agent" page. The right sidebar and the central launcher are both visible.
  await projectItem.click()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("right-sidebar")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("central-launcher")).toBeVisible({ timeout: 30_000 })

  // The standalone add control sits immediately before the direct robot
  // launcher and opens only the agent chooser.
  await expect(
    window.locator('[data-testid="central-add-menu"], [data-testid="central-new-agent"]'),
  ).toHaveCount(2)
  expect(
    await window
      .locator('[data-testid="central-add-menu"], [data-testid="central-new-agent"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid"))),
  ).toEqual(["central-add-menu", "central-new-agent"])
  // The same toolbar is used in narrow session panels.
  const panel = window.getByTestId("central-panel")
  await panel.evaluate((element) => {
    element.style.maxWidth = "200px"
  })
  await window.getByTestId("central-add-menu").click()
  const inPanel = await panel.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    return [...element.querySelectorAll('[role="menu"],[data-testid="editor-settings"]')].every(
      (control) => {
        const rect = control.getBoundingClientRect()
        return rect.left >= bounds.left && rect.right <= bounds.right
      },
    )
  })
  expect(inPanel).toBe(true)
  await panel.evaluate((element) => {
    element.style.maxWidth = ""
  })
  await expect(window.getByTestId("central-add-menu-options").getByRole("menuitem")).toHaveText([
    "Start agent",
  ])
  await expect(window.getByTestId("central-new-terminal")).toBeVisible()
  await expect(window.getByTestId("central-new-markdown")).toBeVisible()
  await window.getByTestId("central-add-menu").click()

  // Project panels explain their purpose in the app-wide hover-help panel.
  await window.getByTestId("panel-tab-todos").hover()
  await expect(window.getByTestId("sidebar-feature-help-label")).toHaveText("TODOs")
  await expect(window.getByTestId("sidebar-feature-help-description")).toHaveText(
    "View the project's selected task Markdown file.",
  )

  // The project view opens on the Summary tab; the Research panel reads RESEARCH.md
  // from the project's main checkout via the `files` router and renders it as markdown.
  await expect(window.getByTestId("panel-tab-summary")).toHaveAttribute("aria-selected", "true")
  await window.getByTestId("right-sidebar-pin").click()
  await window.getByTestId("pin-menu-tab-research").click()
  await window.keyboard.press("Escape")
  await window.getByTestId("panel-tab-research").click()
  const research = window.getByTestId("panel-research")
  await expect(research).toBeVisible()
  await expect(research).toContainText(RESEARCH_HEADING, { timeout: 30_000 })
  await expect(research).toContainText(RESEARCH_BODY)

  // Test Echo is terminal-only. It has no Chat mode.
  await window.getByTestId("launcher-agent").click()
  const newSession = window.getByTestId("new-agent-dialog")
  await expect(newSession).toBeVisible()
  await expect(newSession.getByTestId("start-chat")).toHaveCount(0)
  await expect(newSession.getByLabel("Test Echo")).toBeChecked()
  await newSession.getByRole("button", { name: "Start agent" }).click()

  // With no prior live agent the session policy keeps it in the main checkout →
  // kind "branch", surfaced on the agent tab. (The same badge also appears in the
  // session list, so scope to the central tab's badge to stay unambiguous.)
  const kindBadge = window.getByTestId("central-tab").getByTestId("kind-badge")
  await expect(kindBadge).toBeVisible({ timeout: 30_000 })
  await expect(kindBadge).toHaveAttribute("data-kind", "branch")

  // The agent's marker reaches the ATTACHED terminal — proving sessions.start →
  // attach-mode subscription → xterm all work over the real IPC link.
  const terminal = window.getByTestId("terminal")
  await expect(terminal).toBeVisible()
  await expect(terminal).toContainText(AGENT_MARKER, { timeout: 30_000 })

  // The Code changes panel is hidden by default — reveal it via the View-options
  // menu (gear → toggle "Code changes"), close the menu, then open its tab and
  // write a file the polling panel will pick up as untracked.
  await window.getByTestId("right-sidebar-pin").click()
  await window.getByTestId("right-sidebar-toggle-changes").click()
  await window.keyboard.press("Escape")
  await window.getByTestId("panel-tab-changes").click()
  await expect(window.getByTestId("panel-changes")).toBeVisible()

  await writeFile(join(repoDir, "scratch.txt"), "hello from the agent\n")

  const change = window.getByTestId("change-item").filter({ hasText: "scratch.txt" })
  await expect(change).toBeVisible({ timeout: 30_000 })
  await expect(change).toHaveAttribute("data-status", "untracked")
})
