import { execFile } from "node:child_process"
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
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
const desktop = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string

/** Processes whose command line contains `text` (this test's own paths only). */
async function pidsMatching(text: string): Promise<number[]> {
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,command="])
  return stdout
    .split("\n")
    .filter((line) => line.includes(text))
    .map((line) => Number(line.trim().split(/\s+/)[0]))
}

/** One launch of the stand-in agent: its working folder and its arguments. */
interface Launch {
  cwd: string
  args: string[]
}

async function launches(log: string): Promise<Launch[]> {
  const text = await readFile(log, "utf8").catch(() => "")
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const [cwd = "", args = ""] = line.split("|")
      return { cwd, args: args.split(" ").filter((arg) => arg.length > 0) }
    })
}

/** The value after `flag` in a launch's arguments. */
function flagValue(launch: Launch | undefined, flag: string): string | undefined {
  if (!launch) return undefined
  const index = launch.args.indexOf(flag)
  return index >= 0 ? launch.args[index + 1] : undefined
}

async function startClaude(window: Page): Promise<void> {
  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()
  const chooser = window.getByTestId("new-agent-dialog")
  await chooser.getByLabel("Claude Code").locator("..").click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(chooser).toBeHidden()
}

/**
 * Real built app (hidden windows, own data folder and daemon socket). The
 * Claude Code executable is pinned in Settings to a stand-in script that logs
 * its folder and arguments and then runs `cat`, so no real agent starts; every
 * agent launch must appear in the log. Killing the daemon while the server is
 * stopped stands in for a reboot.
 */
test("an agent whose process is gone resumes on its conversation; a closed one does not; a live one is not started twice", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-e2e-resume-")))
  const repoDir = join(dataDir, "repo")
  const socketPath = join(dataDir, "daemon.sock")
  const standIn = join(dataDir, "claude-stand-in")
  const log = join(dataDir, "claude-launches.log")
  let app: ElectronApplication | null = null

  const launch = (): Promise<ElectronApplication> =>
    electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        // Closing the app stops this test's server but keeps the daemon and its agents.
        PI_LAB_TEST_RETAIN_DAEMON: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: socketPath,
        PI_LAB_TEST_OPEN_PROJECT: repoDir,
      },
    })
  /** Restart to Update's quit path: agents keep running in the daemon. */
  const closeKeepingAgents = async (): Promise<void> => {
    if (!app) return
    const closed = app.waitForEvent("close")
    await app.evaluate(() => {
      const hook = (globalThis as { piLabTestRestartToUpdate?: () => void })
        .piLabTestRestartToUpdate
      if (!hook) throw new Error("Missing Restart to Update test seam")
      setImmediate(hook)
    })
    await closed
    app = null
  }
  const openProject = async (): Promise<Page> => {
    app = await launch()
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await window.getByTestId("project-item").click()
    return window
  }

  try {
    await execFileAsync("git", ["init", "-b", "main", repoDir])
    await writeFile(join(repoDir, "notes.md"), "# Resume fixture\n")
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
      "fixture",
    ])
    await writeFile(
      standIn,
      // `cat` runs as a child (no exec), so the script path stays in the process list.
      `#!/bin/sh\nprintf '%s|%s\\n' "$(/bin/pwd -P)" "$*" >> '${log}'\n/bin/cat\n`,
    )
    await chmod(standIn, 0o755)

    // 1. Pin every agent executable to the stand-in, start two Claude Code agents, close one.
    app = await launch()
    let window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    const server = connectServer(dataDir)
    await server.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": standIn, codex: standIn, gemini: standIn },
    })
    server.close()
    await window.getByTestId("nav-settings").click()
    const restoreTabs = window.getByTestId("settings-restore-project-tabs")
    if ((await restoreTabs.getAttribute("aria-checked")) !== "true") await restoreTabs.click()
    await window.getByTestId("settings-back").click()
    await window.getByTestId("project-item").click()

    await startClaude(window)
    await expect.poll(async () => (await launches(log)).length).toBe(1)
    await startClaude(window)
    await expect.poll(async () => (await launches(log)).length).toBe(2)
    const [kept, closed] = await launches(log)
    const keptId = flagValue(kept, "--session-id")
    const closedId = flagValue(closed, "--session-id")
    expect(keptId).toMatch(/^[0-9a-f-]{36}$/)
    expect(closedId).toMatch(/^[0-9a-f-]{36}$/)
    expect(kept?.cwd).toBe(repoDir)
    // The second agent is active: the user closes its tab.
    await window
      .locator('[data-testid="central-tab"][data-active="true"]')
      .getByTestId("central-tab-close")
      .click()
    await expect(window.getByTestId("central-tab")).toHaveCount(1)
    await expect.poll(async () => (await pidsMatching(standIn)).length).toBe(1)
    await closeKeepingAgents()

    // 2. The agent still runs in the daemon: reopening attaches to it, nothing starts.
    window = await openProject()
    const terminal = window.locator('[data-testid="terminal"]:visible')
    await terminal.locator(".xterm-helper-textarea").focus()
    await window.keyboard.insertText("STILL-ALIVE")
    await expect(terminal).toContainText("STILL-ALIVE")
    expect(await launches(log)).toHaveLength(2)
    await expect(window.getByTestId("session-restore-outcome")).toHaveCount(0)
    await closeKeepingAgents()

    // 3. Stand-in for a reboot: the server is stopped and the daemon is killed.
    const daemonPids = await pidsMatching(`/pty-daemon/index.js ${socketPath}`)
    expect(daemonPids).toHaveLength(1)
    for (const pid of daemonPids) process.kill(pid, "SIGKILL")
    await expect.poll(async () => (await pidsMatching(standIn)).length).toBe(0)

    window = await openProject()
    const outcome = window.getByTestId("session-restore-outcome")
    await expect(outcome).toHaveAttribute("data-outcome", "resumed", { timeout: 30_000 })
    await expect(outcome).toHaveText("resumed")
    const all = await launches(log)
    expect(all).toHaveLength(3)
    expect(flagValue(all[2], "--resume")).toBe(keptId)
    expect(flagValue(all[2], "--session-id")).toBeUndefined()
    expect(all[2]?.cwd).toBe(repoDir)
    expect(all.some((entry) => flagValue(entry, "--resume") === closedId)).toBe(false)
    const resumed = window.locator('[data-testid="terminal"]:visible')
    await resumed.locator(".xterm-helper-textarea").focus()
    await window.keyboard.insertText("RESUMED-ECHO")
    await expect(resumed).toContainText("RESUMED-ECHO")
    expect(await pidsMatching(standIn)).toHaveLength(1)
  } finally {
    await closeKeepingAgents().catch(() => undefined)
    for (const pid of await pidsMatching(`/pty-daemon/index.js ${socketPath}`)) {
      process.kill(pid, "SIGTERM")
    }
    await expect.poll(async () => (await pidsMatching(standIn)).length, { timeout: 15_000 }).toBe(0)
    await rm(dataDir, { recursive: true, force: true })
  }
})
