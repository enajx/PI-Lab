import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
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
 * Whole-app E2E (real build, real server, real pty-daemon, real xterm.js):
 * a program in a project terminal tab sends terminal queries (DA1, cursor
 * position, OSC 10/11 colours) at startup and logs every byte it receives on
 * stdin. Reattaching the tab (another tab in front and back, the Dashboard and
 * back, a window reload) must send it no input: xterm.js must not answer the
 * old queries again. Input typed after the reattach and queries the program
 * sends live must still go through.
 */
const execFileAsync = promisify(execFile)
const DESKTOP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

/** Time a reattached tab gets to send stray input before the log is checked. */
const SETTLE_MS = 2_000

/**
 * The probe: raw stdin, one hex line per input chunk in the log file, its pid
 * next to the log, queries at startup and again on SIGUSR1.
 */
const PROBE = `
const fs = require("fs")
const log = process.argv[2]
fs.writeFileSync(log, "")
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on("data", (chunk) => fs.appendFileSync(log, chunk.toString("hex") + "\\n"))
const ask = (tag) =>
  process.stdout.write("QUERY-" + tag + "\\x1b[c\\x1b[6n\\x1b]10;?\\x07\\x1b]11;?\\x07\\r\\n")
process.on("SIGUSR1", () => ask("LIVE"))
fs.writeFileSync(log + ".pid", String(process.pid))
ask("START")
`

let app: ElectronApplication
let dataDir: string
let repoDir: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-replay-queries-"))
  repoDir = join(dataDir, "repo")
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  await writeFile(join(repoDir, "notes.md"), "# Replay queries fixture\n")
  const git = (args: string[]) => execFileAsync("git", ["-C", repoDir, ...args])
  await git(["add", "."])
  await git([
    "-c",
    "user.name=PI Lab Test",
    "-c",
    "user.email=test@pi-lab.local",
    "commit",
    "-m",
    "fixture",
  ])
  await writeFile(join(dataDir, "probe.cjs"), PROBE)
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
  // The open shells make quitting ask; choose Quit.
  await app
    ?.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
    })
    .catch(() => undefined)
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

function visibleTerminal(page: Page): Locator {
  return page.locator('[data-testid="terminal"]:visible')
}

/** Every input chunk the probe received, as hex lines. */
async function probeInput(log: string): Promise<string[]> {
  return (await readFile(log, "utf8")).split("\n").filter((line) => line.length > 0)
}

/** The probe received nothing new while the reattached tab settled. */
async function expectNoNewInput(page: Page, log: string, before: string[]): Promise<void> {
  await page.waitForTimeout(SETTLE_MS)
  expect(await probeInput(log)).toEqual(before)
}

const hex = (text: string): string => Buffer.from(text, "latin1").toString("hex")
/** xterm.js answers: DA1 (`CSI ? … c`), cursor position (`CSI r ; c R`), OSC 10 and 11. */
const ANSWERS = [/1b5b3f[0-9a-f]*63/, /1b5b[0-9a-f]*3b[0-9a-f]*52/, /1b5d31303b/, /1b5d31313b/]

function expectAllAnswers(lines: string[]): void {
  const joined = lines.join("")
  for (const answer of ANSWERS) expect(joined).toMatch(answer)
}

test("reattaching a terminal tab does not answer its old terminal queries again", async () => {
  test.setTimeout(120_000)
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  // A window reload restores the project's tabs onto their live sessions.
  await page.getByTestId("nav-settings").click()
  const restoreTabs = page.getByTestId("settings-restore-project-tabs")
  if ((await restoreTabs.getAttribute("aria-checked")) !== "true") await restoreTabs.click()
  await page.getByTestId("settings-back").click()

  await page.getByTestId("project-item").click()
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-terminal").click()
  const terminal = visibleTerminal(page)
  await expect(terminal).toBeVisible({ timeout: 30_000 })
  const log = join(dataDir, "probe-input.log")
  await terminal.locator(".xterm-helper-textarea").focus()
  await page.keyboard.insertText(`'${process.execPath}' '${join(dataDir, "probe.cjs")}' '${log}'\r`)
  await expect(terminal).toContainText("QUERY-START")
  // The tab answered the startup queries once, live.
  await expect.poll(async () => (await probeInput(log)).join("")).toMatch(ANSWERS[3] as RegExp)
  await page.waitForTimeout(SETTLE_MS)
  const startup = await probeInput(log)
  expectAllAnswers(startup)

  // 1. Another tab in front, then this one again (the stream ends and resumes).
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-terminal").click()
  await expect(page.getByTestId("central-tab")).toHaveCount(2)
  await page.getByTestId("central-tab").first().click()
  await expect(visibleTerminal(page)).toContainText("QUERY-START")
  await expectNoNewInput(page, log, startup)

  // 2. The Dashboard, then the project again.
  await page.getByTestId("nav-dashboard").click()
  await page.getByTestId("project-item").click()
  await page.getByTestId("central-tab").first().click()
  await expect(visibleTerminal(page)).toContainText("QUERY-START")
  await expectNoNewInput(page, log, startup)

  // 3. A window reload: a new xterm attaches to the running session.
  // The reload stays on the project page and restores both tabs.
  await page.reload()
  await expect(page.getByTestId("central-tab")).toHaveCount(2, { timeout: 30_000 })
  await page.getByTestId("central-tab").first().click()
  await expect(visibleTerminal(page)).toContainText("QUERY-START")
  await expectNoNewInput(page, log, startup)

  // Input typed after the reattach still reaches the program.
  await visibleTerminal(page).locator(".xterm-helper-textarea").focus()
  await page.keyboard.insertText("x")
  await expect.poll(() => probeInput(log)).toEqual([...startup, hex("x")])

  // Queries the program sends live are still answered.
  const pid = Number(await readFile(`${log}.pid`, "utf8"))
  process.kill(pid, "SIGUSR1")
  await expect(visibleTerminal(page)).toContainText("QUERY-LIVE")
  await expect
    .poll(async () => (await probeInput(log)).slice(startup.length + 1).join(""))
    .toMatch(ANSWERS[3] as RegExp)
  await page.waitForTimeout(SETTLE_MS)
  expectAllAnswers((await probeInput(log)).slice(startup.length + 1))
})
