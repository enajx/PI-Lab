import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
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

const execFileAsync = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
/** Screenshots for the user, when the run is given a folder for them. */
const shots = process.env.PI_LAB_TEST_SCREENSHOTS

/**
 * The Tasks header switch between the task view and PI Lab's Markdown editor on
 * the TODO file. Real built app (hidden windows, own data folder and daemon
 * socket in a temp folder) and the real PI Lab server. No agent is started: the
 * agents' executables are pinned in Settings to a stand-in that only fails.
 */

let app: ElectronApplication
let dataDir: string
let todo: string

const INITIAL = ["# TODO", "", "## Implementation", "", "- [ ] Parse human Markdown", ""].join(
  "\n",
)

test.beforeEach(async () => {
  dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-tm-")))
  const repoDir = join(dataDir, "repo")
  todo = join(repoDir, "TODO.md")
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  await writeFile(todo, INITIAL)
  const standIn = join(dataDir, "stand-in")
  await writeFile(standIn, '#!/bin/sh\necho "stand-in: no agent should start" >&2\nexit 1\n')
  await chmod(standIn, 0o755)
  app = await electron.launch({
    executablePath: electronPath,
    args: [join(desktop, "out", "main", "index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repoDir,
      CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
    },
  })
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  const server = connectServer(dataDir)
  await server.client.settings.updateAgents.mutate({
    executableOverrides: {
      "claude-code": standIn,
      codex: standIn,
      agy: standIn,
      opencode: standIn,
    },
  })
  server.close()
  if (shots) await mkdir(shots, { recursive: true })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

async function shot(window: Page, name: string): Promise<void> {
  if (shots) await window.screenshot({ path: join(shots, `${name}.png`) })
}

test("the Tasks header switches to the Markdown editor on the TODO file and back, with the revision check", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
  await expect(window.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("tasks-project-select").click()
  await window.getByRole("option", { name: "repo" }).click()
  await expect(window.getByTestId("task-card")).toHaveCount(1)

  const toggle = window.getByTestId("tasks-markdown-switch")
  await toggle.getByRole("button", { name: "Markdown" }).click()
  const markdown = window.getByTestId("tasks-markdown")
  const content = markdown.locator(".cm-content")
  await expect(content).toContainText("Parse human Markdown")
  await expect(window.getByTestId("tasks-board")).toBeHidden()
  await markdown.getByRole("button", { name: "Source Markdown" }).click()
  await shot(window, "tasks-markdown")

  // ⌘S writes the file.
  await content.click()
  await window.keyboard.press("ControlOrMeta+End")
  await window.keyboard.type("- [ ] Typed in Markdown")
  await expect(window.getByTestId("tasks-markdown-dirty")).toBeVisible()
  await window.keyboard.press("ControlOrMeta+S")
  await expect(window.getByTestId("tasks-markdown-dirty")).toBeHidden()
  await expect.poll(() => readFile(todo, "utf8")).toBe(`${INITIAL}- [ ] Typed in Markdown`)

  // With nothing unsaved, the editor follows a change made on disk.
  const byAgent = `${INITIAL}- [ ] Typed in Markdown\n- [ ] Added by an agent\n`
  await writeFile(todo, byAgent)
  await expect(content).toContainText("Added by an agent", { timeout: 10_000 })

  // A change on disk while there are unsaved edits: the save is refused and the edits stay.
  await content.click()
  await window.keyboard.press("ControlOrMeta+End")
  await window.keyboard.type("- [ ] My unsaved edit")
  const changed = `${byAgent}- [ ] Changed again on disk\n`
  await writeFile(todo, changed)
  await expect(window.getByTestId("tasks-markdown-changed")).toBeVisible({ timeout: 10_000 })
  await shot(window, "tasks-markdown-conflict")
  await content.click()
  await window.keyboard.press("ControlOrMeta+S")
  await expect(window.getByTestId("tasks-markdown-save-error")).toContainText(
    "changed since it was loaded",
  )
  await expect(content).toContainText("My unsaved edit")
  expect(await readFile(todo, "utf8")).toBe(changed)

  // Switching back also tries to save, is refused, and stays on the Markdown.
  await toggle.getByRole("button", { name: "Task view" }).click()
  await expect(markdown).toBeVisible()
  expect(await readFile(todo, "utf8")).toBe(changed)

  // Reload from file drops the edits.
  await markdown.getByRole("button", { name: "Reload from file" }).click()
  await expect(content).toContainText("Changed again on disk")
  await expect(content).not.toContainText("My unsaved edit")

  // Unsaved edits are saved when switching back, and the task view reads the file again.
  await content.click()
  await window.keyboard.press("ControlOrMeta+End")
  await window.keyboard.type("- [ ] Saved on switch")
  await toggle.getByRole("button", { name: "Task view" }).click()
  await expect(markdown).toBeHidden()
  await expect(window.getByTestId("task-card")).toHaveCount(5)
  await expect(window.getByTestId("tasks-board")).toContainText("Saved on switch")
  expect(await readFile(todo, "utf8")).toBe(`${changed}- [ ] Saved on switch`)
  await shot(window, "tasks-markdown-back")
})
