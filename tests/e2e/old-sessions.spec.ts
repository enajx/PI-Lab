import { execFile } from "node:child_process"
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { DaemonClient, type SessionInfo } from "../../packages/pty-daemon/src/index"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"
import { connectServer, processAlive, readServerDiscovery } from "./fixtures/serverClient"
import { stopServerIn } from "./fixtures/stopServer"

const execFileAsync = promisify(execFile)
const desktop = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string

/** Test-only stand-in for a later build with other daemon code (see daemon-drain.spec.ts). */
const CODE_UPDATE = { PI_LAB_TEST_DAEMON_FINGERPRINT: "d4a1c0de00000003" }

interface DaemonProcess {
  pid: number
  socketPath: string
}

/** The PTY daemon processes serving sockets in `dataDir`, from the process list. */
async function daemonProcesses(dataDir: string): Promise<DaemonProcess[]> {
  const { stdout } = await execFileAsync("ps", ["-axww", "-o", "pid=,command="])
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+.*\/pty-daemon\/index\.js (.+)$/.exec(line)
    const socketPath = match?.[2]?.trim()
    return match?.[1] && socketPath?.startsWith(`${dataDir}/`)
      ? [{ pid: Number(match[1]), socketPath }]
      : []
  })
}

/** The code fingerprint of the daemon that runs `sessionId`, asked over its socket; null when none. */
async function ownerFingerprint(dataDir: string, sessionId: string): Promise<string | null> {
  for (const daemon of await daemonProcesses(dataDir)) {
    const client = new DaemonClient(daemon.socketPath)
    await client.connect()
    const identity = await client.identity()
    const sessions = await client.list()
    client.close()
    if (sessions.some((session) => session.id === sessionId && session.alive)) {
      return identity.fingerprint
    }
  }
  return null
}

/** Child processes of `parentPid` whose command line is `command`. */
async function childrenRunning(parentPid: number, command: string): Promise<number[]> {
  const { stdout } = await execFileAsync("ps", ["-axww", "-o", "pid=,ppid=,command="])
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
    return match && Number(match[2]) === parentPid && match[3]?.trim() === command
      ? [Number(match[1])]
      : []
  })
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

function flagValue(launch: Launch | undefined, flag: string): string | undefined {
  if (!launch) return undefined
  const index = launch.args.indexOf(flag)
  return index >= 0 ? launch.args[index + 1] : undefined
}

/**
 * The stand-in for Claude Code: logs its folder and arguments, saves its
 * conversation file when given `--session-id` and echoes input lines.
 */
function standInScript(log: string): string {
  return [
    "#!/bin/sh",
    // The model picker also calls Claude. Only log interactive launches.
    'case "$*" in *--output-format*stream-json*) exit 1;; esac',
    `printf '%s|%s\\n' "$(/bin/pwd -P)" "$*" >> '${log}'`,
    'previous=""',
    'for arg in "$@"; do',
    '  if [ "$previous" = "--session-id" ]; then',
    '    mkdir -p "$CLAUDE_CONFIG_DIR/projects/stand-in"',
    '    : > "$CLAUDE_CONFIG_DIR/projects/stand-in/$arg.jsonl"',
    "  fi",
    '  previous="$arg"',
    "done",
    'while read -r line; do echo "got $line"; done',
    "",
  ].join("\n")
}

/**
 * Real built app (hidden windows, own data folder with production socket
 * names, own Claude config folder). Claude Code is pinned to a stand-in script
 * (never the real agent). `PI_LAB_TEST_DAEMON_FINGERPRINT` stands in for an
 * update with other daemon code, so the first run's daemon drains.
 */
test("terminals on an older daemon are shown in Settings and on their tabs, Restart them moves idle shells and agents to the new daemon while runs and shells running a command keep going there, and the moves outlive a server restart", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(300_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-e2e-old-")))
  const repoDir = join(dataDir, "repo")
  const standIn = join(dataDir, "claude-stand-in")
  const log = join(dataDir, "claude-launches.log")
  let app: ElectronApplication | null = null

  const launch = (extra: Record<string, string>): Promise<ElectronApplication> =>
    electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_TEST_RETAIN_DAEMON: "1",
        PI_LAB_TEST_RETAIN_SERVER: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: "",
        PI_LAB_TEST_OPEN_PROJECT: repoDir,
        CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
        ...extra,
      },
    })
  const start = async (extra: Record<string, string>): Promise<Page> => {
    app = await launch(extra)
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    return window
  }
  /** Restart to Update's quit path: the server and the daemons keep running. */
  const restartToUpdate = async (): Promise<void> => {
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
  const listed = async (): Promise<SessionInfo[]> => {
    const { client, close } = connectServer(dataDir)
    const sessions = await client.terminal.list.query()
    close()
    return sessions.filter((session) => session.alive)
  }
  const typeInto = async (window: Page, text: string): Promise<void> => {
    const terminal = window.locator('[data-testid="terminal"]:visible')
    await terminal.locator(".xterm-helper-textarea").focus()
    await window.keyboard.insertText(text)
    await window.keyboard.press("Enter")
  }

  try {
    await execFileAsync("git", ["init", "-b", "main", repoDir])
    await writeFile(join(repoDir, "notes.md"), "# Old sessions fixture\n")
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
    await writeFile(standIn, standInScript(log))
    await chmod(standIn, 0o755)

    // Run 1, this build: a shell running `sleep 600`, a shell at its prompt, a
    // Claude Code agent, and a run (a command started as itself, as a Python
    // run is) with no tab. The shells are the user's login shell ($SHELL).
    let window = await start({})
    const pinned = connectServer(dataDir)
    await pinned.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": standIn, codex: standIn, gemini: standIn },
    })
    pinned.close()
    await window.getByTestId("nav-settings").click()
    const restoreTabs = window.getByTestId("settings-restore-project-tabs")
    if ((await restoreTabs.getAttribute("aria-checked")) !== "true") await restoreTabs.click()
    await expect(window.getByTestId("settings-old-sessions")).toHaveCount(0)
    await window.getByTestId("settings-back").click()
    await window.getByTestId("project-item").click()
    await window.getByTestId("central-add-menu").click()
    await window.getByTestId("central-add-terminal").click()
    await expect.poll(async () => (await listed()).length, { timeout: 30_000 }).toBe(1)
    const [shell] = await listed()
    if (!shell?.pid) throw new Error("no shell")
    await typeInto(window, "sleep 600")
    await expect
      .poll(async () => (await childrenRunning(shell.pid as number, "sleep 600")).length, {
        timeout: 30_000,
      })
      .toBe(1)
    const [sleepPid] = await childrenRunning(shell.pid, "sleep 600")
    await window.getByTestId("central-add-menu").click()
    await window.getByTestId("central-add-terminal").click()
    await expect.poll(async () => (await listed()).length, { timeout: 30_000 }).toBe(2)
    const idleShell = (await listed()).find((session) => session.id !== shell.id)
    if (!idleShell) throw new Error("no second shell")
    await window.getByTestId("central-add-menu").click()
    await window.getByTestId("central-add-agent").click()
    const chooser = window.getByTestId("new-agent-dialog")
    await chooser.getByLabel("Claude Code").locator("..").click()
    await chooser.getByRole("button", { name: "Start agent" }).click()
    await expect(chooser).toBeHidden()
    await expect.poll(async () => (await launches(log)).length).toBe(1)
    const conversationId = flagValue((await launches(log))[0], "--session-id")
    expect(conversationId).toMatch(/^[0-9a-f-]{36}$/)
    const tabIds = (await listed()).map((session) => session.id).sort()
    expect(tabIds).toHaveLength(3)
    const runner = connectServer(dataDir)
    const run = await runner.client.terminal.spawn.mutate({
      command: "/bin/sleep",
      args: ["600"],
      cwd: repoDir,
      cols: 80,
      rows: 24,
    })
    runner.close()
    const runPid = (await listed()).find((session) => session.id === run.sessionId)?.pid
    expect(runPid).toBeGreaterThan(0)
    const oldIds = [...tabIds, run.sessionId]
    const [oldDaemon] = await daemonProcesses(dataDir)
    await restartToUpdate()

    // Run 2, an update with other daemon code: every session stays on the old daemon.
    window = await start(CODE_UPDATE)
    await window.getByTestId("project-item").click()
    await expect(window.getByTestId("central-tab")).toHaveCount(3, { timeout: 30_000 })
    const marks = window.getByTestId("session-old-version")
    const restartMarks = window.locator(
      '[data-testid="session-old-version"][title*="terminals run on an older version"]',
    )
    await expect(marks).toHaveCount(3, { timeout: 30_000 })
    await expect(restartMarks).toHaveCount(2)
    await expect(restartMarks.first()).toHaveAttribute(
      "title",
      /2 terminals run on an older version/,
    )
    await window.getByTestId("nav-settings").click()
    const note = window.getByTestId("settings-old-sessions")
    await expect(note).toContainText("2 terminals run on an older version", { timeout: 30_000 })
    const runsNote = window.getByTestId("settings-old-runs")
    await expect(runsNote).toHaveText("2 runs keep going on the older version")
    for (const id of oldIds) {
      expect(await ownerFingerprint(dataDir, id)).not.toBe(
        CODE_UPDATE.PI_LAB_TEST_DAEMON_FINGERPRINT,
      )
    }

    await window.getByTestId("settings-restart-old-sessions").click()
    await expect(note).toHaveCount(0, { timeout: 60_000 })

    // The run and the shell running `sleep 600` keep going on the old daemon.
    await expect(runsNote).toHaveText("2 runs keep going on the older version")
    for (const id of [run.sessionId, shell.id]) {
      expect(await ownerFingerprint(dataDir, id)).not.toBe(
        CODE_UPDATE.PI_LAB_TEST_DAEMON_FINGERPRINT,
      )
    }
    expect(() => process.kill(runPid as number, 0)).not.toThrow()
    expect(() => process.kill(sleepPid as number, 0)).not.toThrow()

    // The agent resumed its conversation in the same folder; the shell is fresh there.
    const all = await launches(log)
    expect(all).toHaveLength(2)
    expect(flagValue(all[1], "--resume")).toBe(conversationId)
    expect(all[1]?.cwd).toBe(repoDir)
    const now = (await listed()).filter(
      (session) => session.id !== run.sessionId && session.id !== shell.id,
    )
    expect(now).toHaveLength(2)
    for (const session of now) {
      expect(oldIds).not.toContain(session.id)
      expect(await ownerFingerprint(dataDir, session.id)).toBe(
        CODE_UPDATE.PI_LAB_TEST_DAEMON_FINGERPRINT,
      )
      expect(await realpath(session.cwd)).toBe(repoDir)
    }

    // The tabs stay and attach to the new sessions; only the busy shell keeps its mark.
    await window.getByTestId("settings-back").click()
    await window.getByTestId("project-item").click()
    await expect(window.getByTestId("central-tab")).toHaveCount(3)
    await expect(restartMarks).toHaveCount(0, { timeout: 30_000 })
    await expect(marks).toHaveCount(1)
    await typeInto(window, "AFTER-RESTART")
    await expect(window.locator('[data-testid="terminal"]:visible')).toContainText(
      "got AFTER-RESTART",
    )

    // After a server restart (here a crash) the tabs still find the new sessions:
    // nothing new starts.
    const liveBefore = (await listed()).map((session) => session.id).sort()
    await restartToUpdate()
    const serverPid = readServerDiscovery(dataDir)?.pid as number
    process.kill(serverPid, "SIGKILL")
    await expect.poll(() => processAlive(serverPid)).toBe(false)
    window = await start(CODE_UPDATE)
    expect(readServerDiscovery(dataDir)?.pid).not.toBe(serverPid)
    await window.getByTestId("project-item").click()
    await expect(window.getByTestId("central-tab")).toHaveCount(3, { timeout: 30_000 })
    await expect(window.locator('[data-testid="terminal"]:visible')).toContainText(
      "got AFTER-RESTART",
      { timeout: 30_000 },
    )
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    expect((await listed()).map((session) => session.id).sort()).toEqual(liveBefore)
    expect(await launches(log)).toHaveLength(2)

    // The run and `sleep 600` end; the shell is back at its prompt, so Restart
    // them now reopens it, and the old daemon exits by the drain rule.
    expect(await daemonProcesses(dataDir)).toHaveLength(2)
    process.kill(runPid as number, "SIGTERM")
    process.kill(sleepPid as number, "SIGTERM")
    await window.getByTestId("nav-settings").click()
    const noteNow = window.getByTestId("settings-old-sessions")
    await expect(noteNow).toContainText("1 terminal runs on an older version", {
      timeout: 30_000,
    })
    await window.getByTestId("settings-restart-old-sessions").click()
    await expect(noteNow).toHaveCount(0, { timeout: 60_000 })
    expect(await launches(log)).toHaveLength(2)
    await expect
      .poll(async () => (await daemonProcesses(dataDir)).map((daemon) => daemon.pid), {
        timeout: 45_000,
      })
      .not.toContain(oldDaemon?.pid)
    expect(await daemonProcesses(dataDir)).toHaveLength(1)
    expect(await listed()).toHaveLength(3)
    await expect(window.getByTestId("settings-pty-daemon")).toBeVisible()
    await expect(window.getByTestId("settings-old-runs")).toHaveCount(0, { timeout: 30_000 })
  } finally {
    await app
      ?.evaluate(({ dialog }) => {
        dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
      })
      .catch(() => undefined)
    await (app as ElectronApplication | null)?.close()
    await stopServerIn(dataDir).catch(() => undefined)
    for (const daemon of await daemonProcesses(dataDir)) process.kill(daemon.pid, "SIGTERM")
    await rm(dataDir, { recursive: true, force: true })
  }
})
