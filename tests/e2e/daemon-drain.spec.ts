import { execFile } from "node:child_process"
import { existsSync, realpathSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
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

/**
 * Test-only stand-ins for later builds: with test mode on,
 * `PI_LAB_TEST_DAEMON_FINGERPRINT` replaces the daemon code fingerprint of the
 * build (daemonFingerprint.ts) and `PI_LAB_TEST_DAEMON_PROTOCOL` its protocol
 * (daemonIdentity.ts). A real protocol change also changes the code, so the
 * protocol update changes both.
 */
const CODE_UPDATE = { PI_LAB_TEST_DAEMON_FINGERPRINT: "d4a1c0de00000001" }
const PROTOCOL_UPDATE = {
  PI_LAB_TEST_DAEMON_FINGERPRINT: "d4a1c0de00000002",
  PI_LAB_TEST_DAEMON_PROTOCOL: "6",
}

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

/** The daemon process that owns `sessionId`, asked directly over its socket, with its identity. */
async function ownerOf(
  dataDir: string,
  sessionId: string,
): Promise<(DaemonProcess & { protocol: number; fingerprint: string | null }) | null> {
  for (const daemon of await daemonProcesses(dataDir)) {
    const client = new DaemonClient(daemon.socketPath)
    await client.connect()
    const identity = await client.identity()
    const sessions = await client.list()
    client.close()
    if (sessions.some((session) => session.id === sessionId && session.alive)) {
      return { ...daemon, ...identity }
    }
  }
  return null
}

/** Quit the app only, as Restart to Update does: the server and the daemons keep running. */
async function restartToUpdate(app: ElectronApplication): Promise<void> {
  const closed = app.waitForEvent("close")
  await app.evaluate(() => {
    const hook = (globalThis as { piLabTestRestartToUpdate?: () => void }).piLabTestRestartToUpdate
    if (!hook) throw new Error("Missing Restart to Update test seam")
    setImmediate(hook)
  })
  await closed
}

test("terminals and agents survive daemon code and protocol updates on their old daemons, new terminals open on the new daemon, each old daemon exits after its last session, and the server restarts for new daemon code", async () => {
  test.skip(process.platform === "win32", "Daemon cleanup uses the Unix process list")
  test.setTimeout(360_000)
  const dataDir = realpathSync(await mkdtemp(join(tmpdir(), "pi-lab-e2e-drain-")))
  const repoDir = join(dataDir, "repo")
  const built = (
    await readFile(join(desktop, "out", "pty-daemon", "fingerprint.txt"), "utf8")
  ).trim()
  let app: ElectronApplication | null = null
  const server = () => connectServer(dataDir)
  /** Every session the server lists (across all daemons), through its own API. */
  const listed = async (): Promise<SessionInfo[]> => {
    const { client, close } = server()
    const sessions = await client.terminal.list.query()
    close()
    return sessions
  }
  const ptyDaemons = async () => {
    const { client, close } = server()
    const daemons = await client.server.ptyDaemons.query()
    close()
    return daemons
  }
  /** Every live session id now, across all daemons. */
  const liveIds = async (): Promise<string[]> =>
    (await listed()).filter((session) => session.alive).map((session) => session.id)
  /** The ids of the sessions started by earlier runs. */
  const known = new Set<string>()
  /** The first live session not started by an earlier run that `match` accepts. */
  const newSession = async (match: (session: SessionInfo) => boolean): Promise<SessionInfo> => {
    let found: SessionInfo | undefined
    await expect
      .poll(
        async () => {
          found = (await listed()).find(
            (session) => session.alive && !known.has(session.id) && match(session),
          )
          return found !== undefined
        },
        { timeout: 30_000 },
      )
      .toBe(true)
    if (!found) throw new Error("no new session")
    return found
  }
  /** The sessions this run started (its index terminal and its agent), now known. */
  const endRun = async (): Promise<string[]> => {
    const started = (await liveIds()).filter((id) => !known.has(id))
    for (const id of started) known.add(id)
    return started
  }
  /** Every session in `ids` runs on the daemon with pid `pid`. */
  const expectOn = async (ids: string[], pid: number | undefined): Promise<void> => {
    for (const id of ids) expect(await ownerOf(dataDir, id)).toMatchObject({ pid })
  }
  const isSleep = (session: SessionInfo) => session.args.includes("600")

  const launch = (extra: Record<string, string>): Promise<ElectronApplication> =>
    electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        // Each quit leaves the server and the daemons running, as Restart to Update does.
        PI_LAB_TEST_RETAIN_DAEMON: "1",
        PI_LAB_TEST_RETAIN_SERVER: "1",
        PI_LAB_DATA_DIR: dataDir,
        // Production socket names in the data folder, not one pinned test socket.
        PI_LAB_SOCKET_PATH: "",
        PI_LAB_TEST_OPEN_PROJECT: repoDir,
        // The index terminal of every run runs `sleep 600`.
        PI_LAB_TEST_TERMINAL_CMD: "/bin/sleep",
        PI_LAB_TEST_TERMINAL_ARGS: JSON.stringify(["600"]),
        ...extra,
      },
    })

  /** Start this run's Test Activity agent in the project. */
  const startAgent = async (window: Page): Promise<void> => {
    await window.getByTestId("central-add-menu").click()
    await window.getByTestId("central-add-agent").click()
    const chooser = window.getByTestId("new-agent-dialog")
    await chooser.getByLabel("Test Activity").locator("..").click()
    await chooser.getByRole("button", { name: "Start agent" }).click()
    await expect(chooser).toBeHidden()
    await expect(window.locator('[data-testid="terminal"]:visible')).toContainText(
      "AGENT-ACTIVE",
      { timeout: 30_000 },
    )
  }

  /** The agent tab shown after a restart still runs: its screen is back and typed text echoes. */
  const typeIntoRestoredAgent = async (window: Page, text: string): Promise<void> => {
    await window.getByTestId("project-item").click()
    const restored = window.locator('[data-testid="terminal"]:visible')
    await expect(restored).toContainText("AGENT-ACTIVE", { timeout: 30_000 })
    await restored.locator(".xterm-helper-textarea").focus()
    await window.keyboard.insertText(text)
    await expect(restored).toContainText(text)
  }

  try {
    await execFileAsync("git", ["init", "-b", "main", repoDir])
    await writeFile(join(repoDir, "notes.md"), "# Drain fixture\n")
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

    // Run 1, this build: a sleep terminal and an agent on its daemon.
    app = await launch({})
    let window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await expect(window.getByTestId("terminal")).toBeVisible()
    const sleep1 = await newSession(isSleep)
    await window.getByTestId("nav-settings").click()
    const restoreTabs = window.getByTestId("settings-restore-project-tabs")
    if ((await restoreTabs.getAttribute("aria-checked")) !== "true") await restoreTabs.click()
    await window.getByTestId("settings-back").click()
    await window.getByTestId("project-item").click()
    await startAgent(window)
    const agent1 = await newSession((session) => !isSleep(session))
    const daemon1 = await ownerOf(dataDir, sleep1.id)
    expect(daemon1).toMatchObject({ protocol: 5, fingerprint: built })
    const run1 = await endRun()
    expect(run1).toEqual(expect.arrayContaining([sleep1.id, agent1.id]))
    await expectOn(run1, daemon1?.pid)
    const server1 = readServerDiscovery(dataDir)?.pid
    expect(server1).toBeGreaterThan(0)
    await restartToUpdate(app)
    app = null
    expect(processAlive(server1 as number)).toBe(true)

    // Run 2, an update that changes the daemon code.
    app = await launch(CODE_UPDATE)
    window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    // The app restarted its server, though server.js did not change: the daemon code did.
    const server2 = readServerDiscovery(dataDir)?.pid
    expect(server2).not.toBe(server1)
    expect(processAlive(server1 as number)).toBe(false)
    // The new terminal opens on a new daemon; the old sessions keep running on the old one.
    const sleep2 = await newSession(isSleep)
    const daemon2 = await ownerOf(dataDir, sleep2.id)
    expect(daemon2).toMatchObject({
      protocol: 5,
      fingerprint: CODE_UPDATE.PI_LAB_TEST_DAEMON_FINGERPRINT,
    })
    expect(daemon2?.pid).not.toBe(daemon1?.pid)
    await expectOn(run1, daemon1?.pid)
    for (const session of [sleep1, agent1]) {
      expect(() => process.kill(session.pid as number, 0)).not.toThrow()
    }
    await typeIntoRestoredAgent(window, "AFTER-CODE-UPDATE")
    await startAgent(window)
    const agent2 = await newSession((session) => !isSleep(session))
    const run2 = await endRun()
    expect(run2).toEqual(expect.arrayContaining([sleep2.id, agent2.id]))
    await expectOn(run2, daemon2?.pid)
    expect(await ptyDaemons()).toEqual([
      {
        fingerprint: CODE_UPDATE.PI_LAB_TEST_DAEMON_FINGERPRINT,
        protocol: 5,
        sessions: run2.length,
        state: "current",
      },
      { fingerprint: built, protocol: 5, sessions: run1.length, state: "draining" },
    ])
    await restartToUpdate(app)
    app = null

    // Run 3, an update that changes the protocol: both older daemons keep their sessions.
    app = await launch(PROTOCOL_UPDATE)
    window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    expect(readServerDiscovery(dataDir)?.pid).not.toBe(server2)
    const sleep3 = await newSession(isSleep)
    const daemon3 = await ownerOf(dataDir, sleep3.id)
    expect(daemon3).toMatchObject({
      protocol: 6,
      fingerprint: PROTOCOL_UPDATE.PI_LAB_TEST_DAEMON_FINGERPRINT,
    })
    await expectOn(run1, daemon1?.pid)
    await expectOn(run2, daemon2?.pid)
    for (const session of [sleep1, agent1, sleep2, agent2]) {
      expect(() => process.kill(session.pid as number, 0)).not.toThrow()
    }
    await typeIntoRestoredAgent(window, "AFTER-PROTOCOL-UPDATE")
    const run3 = await endRun()
    await expectOn(run3, daemon3?.pid)
    const [current, ...draining] = await ptyDaemons()
    expect(current).toEqual({
      fingerprint: PROTOCOL_UPDATE.PI_LAB_TEST_DAEMON_FINGERPRINT,
      protocol: 6,
      sessions: run3.length,
      state: "current",
    })
    expect(draining).toHaveLength(2)
    expect(draining).toEqual(
      expect.arrayContaining([
        { fingerprint: built, protocol: 5, sessions: run1.length, state: "draining" },
        {
          fingerprint: CODE_UPDATE.PI_LAB_TEST_DAEMON_FINGERPRINT,
          protocol: 5,
          sessions: run2.length,
          state: "draining",
        },
      ]),
    )

    // Each old daemon exits after its last session ends; the others keep running.
    const { client, close } = server()
    for (const sessionId of run1) await client.terminal.kill.mutate({ sessionId })
    await expect
      .poll(async () => (await daemonProcesses(dataDir)).map((daemon) => daemon.pid).sort(), {
        timeout: 45_000,
      })
      .toEqual([daemon2?.pid, daemon3?.pid].sort())
    expect(existsSync(daemon1?.socketPath as string)).toBe(false)
    for (const sessionId of run2) await client.terminal.kill.mutate({ sessionId })
    close()
    await expect
      .poll(async () => (await daemonProcesses(dataDir)).map((daemon) => daemon.pid), {
        timeout: 45_000,
      })
      .toEqual([daemon3?.pid])
    expect(await ptyDaemons()).toEqual([
      {
        fingerprint: PROTOCOL_UPDATE.PI_LAB_TEST_DAEMON_FINGERPRINT,
        protocol: 6,
        sessions: run3.length,
        state: "current",
      },
    ])
    await expectOn(run3, daemon3?.pid)
  } finally {
    // A quit the app did not start asks while terminals run; choose Quit.
    await app
      ?.evaluate(({ dialog }) => {
        dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
      })
      .catch(() => undefined)
    await app?.close()
    await stopServerIn(dataDir).catch(() => undefined)
    for (const daemon of await daemonProcesses(dataDir)) {
      // SIGTERM: the daemon's handler also ends its terminals.
      process.kill(daemon.pid, "SIGTERM")
    }
    await rm(dataDir, { recursive: true, force: true })
  }
})
