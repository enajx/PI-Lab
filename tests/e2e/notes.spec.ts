import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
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

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)
const SCREENS = join(HERE, "..", "..", ".cache", "screens")

let app: ElectronApplication
let dataDir: string
let repoDir: string
let vaultDir: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-notes-"))
  repoDir = join(dataDir, "repo")
  vaultDir = join(dataDir, "vault")
  await mkdir(repoDir, { recursive: true })
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  await mkdir(join(vaultDir, "team"), { recursive: true })
  await mkdir(join(vaultDir, ".obsidian"), { recursive: true })
  await writeFile(join(vaultDir, "Reading list.md"), "Papers to read\n")
  await writeFile(
    join(vaultDir, "team", "Weekly findings.md"),
    "---\nauthor: lab-manager agent\ncreated: 2026-12-01\n---\nThe runs converged.\n",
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
    },
  })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

/** Enable Notes in Settings, then open the test vault from the sidebar. */
async function openVault(window: Page): Promise<void> {
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("nav-settings").click()
  await window.getByTestId("settings-nav-sections").click()
  const notesToggle = window.getByTestId("settings-show-notes-section")
  await expect(notesToggle).toHaveAttribute("aria-checked", "false")
  await notesToggle.click()
  await expect(notesToggle).toHaveAttribute("aria-checked", "true")
  await window.getByTestId("settings-back").click()
  await window.locator('[data-science-tab="notes"]').click()
  await expect(window.getByTestId("notes-view")).toBeVisible()
  await window.getByTestId("notes-open-vault").click()
  await window.getByTestId("open-vault-path").fill(vaultDir)
  await window.getByTestId("open-vault-submit").click()
  await expect(window.getByTestId("notes-root")).toHaveAttribute("title", vaultDir)
}

/**
 * Real app, server and files: the vault's folders and Markdown files show in the
 * files view (hidden folders left out), a note opens in the editor and ⌘S saves
 * it in place, and the list view shows the front matter author or "You".
 */
test("opens a vault, edits a note in place and lists notes with their author", async () => {
  const window = await app.firstWindow()
  await openVault(window)

  const tree = window.getByTestId("notes-side-panel")
  await expect(tree.getByTestId("notes-tree-entry")).toHaveText(["team", "Reading list"])
  await tree.getByText("team").click()
  await expect(tree.getByTestId("notes-tree-entry")).toHaveText([
    "team",
    "Weekly findings",
    "Reading list",
  ])

  await tree.getByText("Reading list").click()
  await expect(window.getByTestId("notes-title-saved")).toHaveText("Reading list")
  const text = window.getByTestId("notes-editor").locator(".cm-content")
  await expect(text).toContainText("Papers to read")
  await text.click()
  await window.keyboard.press("ControlOrMeta+End")
  await window.keyboard.type(" and notes")
  await expect(window.getByTestId("notes-dirty")).toBeVisible()
  await window.keyboard.press("ControlOrMeta+S")
  await expect(window.getByTestId("notes-dirty")).toHaveCount(0)
  expect(await readFile(join(vaultDir, "Reading list.md"), "utf8")).toBe(
    "Papers to read\n and notes",
  )

  await window.getByTestId("notes-view-toggle").click()
  const rows = window.getByTestId("notes-list-row")
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: "Weekly findings" })).toContainText("lab-manager agent")
  await expect(rows.filter({ hasText: "Reading list" })).toContainText("You")
  await window.screenshot({ path: join(SCREENS, "notes-list.png") })
  await rows.filter({ hasText: "Weekly findings" }).click()
  await expect(window.getByTestId("notes-title-saved")).toHaveText("Weekly findings")
})

/**
 * A new note (from the New note shortcut) is saved where the user picks: another
 * folder, or a project's md/notes folder; an existing file is not replaced. The
 * projects view lists the project and shows its files.
 */
test("saves new notes to another folder and into a project, and shows project files", async () => {
  const window = await app.firstWindow()
  await openVault(window)

  await window.keyboard.press("ControlOrMeta+Shift+N")
  await window.getByTestId("notes-title").fill("Idea")
  const text = window.getByTestId("notes-editor").locator(".cm-content")
  await text.click()
  await window.keyboard.type("A note for every project.")
  await window.screenshot({ path: join(SCREENS, "notes-editor.png") })
  await window.getByTestId("notes-save").click()

  const dialog = window.getByTestId("save-note-dialog")
  // The dialog takes the keys from the editor behind it.
  await expect(window.getByTestId("save-note-file-name")).toBeFocused()
  // The opened vault is proposed first.
  await expect(window.getByTestId("save-note-vault")).toBeChecked()
  await window.getByTestId("save-note-folder").check()
  const otherDir = join(dataDir, "elsewhere")
  await dialog.getByTestId("save-note-folder-path").fill(otherDir)
  await expect(window.getByTestId("save-note-target")).toHaveText(join(otherDir, "Idea.md"))
  await window.getByTestId("save-note-submit").click()
  await expect(dialog).toHaveCount(0)
  expect(await readFile(join(otherDir, "Idea.md"), "utf8")).toBe("A note for every project.")
  await expect(window.getByTestId("notes-title-saved")).toHaveText("Idea")

  // A second note with the same name in the same folder is refused.
  await window.getByTestId("notes-new").click()
  await window.getByTestId("notes-title").fill("Idea")
  await window.getByTestId("notes-save").click()
  await window.getByTestId("save-note-folder").check()
  await dialog.getByTestId("save-note-folder-path").fill(otherDir)
  // Enter in the dialog saves (the note's text is not changed by it).
  await window.keyboard.press("Enter")
  const notice = window.getByRole("alert").filter({ hasText: "already exists" })
  await expect(notice).toBeVisible()
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  const upperRight = await notice.evaluate((element) => {
    const box = element.getBoundingClientRect()
    return Math.abs(innerWidth - box.right) <= 32 && box.top <= 72
  })
  expect(upperRight).toBe(true)
  await notice.getByRole("button", { name: "Dismiss" }).click()
  await expect(notice).toHaveCount(0)
  await window.getByTestId("save-note-submit").click()
  await expect(notice).toBeVisible()
  expect(await readFile(join(otherDir, "Idea.md"), "utf8")).toBe("A note for every project.")

  // Save it into the project instead, in md/notes.
  await window.getByTestId("save-note-project").check()
  await dialog.getByTestId("save-note-project-select").selectOption({ index: 1 })
  await window.getByTestId("save-note-submit").click()
  await expect(dialog).toHaveCount(0)
  expect(await readFile(join(repoDir, "md", "notes", "Idea.md"), "utf8")).toBe("")

  await window.getByTestId("notes-panel-projects").click()
  await window.getByTestId("notes-project").first().click()
  const tree = window.getByTestId("notes-side-panel")
  await expect(tree.getByTestId("notes-tree-entry")).toHaveText(["md"])
  await window.getByTestId("notes-back-to-vault").click()
  await expect(window.getByTestId("notes-root")).toHaveAttribute("title", vaultDir)
})

test("a note save conflict offers Overwrite outside the editor and keeps the draft", async () => {
  const window = await app.firstWindow()
  await openVault(window)
  await window.getByTestId("notes-side-panel").getByText("Reading list").click()
  const text = window.getByTestId("notes-editor").locator(".cm-content")
  await expect(text).toContainText("Papers to read")
  await text.press("ControlOrMeta+End")
  await window.keyboard.type("My draft")
  const path = join(vaultDir, "Reading list.md")
  await writeFile(path, "External change")
  await window.keyboard.press("ControlOrMeta+S")
  const notice = window.getByTestId("notes-conflict")
  await expect(notice).toContainText("changed on disk")
  await expect(window.getByTestId("notes-view").getByRole("alert")).toHaveCount(0)
  await expect(text).toContainText("My draft")
  expect(await readFile(path, "utf8")).toBe("External change")
  await notice.getByRole("button", { name: "Overwrite" }).click()
  await expect(notice).toHaveCount(0)
  expect(await readFile(path, "utf8")).toContain("My draft")
})
