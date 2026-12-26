import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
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

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

let app: ElectronApplication
let dataDir: string
let repoDir: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-project-documents-"))
  repoDir = join(dataDir, "repo")
  await mkdir(join(repoDir, "notes"), { recursive: true })
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  await writeFile(join(repoDir, "RESEARCH.md"), "# Default research\n")
  await writeFile(join(repoDir, "notes", "Overview.md"), "# Selected overview\r\n")
  await writeFile(join(repoDir, "notes", "Work.md"), "# Work\n- [ ] Nested task\n")
  await execFileAsync("git", ["-C", repoDir, "add", "."])
  await execFileAsync("git", [
    "-C",
    repoDir,
    "-c",
    "user.name=PI Lab Test",
    "-c",
    "user.email=test@pi-lab.local",
    "commit",
    "-m",
    "initial",
  ])
  await launchProject()
})

/** Open the project again after a filesystem change with the same isolated profile. */
async function launchProject(): Promise<void> {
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
    },
  })
}

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("selects nested task and main Markdown files through the real app", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await window.getByTestId("panel-tab-todos").click()
  const taskChoice = window.getByTestId("project-markdown-choice-tasks")
  await taskChoice.getByRole("textbox", { name: "Task Markdown path" }).fill("notes/Work.md")
  await taskChoice.getByRole("button", { name: "Select" }).click()
  await expect(window.getByTestId("panel-todos")).toContainText("Nested task")

  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("task-card")).toContainText("Nested task")

  await window.getByTestId("project-item").click()
  await window.getByTestId("panel-tab-files").click()
  await window.getByTestId("file-tree-dir").filter({ hasText: "notes" }).click()
  const overview = window.getByTestId("file-tree-file").filter({ hasText: "Overview.md" })
  await overview.click({ button: "right" })
  await window.getByTestId("file-tree-set-main").click()
  await window.getByTestId("right-sidebar-pin").click()
  await window.getByTestId("pin-menu-tab-research").click()
  await window.getByTestId("panel-tab-research").click()
  await expect(window.getByTestId("panel-research")).toContainText("Selected overview")

  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-project-view").click()
  await expect(window.getByTestId("project-markdown-choice-main")).toContainText(
    "notes/Overview.md",
  )

  await window.getByTestId("settings-back").click()
  await window.reload()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await window.getByTestId("right-sidebar-pin").click()
  await window.getByTestId("pin-menu-tab-research").click()
  await window.getByTestId("panel-tab-research").click()
  await expect(window.getByTestId("panel-research")).toContainText("Selected overview")
  await window.getByTestId("panel-tab-todos").click()
  await expect(window.getByTestId("panel-todos")).toContainText("Nested task")
})

test("creates an empty TODO.md when the project template has no task file", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await window.getByTestId("panel-tab-todos").click()
  await window
    .getByTestId("project-markdown-choice-tasks")
    .getByRole("button", { name: "Create TODO.md" })
    .click()

  await expect(window.getByTestId("panel-todos")).toContainText("TODO", { timeout: 30_000 })
  // The panel text above shows before the server has written the file.
  await expect.poll(() => existsSync(join(repoDir, "TODO.md"))).toBe(true)
  expect(await readFile(join(repoDir, "TODO.md"), "utf8")).toBe("")
  await expect(
    window
      .getByTestId("project-markdown-choice-tasks")
      .getByRole("button", { name: "Create TODO.md" }),
  ).toHaveCount(0)
  await expect(window.getByTestId("central-tab").filter({ hasText: "TODO.md" })).toHaveAttribute(
    "data-active",
    "true",
  )
  await expect(window.getByTestId("central-panel").getByTestId("editor-buffer")).toBeVisible()
})

for (const from of ["Tasks", "project setup"]) {
  test(`focuses the new TODO.md from ${from}`, async () => {
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await window.getByTestId("project-item").click()
    const wizard = window.getByTestId("project-setup-wizard")
    if (from === "Tasks") {
      await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
    } else {
      await window.getByTestId("nav-settings").click()
      await window.getByTestId("settings-nav-experimental").click()
      await window.getByTestId("settings-experimental-plan-project").click()
      await window.getByRole("button", { name: "Plan this project" }).click()
      await wizard.getByLabel("Short description").fill("Measure a signal.")
    }
    const container = from === "Tasks" ? window.getByTestId("tasks-board") : wizard
    const choice = container.getByTestId("project-markdown-choice-tasks")
    await choice.getByRole("button", { name: "Create TODO.md" }).click()
    await expect.poll(() => existsSync(join(repoDir, "TODO.md"))).toBe(true)
    if (from === "project setup") {
      await expect(choice).toContainText("Task source: TODO.md")
      await expect(wizard.getByLabel("Short description")).toHaveValue("Measure a signal.")
      await wizard.getByRole("button", { name: "Set up later" }).click()
    }
    await expect(window.getByTestId("central-tab").filter({ hasText: "TODO.md" })).toHaveAttribute(
      "data-active",
      "true",
    )
    await expect(window.getByTestId("central-panel").getByTestId("editor-buffer")).toBeVisible()
  })
}

test("shows a linked task file without offering a duplicate TODO.md", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const target = join(dataDir, "Shared.md")
  await writeFile(target, "- [ ] Shared task\n")
  await symlink(target, join(repoDir, "ToDoS.Md"))
  await window.getByTestId("project-item").click()
  await window.getByTestId("panel-tab-todos").click()
  const choice = window.getByTestId("project-markdown-choice-tasks")
  await expect(choice).toContainText("ToDoS.Md")
  await expect(window.getByTestId("panel-todos")).toContainText("Shared task")
  await expect(choice.getByRole("button", { name: "Create TODO.md" })).toHaveCount(0)

  await app.close()
  await launchProject()
  const reopened = await app.firstWindow()
  await expect(reopened.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await reopened.getByTestId("project-item").click()
  await reopened.getByTestId("nav-settings").click()
  await reopened.getByTestId("settings-nav-experimental").click()
  await reopened.getByTestId("settings-experimental-plan-project").click()
  await reopened.getByRole("button", { name: "Plan this project" }).click()
  const wizard = reopened.getByTestId("project-setup-wizard")
  await expect(wizard).toContainText("The planning agent will not receive it.")
  await wizard.getByLabel("Short description").fill("Measure a signal.")
  await wizard.getByLabel("Project type").selectOption("research")
  await wizard.getByLabel("CLI agent").selectOption("test-plan")
  await wizard.getByRole("button", { name: "Draft RESEARCH.md" }).click()
  await expect(wizard.getByText("Review project files")).toBeVisible({ timeout: 30_000 })
})

test("copies the configured task template bytes when creating TODO.md", async () => {
  const template = Buffer.from("# Custom tasks\r\n\r\n- [ ] Measure café signal\r\n", "utf8")
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await mkdir(join(dataDir, "template"), { recursive: true })
  await writeFile(join(dataDir, "template", "TODO.md"), template)
  await window.getByTestId("project-item").click()
  await window.getByTestId("panel-tab-todos").click()
  await window
    .getByTestId("project-markdown-choice-tasks")
    .getByRole("button", { name: "Create TODO.md" })
    .click()

  const taskPath = join(repoDir, "TODO.md")
  await expect.poll(() => existsSync(taskPath)).toBe(true)
  expect(await readFile(taskPath)).toEqual(template)
  await expect(window.getByTestId("panel-todos")).toContainText("Measure café signal")
})

for (const filename of ["todo.md", "todos.md", "TODO.md", "TODOs.md", "ToDoS.Md"]) {
  test(`detects ${filename} and hides Create TODO.md`, async () => {
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await writeFile(join(repoDir, filename), "# Tasks\n- [ ] Existing task\n")
    await window.getByTestId("project-item").click()
    await window.getByTestId("panel-tab-todos").click()

    const taskChoice = window.getByTestId("project-markdown-choice-tasks")
    await expect(taskChoice).toContainText(filename)
    await expect(window.getByTestId("panel-todos")).toContainText("Existing task")
    await expect(taskChoice.getByRole("button", { name: "Create TODO.md" })).toHaveCount(0)
  })
}

test("offers research creation and opens its template settings when missing", async () => {
  await rm(join(repoDir, "RESEARCH.md"))
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await expect(window.getByTestId("panel-tab-research")).toHaveCount(0)
  await expect(window.getByTestId("panel-tab-summary")).toHaveAttribute("aria-selected", "true")
  await expect(window.getByTestId("create-main-document-RESEARCH.md")).toBeVisible()
  await window.getByTestId("right-sidebar-pin").click()
  await expect(window.getByTestId("pin-menu-tab-research")).toHaveCount(0)
  await window.getByTestId("right-sidebar-pin").click()
  await window.getByTestId("configure-main-template-RESEARCH.md").click()
  await expect(window.getByTestId("settings-section-project-template")).toBeVisible()
  await expect(window.getByTestId("template-active")).toContainText("RESEARCH.md")
  await window.getByTestId("template-editor").locator(".cm-content").fill("# Research template")
  await window.getByTestId("template-save").click()
  await expect(window.getByTestId("template-file-RESEARCH.md")).toBeVisible()
  await window.getByTestId("settings-back").click()
  await window.getByTestId("create-main-document-RESEARCH.md").click()
  await expect.poll(() => existsSync(join(repoDir, "RESEARCH.md"))).toBe(true)
  expect(await readFile(join(repoDir, "RESEARCH.md"), "utf8")).toBe("# Research template")
})

test("discovers a mixed-case PROJECT.md before README.md", async () => {
  await rm(join(repoDir, "RESEARCH.md"))
  await writeFile(join(repoDir, "PrOjEcT.mD"), "# Existing project\n")
  await writeFile(join(repoDir, "README.md"), "# Existing readme\n")
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await window.getByTestId("right-sidebar-pin").click()
  await window.getByTestId("pin-menu-tab-research").click()
  await window.getByTestId("panel-tab-research").click()
  await expect(window.getByTestId("panel-research")).toContainText("Existing project")
})

test("edits right panel Markdown in place and preserves drafts when the file changes", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await window.getByTestId("panel-tab-todos").click()
  const taskChoice = window.getByTestId("project-markdown-choice-tasks")
  await taskChoice.getByRole("textbox", { name: "Task Markdown path" }).fill("notes/Work.md")
  await taskChoice.getByRole("button", { name: "Select" }).click()

  const todos = window.getByTestId("panel-todos")
  await todos.locator(".cm-line").filter({ hasText: "Nested task" }).click()
  const todoEditor = todos.locator(".cm-content")
  await expect(todoEditor).toBeFocused()
  await todoEditor.fill("# Work\n- [ ] Nested task\n- [ ] New sidebar task\n")
  await window.keyboard.press("ControlOrMeta+s")
  await expect
    .poll(() => readFile(join(repoDir, "notes", "Work.md"), "utf8"))
    .toContain("- [ ] New sidebar task\n")
  await expect(window.getByRole("button", { name: "Add TODO", exact: true })).toHaveCount(0)

  await window.getByTestId("right-sidebar-pin").click()
  await window.getByTestId("pin-menu-tab-research").click()
  await window.keyboard.press("Escape")
  await window.getByTestId("panel-tab-research").click()
  const research = window.getByTestId("panel-research")
  await research.locator(".cm-line").filter({ hasText: "Default research" }).click()
  const researchEditor = research.locator(".cm-content")
  await expect(researchEditor).toBeFocused()
  await research.getByRole("button", { name: "Source Markdown" }).click()
  await researchEditor.fill("# Unsaved research draft\n")
  const researchPath = join(repoDir, "RESEARCH.md")
  await writeFile(researchPath, "# Separate disk edit\n")
  await research.getByRole("button", { name: "Save", exact: true }).click()
  const conflict = window.getByTestId("panel-research-save-error")
  await expect(conflict).toContainText("changed on disk")
  await expect(research).not.toContainText("changed on disk")
  await conflict.getByRole("button", { name: "Dismiss" }).click()
  await expect(conflict).toHaveCount(0)
  expect(await readFile(researchPath, "utf8")).toBe("# Separate disk edit\n")
  await window.getByTestId("panel-tab-todos").click()
  await window.getByTestId("panel-tab-research").click()
  await expect(researchEditor).toContainText("Unsaved research draft")
  await expect(conflict).toHaveCount(0)
  await research.getByRole("button", { name: "Reload from file" }).click()
  await expect(researchEditor).toContainText("Separate disk edit")

  await window.getByTestId("panel-tab-files").click()
  await window.getByTestId("file-tree-dir").filter({ hasText: "notes" }).click()
  await window.getByTestId("file-tree-file").filter({ hasText: "Overview.md" }).click({
    button: "right",
  })
  await window.getByTestId("file-tree-pin").click()
  await window.getByTestId("panel-tab-pinned:notes/Overview.md").click()
  const pinned = window.getByTestId("panel-pinned:notes/Overview.md")
  await pinned.locator(".cm-line").filter({ hasText: "Selected overview" }).click()
  await expect(pinned.locator(".cm-content")).toBeFocused()
  await pinned.locator(".cm-content").fill("# Edited pinned overview\n")
  await pinned.getByRole("button", { name: "Save", exact: true }).click()
  await expect
    .poll(() => readFile(join(repoDir, "notes", "Overview.md"), "utf8"))
    .toBe("# Edited pinned overview\r\n")
})

test("the TODO tab follows a renamed task file after reload", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await window.getByTestId("panel-tab-todos").click()
  const choice = window.getByTestId("project-markdown-choice-tasks")
  await choice.getByRole("textbox", { name: "Task Markdown path" }).fill("notes/Work.md")
  await choice.getByRole("button", { name: "Select" }).click()
  await expect(window.getByTestId("panel-todos")).toContainText("Nested task")

  await window.getByTestId("panel-tab-files").click()
  await window.getByTestId("file-tree-dir").filter({ hasText: "notes" }).click()
  await window
    .getByTestId("file-tree-file")
    .filter({ hasText: "Work.md" })
    .click({ button: "right" })
  await window.getByTestId("file-tree-rename").click()
  const input = window.getByRole("textbox", { name: "Rename Work.md" })
  await input.fill("Backlog.md")
  await input.press("Enter")
  await expect(window.getByTestId("file-tree-file").filter({ hasText: "Backlog.md" })).toBeVisible()

  await window.getByTestId("panel-tab-todos").click()
  await expect(choice).toContainText("notes/Backlog.md")
  await window.reload()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("panel-tab-todos").click()
  await expect(choice).toContainText("notes/Backlog.md")
  await expect(window.getByTestId("panel-todos")).toContainText("Nested task")
})
