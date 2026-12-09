import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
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
  type Locator,
  type Page,
  test,
} from "./fixtures/playwright"

const execFileAsync = promisify(execFile)
const desktop = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
/**
 * Test-only stand-in for a later build whose daemon code changed: with test mode on,
 * `PI_LAB_TEST_DAEMON_FINGERPRINT` replaces the fingerprint the app reads from
 * `out/pty-daemon/fingerprint.txt` (see daemonFingerprint.ts).
 */
const CHANGED_FINGERPRINT = "e2e0c4a9d1f2b3a4"

/** Find only the daemon belonging to this test's unique socket, for final cleanup. */
async function daemonPidFor(socketPath: string): Promise<number | undefined> {
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,command="])
  const line = stdout
    .split("\n")
    .find((entry) => entry.includes(`/pty-daemon/index.js ${socketPath}`))
  return line ? Number(line.trim().split(/\s+/)[0]) : undefined
}

/** Quit the app only, as Restart to Update does: the daemon and its terminals keep running. */
async function restartToUpdate(app: ElectronApplication): Promise<void> {
  const closed = app.waitForEvent("close")
  await app.evaluate(() => {
    const hook = (globalThis as { piLabTestRestartToUpdate?: () => void }).piLabTestRestartToUpdate
    if (!hook) throw new Error("Missing Restart to Update test seam")
    setImmediate(hook)
  })
  await closed
}

/** Settings > General's terminal service line. */
async function terminalServiceLine(window: Page): Promise<Locator> {
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.getByTestId("nav-settings").click()
  return window.getByTestId("settings-pty-daemon")
}

test("a running terminal survives app restarts with the same or a changed daemon fingerprint, and Settings shows the running and this build's fingerprints", async () => {
  test.skip(process.platform === "win32", "Daemon cleanup uses the Unix process list")
  test.setTimeout(180_000)
  const dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-fingerprint-"))
  const socketPath = join(dataDir, "daemon.sock")
  const built = (
    await readFile(join(desktop, "out", "pty-daemon", "fingerprint.txt"), "utf8")
  ).trim()
  expect(built).toMatch(/^[0-9a-f]{16}$/)
  const client = new DaemonClient(socketPath)
  let app: ElectronApplication | null = null
  let daemonPid: number | undefined

  const launch = (extra: Record<string, string>): Promise<ElectronApplication> =>
    electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        // Each quit stops this run's server but leaves the daemon, like Restart to Update.
        PI_LAB_TEST_RETAIN_DAEMON: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: socketPath,
        ...extra,
      },
    })
  const sleeper = async (): Promise<SessionInfo | undefined> =>
    (await client.list()).find((session) => session.alive && session.args.includes("600"))

  try {
    // Run 1: the window's terminal runs `sleep 600` in the daemon this build starts.
    app = await launch({
      PI_LAB_TEST_TERMINAL_CMD: "/bin/sleep",
      PI_LAB_TEST_TERMINAL_ARGS: JSON.stringify(["600"]),
    })
    const first = await app.firstWindow()
    await expect(first.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await expect(first.getByTestId("terminal")).toBeVisible()
    await expect.poll(() => daemonPidFor(socketPath), { timeout: 30_000 }).toBeDefined()
    daemonPid = await daemonPidFor(socketPath)
    // The process is listed before it listens.
    await expect.poll(() => existsSync(socketPath), { timeout: 30_000 }).toBe(true)
    await client.connect()
    await expect.poll(sleeper, { timeout: 30_000 }).toBeDefined()
    const original = await sleeper()
    if (!original?.pid) throw new Error("The sleep terminal did not start")
    expect(await client.identity()).toMatchObject({ fingerprint: built })
    await restartToUpdate(app)
    app = null

    // Run 2: the same build adopts the daemon and its terminal.
    app = await launch({})
    const short = built.slice(0, 8)
    const sameLine = await terminalServiceLine(await app.firstWindow())
    await expect(sameLine).toHaveText(`Running: ${short} · This app: ${short}`)
    expect(await daemonPidFor(socketPath)).toBe(daemonPid)
    expect(await sleeper()).toMatchObject({ id: original.id, pid: original.pid })
    await restartToUpdate(app)
    app = null

    // Run 3: a build whose daemon code changed keeps the old daemon and its terminal
    // running (it drains), and starts its own daemon for new sessions.
    app = await launch({ PI_LAB_TEST_DAEMON_FINGERPRINT: CHANGED_FINGERPRINT })
    const changed = CHANGED_FINGERPRINT.slice(0, 8)
    const changedLine = await terminalServiceLine(await app.firstWindow())
    await expect(changedLine).toHaveText(`Running: ${changed} · This app: ${changed}`)
    expect(await daemonPidFor(socketPath)).toBe(daemonPid)
    expect(await sleeper()).toMatchObject({ id: original.id, pid: original.pid })
    expect(() => process.kill(original.pid as number, 0)).not.toThrow()
  } finally {
    // A quit the app did not start asks while the terminal runs; choose Quit.
    await app
      ?.evaluate(({ dialog }) => {
        dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
      })
      .catch(() => undefined)
    await app?.close()
    client.close()
    daemonPid ??= await daemonPidFor(socketPath)
    if (daemonPid !== undefined && (await daemonPidFor(socketPath)) === daemonPid) {
      // SIGTERM: the daemon's handler also ends its terminals.
      process.kill(daemonPid, "SIGTERM")
      await expect.poll(() => daemonPidFor(socketPath)).toBeUndefined()
    }
    // Run 3's own daemon, on its own socket in the same folder.
    const { stdout } = await execFileAsync("ps", ["-axo", "pid=,command="])
    for (const line of stdout.split("\n")) {
      if (line.includes(`/pty-daemon/index.js ${dataDir}/`)) {
        process.kill(Number(line.trim().split(/\s+/)[0]), "SIGTERM")
      }
    }
    await rm(dataDir, { recursive: true, force: true })
  }
})
