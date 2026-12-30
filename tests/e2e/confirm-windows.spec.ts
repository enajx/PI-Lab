import { execFile } from "node:child_process"
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from "./fixtures/playwright"

/**
 * Keyboard rules of the windows that ask to confirm or cancel, in the built app: they open with
 * focus on the confirm button (or on their field), Enter confirms, Escape cancels, Tab stays
 * inside, and focus goes back to where it was. The agent is the "Test Waiting" stand-in.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const FILES = ["first.txt", "second.txt"]

const execFileAsync = promisify(execFile)

let app: ElectronApplication
let dataDir: string
let repoDir: string

test.beforeEach(async () => {
  test.skip(process.platform !== "darwin", "macOS app shortcuts")
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-confirm-"))
  repoDir = join(dataDir, "repo")
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  for (const name of FILES) await writeFile(join(repoDir, name), `${name}\n`)
  await execFileAsync("git", ["-C", repoDir, "add", "."])
  await execFileAsync("git", [
    "-C",
    repoDir,
    "-c",
    "user.email=test@pi-lab.local",
    "-c",
    "user.name=PI Lab Test",
    "commit",
    "-m",
    "initial",
  ])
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

/** Click the native Window-menu item bound to Command+W, as the shortcut does. */
async function pressCmdW(): Promise<void> {
  await app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu()?.items.flatMap((item) => item.submenu?.items ?? [])
    const item = items?.find((entry) => entry.accelerator === "Command+W")
    if (!item) throw new Error("Missing Close Tab menu item")
    item.click()
  })
}

async function openProject(): Promise<Page> {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("project-item").click()
  await expect(window.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  return window
}

const button = (dialog: Locator, name: string) => dialog.getByRole("button", { name, exact: true })

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

test("Stop agent? takes focus from the terminal, and Tab, Enter and Escape answer it", async () => {
  test.setTimeout(90_000)
  const window = await openProject()
  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()

  // New session is a form of its own: Tab stays inside and Enter starts the chosen agent.
  const chooser = window.getByTestId("new-agent-dialog")
  await chooser.locator("label", { hasText: "Test Waiting" }).click()
  for (let press = 0; press < 12; press++) {
    await window.keyboard.press("Tab")
    await expect(chooser.locator(":focus")).toHaveCount(1)
  }
  await chooser.locator("label", { hasText: "Test Waiting" }).click()
  // The button waits for the agent's options.
  await expect(button(chooser, "Start agent")).toBeEnabled()
  await window.keyboard.press("Enter")
  await expect(chooser).toHaveCount(0)
  await expect(window.getByTestId("terminal")).toContainText("Do you want to proceed?")
  const terminal = window.locator('[data-testid="terminal"]:visible .xterm-helper-textarea')
  await terminal.focus()

  await pressCmdW()
  const dialog = window.getByTestId("close-session-prompt")
  await expect(dialog).toContainText("Stop agent?")
  await expect(dialog).toContainText("Test Waiting")
  await expect(button(dialog, "Stop agent")).toBeFocused()
  await window.keyboard.press("Tab")
  await expect(button(dialog, "Cancel")).toBeFocused()
  await window.keyboard.press("Tab")
  await expect(button(dialog, "Stop agent")).toBeFocused()
  await window.keyboard.press("Shift+Tab")
  await expect(button(dialog, "Cancel")).toBeFocused()

  // Enter on Cancel cancels, and typing goes to the terminal again.
  await window.keyboard.press("Enter")
  await expect(dialog).toHaveCount(0)
  await expect(window.getByTestId("central-tab")).toHaveCount(1)
  await expect(terminal).toBeFocused()

  await pressCmdW()
  await expect(button(dialog, "Stop agent")).toBeFocused()
  await window.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(window.getByTestId("central-tab")).toHaveCount(1)
  await expect(terminal).toBeFocused()

  await pressCmdW()
  await expect(button(dialog, "Stop agent")).toBeFocused()
  await window.keyboard.press("Enter")
  await expect(window.getByTestId("central-tab")).toHaveCount(0)
})

test("the Enter that opens a window does not confirm it, and focus returns to the file", async () => {
  const window = await openProject()
  await window.getByTestId("panel-tab-files").click()
  const row = window.getByTestId("file-tree-file").filter({ hasText: FILES[0] })
  const menu = window.getByTestId("file-tree-context-menu")
  const dialog = window.getByRole("alertdialog")

  await row.click()
  await row.click({ button: "right" })
  await menu.getByRole("menuitem", { name: "Delete" }).focus()
  // Hold Enter: one press, then the repeats the keyboard sends.
  await window.keyboard.down("Enter")
  await expect(button(dialog, "Move to Trash")).toBeFocused()
  await window.keyboard.down("Enter")
  await window.keyboard.down("Enter")
  await window.keyboard.up("Enter")
  await expect(dialog).toBeVisible()
  expect(await exists(join(repoDir, FILES[0] as string))).toBe(true)

  await window.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(row).toBeFocused()

  await window.keyboard.press("Meta+Backspace")
  await expect(button(dialog, "Move to Trash")).toBeFocused()
  // Two presses delete one file and leave the next one alone.
  await window.keyboard.press("Enter")
  await window.keyboard.press("Enter")
  await expect(row).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(() => exists(join(repoDir, FILES[0] as string))).toBe(false)
  expect(await readFile(join(repoDir, FILES[1] as string), "utf8")).toBe(`${FILES[1]}\n`)
})

test("a window with a field focuses it, and Enter saves", async () => {
  const window = await openProject()
  await window.getByTestId("project-item").click({ button: "right" })
  await window.getByTestId("project-edit").click()
  const dialog = window.getByTestId("edit-project-dialog")
  const name = window.getByTestId("edit-project-name")
  await expect(name).toBeFocused()
  await window.keyboard.press("Shift+Tab")
  await expect(dialog.locator(":focus")).toHaveCount(1)

  // The emoji picker opens over the form, takes the keys, and gives the focus back.
  const addEmoji = window.getByTestId("edit-project-emoji-add")
  await addEmoji.click()
  const picker = window.getByTestId("edit-project-emoji-picker")
  await expect(picker.locator(":focus")).toHaveCount(1)
  await window.keyboard.press("Shift+Tab")
  await expect(picker.locator(":focus")).toHaveCount(1)
  await window.keyboard.press("Escape")
  await expect(picker).toHaveCount(0)
  await expect(addEmoji).toBeFocused()

  await name.fill("Renamed study")
  await window.keyboard.press("Enter")
  await expect(dialog).toHaveCount(0)
  await expect(window.getByTestId("project-item")).toContainText("Renamed study")
})
