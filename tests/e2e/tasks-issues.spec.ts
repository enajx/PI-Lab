import { execFile } from "node:child_process"
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { pinOneShotStandIn } from "./fixtures/oneShotPin"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"

// GitHub issues sync of TODO items in the real Electron build, with a synthetic repository
// and the stand-in GitHub CLI (tests/support/gh-standin.cjs) first on PATH: a fake
// repository's issues in a JSON file. The real gh, its login and GitHub are never used.

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const STANDIN = join(HERE, "..", "support", "gh-standin.cjs")
const execFileAsync = promisify(execFile)

const TODO = [
  "# TODO",
  "",
  "## Work",
  "",
  "- [ ] Fix loader crash #id/t1",
  "- [ ] Plot loss #id/t2 #label/ml",
  "  Use a log scale.",
  "- [ ] Sweep rates #id/t3 #owner/claude-code #issue/5",
  "",
].join("\n")

interface StandinIssue {
  title: string
  body: string
  state: "OPEN" | "CLOSED"
  labels: string[]
  assignees: string[]
  comments: Array<{ author: string; body: string; createdAt: string }>
}

let app: ElectronApplication
let dataDir: string
let repoDir: string
let ghDir: string

const todo = () => readFile(join(repoDir, "TODO.md"), "utf8")
const ghState = async () =>
  JSON.parse(await readFile(join(ghDir, "gh-state.json"), "utf8")) as {
    issues: Record<string, StandinIssue>
    labels: string[]
  }
async function editIssue(number: number, change: Partial<StandinIssue>): Promise<void> {
  const state = await ghState()
  const issue = state.issues[String(number)]
  if (!issue) throw new Error(`No issue ${number}`)
  state.issues[String(number)] = { ...issue, ...change }
  await writeFile(join(ghDir, "gh-state.json"), JSON.stringify(state))
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-gh-e2e-"))
  repoDir = join(dataDir, "repo")
  await mkdir(repoDir)
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  const git = (args: string[]) => execFileAsync("git", ["-C", repoDir, ...args])
  await git(["remote", "add", "origin", "git@github.com:example/repo.git"])
  await git(["config", "user.email", "test@pi-lab.local"])
  await git(["config", "user.name", "PI Lab Test"])
  await writeFile(join(repoDir, "TODO.md"), TODO)
  await git(["add", "."])
  await git(["commit", "-m", "initial"])
  ghDir = join(dataDir, "gh-bin")
  await mkdir(ghDir)
  await copyFile(STANDIN, join(ghDir, "gh"))
  await chmod(join(ghDir, "gh"), 0o755)
  const issue = (title: string, body: string, extra: Partial<StandinIssue> = {}) => ({
    title,
    body,
    state: "OPEN",
    labels: [],
    assignees: [],
    comments: [],
    ...extra,
  })
  await writeFile(
    join(ghDir, "gh-state.json"),
    JSON.stringify({
      issues: {
        "7": issue("Fix the loader", "Crash on empty files.", {
          comments: [
            { author: "bob", body: "Seen on main too.", createdAt: "2026-12-01T10:00:00Z" },
          ],
        }),
        "8": issue("Add CSV export", "## Steps\n- [ ] write", { labels: ["bug"] }),
        "5": issue("Sweep rates", "", { assignees: ["bob"] }),
      },
      labels: ["bug"],
      users: ["bob"],
    }),
  )
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
      PATH: `${ghDir}:${process.env.PATH}`,
    },
  })
  // Opening a TODO view runs the spec check: a stand-in, never the real agent.
  await expect((await app.firstWindow()).getByTestId("app-ready")).toBeVisible({
    timeout: 30_000,
  })
  await pinOneShotStandIn(dataDir)
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

async function openTasks(window: Page): Promise<void> {
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })
}

const card = (window: Page, title: string) =>
  window.getByTestId("task-card").filter({ hasText: title })

test("link an issue, settle the conflict, push an edit and pull a closed issue", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await openTasks(window)

  // Link: search the repository's issues from the TODO view and pick one.
  await card(window, "Fix loader crash").click()
  const view = window.getByTestId("todo-view")
  await view.getByRole("button", { name: "Link issue" }).click()
  await view.getByLabel("Search issues").fill("loader")
  await view.getByTestId("issue-search-result").filter({ hasText: "Fix the loader" }).click()
  await expect.poll(todo).toContain("- [ ] Fix loader crash #id/t1 #status/planned #issue/7\n")

  // The task and the issue differ: PI Lab asks which to keep, and changes nothing until then.
  const conflict = view.getByTestId("issue-conflict")
  await expect(conflict).toContainText("Fix loader crash")
  await expect(conflict).toContainText("Fix the loader")
  await expect(card(window, "Fix loader crash").getByTestId("task-issue-pill")).toHaveAttribute(
    "data-state",
    "conflict",
  )
  // The issue comments show read-only.
  await expect(view.getByTestId("issue-comment")).toContainText("Seen on main too.")
  await conflict.scrollIntoViewIfNeeded()
  await window.screenshot({ path: resolve(".cache", "screens", "tasks-issues-conflict.png") })
  expect((await ghState()).issues["7"]?.title).toBe("Fix the loader")
  await conflict.getByRole("button", { name: "Keep GitHub" }).click()
  await expect
    .poll(todo)
    .toContain("- [ ] Fix the loader #id/t1 #status/planned #issue/7\n  Crash on empty files.\n")
  await expect(view.getByTestId("issue-conflict")).toHaveCount(0)
  await expect(card(window, "Fix the loader").getByTestId("task-issue-pill")).toHaveText("7")
  await expect(view.getByTestId("todo-git-issue").getByRole("link")).toHaveAttribute(
    "href",
    "https://github.com/example/repo/issues/7",
  )

  // Push: a title edit in the TODO view goes to the issue right away.
  await view.getByLabel("Title").fill("Fix the loader on empty files")
  await view.getByLabel("Title").press("Enter")
  await expect
    .poll(async () => (await ghState()).issues["7"]?.title)
    .toBe("Fix the loader on empty files")

  // Pull: the issue is closed on GitHub; opening Tasks again marks the task done.
  await editIssue(7, { state: "CLOSED" })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="library"]').click()
  await openTasks(window)
  await expect
    .poll(todo, { timeout: 20_000 })
    .toContain("- [x] Fix the loader on empty files #id/t1 #status/done #issue/7\n")
})

test("create an issue from a task and import the open issues", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await openTasks(window)

  // Create: the task's title and details become a new issue, which is linked.
  await card(window, "Plot loss").click()
  const view = window.getByTestId("todo-view")
  await view.getByRole("button", { name: "Create issue" }).click()
  await expect.poll(todo).toContain("- [ ] Plot loss #id/t2 #status/planned #label/ml #issue/9\n")
  await expect
    .poll(async () => (await ghState()).issues["9"])
    .toMatchObject({ title: "Plot loss", body: "Use a log scale.", labels: ["ml"] })
  await expect(card(window, "Plot loss").getByTestId("task-issue-pill")).toHaveText("9")

  // Import (one project chosen): open issues that no task links become tasks; a body heading
  // and checkbox are escaped.
  await expect(window.getByRole("button", { name: "Import issues" })).toHaveCount(0)
  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("option", { name: "repo", exact: true }).click()
  await window.getByRole("button", { name: "Import issues" }).click()
  await expect(window.getByTestId("import-issues-result")).toHaveText("2 issues imported")
  const content = await todo()
  expect(content).toMatch(/- \[ \] Fix the loader #id\/\w+ #status\/planned #issue\/7\n/)
  expect(content).toMatch(
    /- \[ \] Add CSV export #id\/\w+ #status\/planned #label\/bug #issue\/8\n {2}\\## Steps\n {2}- \\\[ \] write\n/,
  )
  await expect(card(window, "Add CSV export").getByTestId("task-issue-pill")).toHaveText("8")
  await window.screenshot({ path: resolve(".cache", "screens", "tasks-issues-board.png") })
})

test("link or create an issue from the issue icon of a card and a row; the Git issue field hides the pills", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await openTasks(window)

  // Card: the icon (on hover) opens Link issue and Create issue; the TODO view does not open.
  const frame = window
    .locator('[data-testid^="task-card-frame-"]')
    .filter({ hasText: "Fix loader crash" })
  await frame.hover()
  await frame.getByRole("button", { name: "Link a GitHub issue" }).click()
  const popup = window.getByRole("dialog", { name: "Link a GitHub issue" })
  await popup.getByRole("button", { name: "Link issue" }).click()
  await popup.getByLabel("Search issues").fill("loader")
  await popup.getByTestId("issue-search-result").filter({ hasText: "Fix the loader" }).click()
  await expect.poll(todo).toContain("- [ ] Fix loader crash #id/t1 #status/planned #issue/7\n")
  await expect(card(window, "Fix loader crash").getByTestId("task-issue-pill")).toHaveText("7")
  await expect(frame.getByRole("button", { name: "Link a GitHub issue" })).toHaveCount(0)
  await expect(window.getByTestId("todo-view")).toHaveCount(0)

  // Row: Create issue from the icon.
  await window.getByRole("button", { name: "List view" }).click()
  const row = window.getByTestId("task-row").filter({ hasText: "Plot loss" })
  await row.hover()
  await row.getByRole("button", { name: "Link a GitHub issue" }).click()
  await window
    .getByRole("dialog", { name: "Link a GitHub issue" })
    .getByRole("button", { name: "Create issue" })
    .click()
  await expect.poll(todo).toContain("- [ ] Plot loss #id/t2 #status/planned #label/ml #issue/9\n")
  await expect(row.getByTestId("task-issue-pill")).toHaveText("9")
  await window.screenshot({ path: resolve(".cache", "screens", "tasks-issues-row-icon.png") })

  // Git issue off in Display: no pills and no icons.
  await window.getByRole("button", { name: "Display" }).click()
  await window.getByTestId("tasks-display-panel").getByRole("button", { name: "Git issue" }).click()
  await window.keyboard.press("Escape")
  await expect(window.getByTestId("task-issue-pill")).toHaveCount(0)
  await expect(window.getByRole("button", { name: "Link a GitHub issue" })).toHaveCount(0)
})

test("an old task assigned to a PI Lab agent asks Keep TODO or Keep GitHub, Keep GitHub preselected", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await openTasks(window)
  await card(window, "Sweep rates").click()
  const conflict = window.getByTestId("todo-view").getByTestId("issue-conflict")
  await expect(conflict).toContainText("claude-code", { timeout: 20_000 })
  await expect(conflict).toContainText("bob")
  await expect(conflict.getByRole("button", { name: "Keep GitHub" })).toHaveAttribute(
    "data-preselected",
    "true",
  )
  await conflict.scrollIntoViewIfNeeded()
  await window.screenshot({ path: resolve(".cache", "screens", "tasks-issues-agent-owner.png") })
  // Keep TODO: the agent id stays in the TODO and is not sent; the issue's assignee is removed.
  await conflict.getByRole("button", { name: "Keep TODO" }).click()
  await expect.poll(async () => (await ghState()).issues["5"]?.assignees).toEqual([])
  expect(await todo()).toContain("#owner/claude-code #issue/5\n")
  await expect(window.getByTestId("issue-conflict")).toHaveCount(0)
})

test("offers to connect a GitHub repository from Tasks and then imports issues", async () => {
  await rm(join(repoDir, ".git"), { recursive: true })
  const window = await app.firstWindow()
  await openTasks(window)
  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("option", { name: "repo", exact: true }).click()
  await window.getByRole("button", { name: "Import issues" }).click()

  const setup = window.getByRole("dialog", { name: "Connect a GitHub repository" })
  await expect(setup).toBeVisible()
  await expect(setup).toContainText("Initialize Git")
  await setup.getByRole("button", { name: "Initialize Git", exact: true }).click()
  await expect(setup).toContainText("Add a GitHub remote")
  await setup.getByLabel("GitHub repository URL").fill("git@github.com:example/repo.git")
  await setup.getByRole("button", { name: "Connect repository" }).click()
  await expect(setup).toBeHidden()
  const { stdout } = await execFileAsync("git", ["-C", repoDir, "remote", "get-url", "origin"])
  expect(stdout.trim()).toBe("git@github.com:example/repo.git")

  await window.getByRole("button", { name: "Import issues" }).click()
  await expect(window.getByTestId("import-issues-result")).toHaveText("2 issues imported")

  await execFileAsync("git", ["-C", repoDir, "remote", "remove", "origin"])
  await card(window, "Plot loss").click()
  const view = window.getByTestId("todo-view")
  await view.getByRole("button", { name: "Link issue" }).click()
  await expect(view.getByText("Add a GitHub remote", { exact: false })).toBeVisible()
  await view.getByRole("button", { name: "Set up GitHub" }).click()
  await expect(setup).toBeVisible()
})

test("offers GitHub setup when issue comments lose their remote and reloads them after connecting", async () => {
  const window = await app.firstWindow()
  await openTasks(window)
  const linked = card(window, "Sweep rates")
  await expect(linked.getByTestId("task-issue-pill")).toHaveAttribute("data-state", "conflict")
  await editIssue(5, {
    comments: [{ author: "bob", body: "Try 0.1", createdAt: "2026-12-01T10:00:00Z" }],
  })
  await execFileAsync("git", ["-C", repoDir, "remote", "remove", "origin"])
  await linked.click()
  const comments = window.getByTestId("issue-comments")
  await comments.getByRole("button", { name: "Set up GitHub" }).click({ timeout: 5000 })
  const setup = window.getByRole("dialog", { name: "Connect a GitHub repository" })
  await setup.getByLabel("GitHub repository URL").fill("git@github.com:example/repo.git")
  await setup.getByRole("button", { name: "Connect repository" }).click()
  await expect(comments.getByTestId("issue-comment")).toContainText("Try 0.1")
  await expect(window.getByTestId("todo-issue-comments-error")).toHaveCount(0)
})

test("repository setup reloads issue comments when sync also needs a remote", async () => {
  await execFileAsync("git", ["-C", repoDir, "remote", "remove", "origin"])
  const window = await app.firstWindow()
  await openTasks(window)
  const linked = card(window, "Sweep rates")
  await expect(linked.getByTestId("task-issue-pill")).toHaveAttribute("data-state", "error")
  await linked.click()
  const view = window.getByTestId("todo-view")
  const comments = view.getByTestId("issue-comments")
  await expect(comments).toContainText("Add a GitHub remote")
  await view.getByRole("button", { name: "Set up GitHub" }).click()
  const setup = window.getByRole("dialog", { name: "Connect a GitHub repository" })
  await setup.getByLabel("GitHub repository URL").fill("git@github.com:example/repo.git")
  await setup.getByRole("button", { name: "Connect repository" }).click()
  await expect(comments).toContainText("No comments")
})
