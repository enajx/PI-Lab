import { execFile } from "node:child_process"
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { DaemonClient } from "../../packages/pty-daemon/src/index"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"
import { connectServer, processAlive, readServerDiscovery } from "./fixtures/serverClient"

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

/**
 * The stand-in for Claude Code: logs its folder and arguments to `log`, saves
 * its conversation file when given `--session-id`, echoes input lines and
 * exits on "quit".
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
    'while read -r line; do [ "$line" = quit ] && exit 0; echo "got $line"; done',
    "",
  ].join("\n")
}

async function startClaude(window: Page): Promise<void> {
  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()
  const chooser = window.getByTestId("new-agent-dialog")
  await chooser.getByLabel("Claude Code").locator("..").click()
  await expect(chooser.getByTestId("start-branch")).toBeVisible()
  await chooser.getByTestId("start-main").check()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(chooser).toBeHidden()
}

/**
 * Real built app (hidden windows, own data folder, daemon socket and Claude
 * config folder). The Claude Code executable is pinned in Settings to a
 * stand-in script that logs its folder and arguments, saves its conversation
 * file when given `--session-id` (as Claude does once something was typed),
 * echoes input and exits on "quit"; no real agent starts, and every launch
 * must appear in the log. `PI_LAB_TEST_BOOT_ID` stands in for the Mac's boot
 * id, so a new value is a reboot.
 */
test("agents running before a restart come back at server start; ended, closed and quit ones do not", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(300_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-e2e-resume-")))
  const repoDir = join(dataDir, "repo")
  const socketPath = join(dataDir, "daemon.sock")
  const standIn = join(dataDir, "claude-stand-in")
  const log = join(dataDir, "claude-launches.log")
  let app: ElectronApplication | null = null

  const launch = (bootId: string): Promise<ElectronApplication> =>
    electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        // Closing the app stops this test's server but keeps the daemon and its agents.
        PI_LAB_TEST_RETAIN_DAEMON: "1",
        PI_LAB_TEST_BOOT_ID: bootId,
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: socketPath,
        PI_LAB_TEST_OPEN_PROJECT: repoDir,
        CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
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
  const start = async (bootId: string): Promise<Page> => {
    app = await launch(bootId)
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    return window
  }
  const typeInto = async (window: Page, text: string): Promise<void> => {
    const terminal = window.locator('[data-testid="terminal"]:visible')
    await terminal.locator(".xterm-helper-textarea").focus()
    await window.keyboard.insertText(text)
    await window.keyboard.press("Enter")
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
    await writeFile(standIn, standInScript(log))
    await chmod(standIn, 0o755)

    // 1. Boot 1: three Claude Code agents. One exits by itself, one is killed by
    //    SIGTERM (as the system does at shutdown), one keeps running.
    let window = await start("boot-1")
    const pinned = connectServer(dataDir)
    await pinned.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": standIn, codex: standIn, gemini: standIn },
    })
    pinned.close()
    await window.getByTestId("nav-settings").click()
    const restoreTabs = window.getByTestId("settings-restore-project-tabs")
    if ((await restoreTabs.getAttribute("aria-checked")) !== "true") await restoreTabs.click()
    await window.getByTestId("settings-back").click()
    await window.getByTestId("project-item").click()
    for (let count = 1; count <= 3; count += 1) {
      await startClaude(window)
      await expect.poll(async () => (await launches(log)).length).toBe(count)
    }
    const [running, killed, ended] = await launches(log)
    const runningId = flagValue(running, "--session-id")
    const killedId = flagValue(killed, "--session-id")
    const endedId = flagValue(ended, "--session-id")
    for (const id of [runningId, killedId, endedId]) expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(running?.cwd).toBe(repoDir)
    // The third agent's tab is active: it exits by itself.
    await typeInto(window, "quit")
    await expect.poll(async () => (await pidsMatching(`--session-id ${endedId}`)).length).toBe(0)
    for (const pid of await pidsMatching(`--session-id ${killedId}`)) process.kill(pid, "SIGTERM")
    await expect.poll(async () => (await pidsMatching(`--session-id ${killedId}`)).length).toBe(0)
    // The system's shutdown notice follows within the window (what the desktop
    // app sends on Electron's powerMonitor "shutdown").
    const notice = connectServer(dataDir)
    await notice.client.server.systemShutdown.mutate()
    notice.close()
    // Past the window: without the notice the exit would now be `killed`.
    await new Promise((resolve) => setTimeout(resolve, 6_000))
    await closeKeepingAgents()

    // 2. Stand-in for a reboot: the server is stopped, the daemon and its agents
    //    are killed, and the boot id changes. The server alone brings back the
    //    two agents that were running, before the project is opened.
    for (const pid of await pidsMatching(`/pty-daemon/index.js ${socketPath}`)) {
      process.kill(pid, "SIGKILL")
    }
    await expect.poll(async () => (await pidsMatching(standIn)).length).toBe(0)
    window = await start("boot-2")
    await expect.poll(async () => (await launches(log)).length, { timeout: 30_000 }).toBe(5)
    const restarted = (await launches(log)).slice(3)
    expect(restarted.map((entry) => flagValue(entry, "--resume")).sort()).toEqual(
      [runningId, killedId].sort(),
    )
    expect(restarted.every((entry) => entry.cwd === repoDir)).toBe(true)
    expect(await pidsMatching(standIn)).toHaveLength(2)
    // Opening the project attaches the two tabs; the ended agent's tab is gone.
    await window.getByTestId("project-item").click()
    const outcomes = window.getByTestId("session-restore-outcome")
    await expect(outcomes).toHaveCount(2, { timeout: 30_000 })
    for (const outcome of await outcomes.all()) {
      await expect(outcome).toHaveAttribute("data-outcome", "resumed")
      await expect(outcome).toHaveText("resumed")
    }
    await expect(window.getByTestId("central-tab")).toHaveCount(2)
    await typeInto(window, "RESUMED-ECHO")
    await expect(window.locator('[data-testid="terminal"]:visible')).toContainText(
      "got RESUMED-ECHO",
    )
    expect(await launches(log)).toHaveLength(5)

    // 3. One agent ends by a signal PI Lab did not send; its tab stays open. Then the
    //    user's Quit (Stop Server and Agents) and a Mac restart: nothing comes back.
    for (const pid of await pidsMatching(`--resume ${killedId}`)) process.kill(pid, "SIGTERM")
    await expect.poll(async () => (await pidsMatching(`--resume ${killedId}`)).length).toBe(0)
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    const discovery = readServerDiscovery(dataDir)
    const stopping = connectServer(dataDir)
    await stopping.client.server.stop.mutate({ stopAgents: true })
    stopping.close()
    await expect.poll(async () => (await pidsMatching(standIn)).length).toBe(0)
    if (discovery) await expect.poll(() => processAlive(discovery.pid)).toBe(false)
    await closeKeepingAgents()
    window = await start("boot-3")
    await window.getByTestId("project-item").click()
    await expect(window.getByTestId("central-launcher")).toBeVisible({ timeout: 30_000 })
    await new Promise((resolve) => setTimeout(resolve, 4_000))
    expect(await launches(log)).toHaveLength(5)
    expect(await pidsMatching(standIn)).toHaveLength(0)
    await expect(window.getByTestId("central-tab")).toHaveCount(0)
  } finally {
    await closeKeepingAgents().catch(() => undefined)
    for (const pid of await pidsMatching(`/pty-daemon/index.js ${socketPath}`)) {
      process.kill(pid, "SIGTERM")
    }
    await expect.poll(async () => (await pidsMatching(standIn)).length, { timeout: 15_000 }).toBe(0)
    await rm(dataDir, { recursive: true, force: true })
  }
})

/**
 * Same setup as above, with Restore project tabs off. A daemon crash while the
 * server runs: the server restarts the agents when it reconnects, and tabs
 * opened in between wait for them. An agent that exits while no server watches,
 * on a daemon that still runs, is not restarted. After a reboot the agents come
 * back with no tab and are listed in the project's Agents box.
 */
test("a daemon crash restarts agents at the reconnect; an agent ended unwatched does not come back; with tabs off they show in the Agents box and task settings survive reboot", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(300_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-e2e-crash-")))
  const repoDir = join(dataDir, "repo")
  const socketPath = join(dataDir, "daemon.sock")
  const standIn = join(dataDir, "claude-stand-in")
  const log = join(dataDir, "claude-launches.log")
  let app: ElectronApplication | null = null
  const launchApp = (bootId: string): Promise<ElectronApplication> =>
    electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_TEST_RETAIN_DAEMON: "1",
        PI_LAB_TEST_BOOT_ID: bootId,
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: socketPath,
        PI_LAB_TEST_OPEN_PROJECT: repoDir,
        CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
      },
    })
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
  const start = async (bootId: string): Promise<Page> => {
    app = await launchApp(bootId)
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    return window
  }
  const resumedIds = async (): Promise<string[]> =>
    (await launches(log)).flatMap((entry) => {
      const id = flagValue(entry, "--resume")
      return id ? [id] : []
    })

  try {
    await execFileAsync("git", ["init", "-b", "main", repoDir])
    await writeFile(join(repoDir, "notes.md"), "# Crash fixture\n")
    await writeFile(join(repoDir, "TODO.md"), "- [~] Plot results #id/plot\n")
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

    let window = await start("boot-1")
    const pinned = connectServer(dataDir)
    await pinned.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": standIn, codex: standIn, gemini: standIn },
    })
    pinned.close()
    await window.getByTestId("nav-settings").click()
    const restoreTabs = window.getByTestId("settings-restore-project-tabs")
    if ((await restoreTabs.getAttribute("aria-checked")) === "true") await restoreTabs.click()
    await expect(restoreTabs).toHaveAttribute("aria-checked", "false")
    await window.getByTestId("settings-back").click()
    await window.getByTestId("project-item").click()
    for (let count = 1; count <= 3; count += 1) {
      await startClaude(window)
      await expect.poll(async () => (await launches(log)).length).toBe(count)
    }
    const ids = (await launches(log)).map((entry) => String(flagValue(entry, "--session-id")))

    // 1. The daemon crashes while the server runs, with the project view closed.
    await window.getByTestId("nav-dashboard").click()
    for (const pid of await pidsMatching(`/pty-daemon/index.js ${socketPath}`)) {
      process.kill(pid, "SIGKILL")
    }
    // Opened at once: the tabs wait for the restart that follows the reconnect.
    await window.getByTestId("project-item").click()
    const outcomes = window.getByTestId("session-restore-outcome")
    await expect(outcomes).toHaveCount(3, { timeout: 60_000 })
    for (const outcome of await outcomes.all()) {
      await expect(outcome).toHaveAttribute("data-outcome", "resumed")
    }
    expect((await resumedIds()).sort()).toEqual([...ids].sort())
    expect(await pidsMatching(standIn)).toHaveLength(3)

    // 2. With no server watching, the third agent exits by itself; its daemon keeps running.
    await closeKeepingAgents()
    const daemon = new DaemonClient(socketPath)
    await daemon.connect()
    const third = (await daemon.list()).find(
      (session) => session.alive && session.args.includes(String(ids[2])),
    )
    if (!third) throw new Error("The third agent is not running")
    await daemon.write(third.id, "quit\n")
    daemon.close()
    await expect.poll(async () => (await pidsMatching(`--resume ${ids[2]}`)).length).toBe(0)
    window = await start("boot-1")
    await new Promise((resolve) => setTimeout(resolve, 4_000))
    expect(await resumedIds()).toHaveLength(3)
    expect(await pidsMatching(standIn)).toHaveLength(2)

    // 3. A task launch uses its own model and the effort from Settings at launch.
    const server = connectServer(dataDir)
    const [project] = await server.client.projects.list.query()
    if (!project) throw new Error("Missing task project")
    await server.client.settings.updateAgents.mutate({
      launchDefaults: { "claude-code": { model: "settings-model", effort: "high" } },
    })
    await server.client.sessions.start.mutate({
      projectId: project.id,
      agentId: "claude-code",
      origin: "project",
      workspaceMode: "main",
      task: { relPath: "TODO.md", id: "plot" },
      model: "task-model",
      effort: null,
    })
    await expect.poll(async () => (await launches(log)).length).toBe(7)
    const task = (await launches(log)).at(-1)
    const taskId = flagValue(task, "--session-id")
    expect(taskId).toBeTruthy()
    expect(flagValue(task, "--model")).toBe("task-model")
    expect(flagValue(task, "--effort")).toBe("high")
    await server.client.settings.updateAgents.mutate({
      launchDefaults: { "claude-code": { model: "new-model", effort: "low" } },
    })
    server.close()

    // A reboot with Restore project tabs off: all three agents come back with
    // no tab, and the project's Agents box lists them.
    await closeKeepingAgents()
    for (const pid of await pidsMatching(`/pty-daemon/index.js ${socketPath}`)) {
      process.kill(pid, "SIGKILL")
    }
    await expect.poll(async () => (await pidsMatching(standIn)).length).toBe(0)
    window = await start("boot-2")
    await expect.poll(async () => (await resumedIds()).length, { timeout: 30_000 }).toBe(6)
    expect((await resumedIds()).slice(3).sort()).toEqual([ids[0], ids[1], taskId].sort())
    const resumed = (await launches(log)).find((entry) => flagValue(entry, "--resume") === taskId)
    expect(flagValue(resumed, "--model")).toBe("task-model")
    expect(flagValue(resumed, "--effort")).toBe("high")
    await window.getByTestId("project-item").click()
    await expect(window.getByTestId("central-tab")).toHaveCount(0)
    const rows = window.getByTestId("project-agent-row")
    await expect(rows).toHaveCount(3, { timeout: 30_000 })
    for (const row of await rows.all()) await expect(row).toHaveAttribute("data-origin", "project")
  } finally {
    await closeKeepingAgents().catch(() => undefined)
    for (const pid of await pidsMatching(`/pty-daemon/index.js ${socketPath}`)) {
      process.kill(pid, "SIGTERM")
    }
    await expect.poll(async () => (await pidsMatching(standIn)).length, { timeout: 15_000 }).toBe(0)
    await rm(dataDir, { recursive: true, force: true })
  }
})
