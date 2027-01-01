import { type ChildProcess, execFile, spawnSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { type SshTestServer, startSshTestServer } from "../support/sshTestServer"
import { openAnalysisExperiment } from "./fixtures/analysis"
import { headlessServerEnv, startHeadlessServer } from "./fixtures/headlessServer"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"
import { connectServer, installChatHooks } from "./fixtures/serverClient"
import { stopServerIn } from "./fixtures/stopServer"

/**
 * Several machines (step 1 plan, PR 3): the real desktop app with its own
 * local server, and a second PI Lab server (the built server under this
 * test's Node, test mode, its own temp data folder) reached over real ssh
 * through a user-level test sshd on 127.0.0.1 (tests/support/sshTestServer.ts).
 * "Add machine" runs the built `enroll` on the "remote" over ssh.
 */

const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
// biome-ignore lint/suspicious/noUndeclaredEnvVars: Optional packaged app verification.
const packagedBinary = process.env.PI_LAB_PACKAGED_BINARY
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const SERVER_ENTRY = join(DESKTOP_DIR, "out", "main", "server.js")
const ENROLL_ENTRY = join(DESKTOP_DIR, "out", "main", "enroll.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const { WebSocket } = createRequire(join(DESKTOP_DIR, "package.json"))("ws") as typeof import("ws")

let rootDir: string
let localData: string
let remoteData: string
let remoteServer: ChildProcess | null = null
let sshd: SshTestServer | null = null
let app: ElectronApplication | null = null

/** Quote one word for the remote shell. */
function quote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`
}

async function gitRepo(path: string, file: string): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main", path])
  await writeFile(join(path, file), "# fixture\n")
  const git = (args: string[]) => execFileAsync("git", ["-C", path, ...args])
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
}

test.beforeEach(async () => {
  rootDir = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-e2e-machines-")))
  localData = join(rootDir, "local")
  remoteData = join(rootDir, "remote")
  await mkdir(localData)
  await mkdir(remoteData)
  // The remote's home is rootDir. With no .zshrc its interactive shells would ask to set zsh up.
  await writeFile(join(rootDir, ".zshrc"), "")
  // A stand-in uvx on the remote server's PATH starts the stand-in notebook server.
  const binDir = join(rootDir, "bin")
  await mkdir(binDir)
  await writeFile(
    join(binDir, "uvx"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(HERE, "fixtures", "notebook-server.cjs")}" "$@"\n`,
  )
  await chmod(join(binDir, "uvx"), 0o755)
  const env = {
    ...headlessServerEnv({
      dataDir: remoteData,
      resourcesDir: join(DESKTOP_DIR, "resources"),
      serverEntry: SERVER_ENTRY,
    }),
    ...agentHomes(remoteData),
    HOME: rootDir,
    PI_LAB_TEST_STAND_IN_DIR: binDir,
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
  }
  remoteServer = await startHeadlessServer(
    process.execPath,
    [SERVER_ENTRY, remoteData],
    env,
    remoteData,
  )
  sshd = await startSshTestServer("127.0.0.1")
})

test.afterEach(async () => {
  await app
    ?.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
    })
    .catch(() => undefined)
  await app?.close()
  app = null
  await stopServerIn(remoteData)
  if (remoteServer?.exitCode === null) remoteServer.kill("SIGKILL")
  remoteServer = null
  await sshd?.stop()
  sshd = null
  await rm(rootDir, { recursive: true, force: true })
})

async function launch(extraEnv: Record<string, string>): Promise<Page> {
  if (!sshd) throw new Error("no sshd")
  app = await electron.launch({
    executablePath: packagedBinary ?? ELECTRON_PATH,
    args: packagedBinary ? [] : [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      // Windows do not take focus on the developer's screen.
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: localData,
      PI_LAB_SOCKET_PATH: join(localData, "daemon.sock"),
      PI_LAB_TEST_SSH_ARGS: JSON.stringify(sshd.clientArgs),
      PI_LAB_TEST_REMOTE_DATA_DIR: remoteData,
      PI_LAB_TEST_REMOTE_ENROLL: `PI_LAB_DATA_DIR=${quote(remoteData)} ${quote(process.execPath)} ${quote(ENROLL_ENTRY)}`,
      ...extraEnv,
    },
  })
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  return page
}

/** HTTP status of a WebSocket upgrade to the server of `dataDir` with this token (101 when it opens). */
async function upgradeStatus(dataDir: string, token: string): Promise<number> {
  const port = (
    JSON.parse(await readFile(join(dataDir, "server.json"), "utf8")) as { port: number }
  ).port
  return new Promise<number>((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/trpc?token=${encodeURIComponent(token)}`)
    socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0))
    socket.on("open", () => {
      socket.close()
      resolve(101)
    })
    socket.on("error", reject)
  })
}

function remoteUpgradeStatus(token: string): Promise<number> {
  return upgradeStatus(remoteData, token)
}

interface StoredMachine {
  machineId: string
  deviceId: string
  token: string
  sshHost: string
  name: string
}

interface MachineFile {
  machines: StoredMachine[]
  behindPolicy: string
  localServer: string
  defaultMachine: string | null
  multiMachine: boolean
}

/** What `machines.json` in the app profile holds. */
async function machineFile(): Promise<MachineFile> {
  return JSON.parse(await readFile(join(localData, "machines.json"), "utf8")) as MachineFile
}

async function storedMachines(): Promise<StoredMachine[]> {
  return (await machineFile()).machines
}

/** Open Settings > Machines, with multi-machine as it is. */
async function openMachinesToggle(page: Page): Promise<void> {
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-machines").click()
  await expect(page.getByTestId("settings-section-machines")).toBeVisible()
}

/** Open Settings > Machines and turn multi-machine on when it is off. */
async function openMachinesSettings(page: Page): Promise<void> {
  await openMachinesToggle(page)
  const toggle = page.getByTestId("settings-multi-machine")
  if ((await toggle.getAttribute("aria-checked")) === "false") await toggle.click()
  await expect(page.getByTestId("settings-add-machine")).toBeVisible()
}

/** Add a machine with the Settings > Machines form and wait until it is connected. */
async function addMachine(page: Page, sshHost: string, name: string): Promise<void> {
  if (!(await page.getByTestId("settings-section-machines").isVisible())) {
    await openMachinesSettings(page)
  }
  await page.getByTestId("settings-add-machine-host").fill(sshHost)
  await page.getByTestId("settings-add-machine-name").fill(name)
  await page.getByTestId("settings-add-machine-submit").click()
  const row = page.getByTestId("settings-machine").filter({ hasText: name })
  await expect(row).toHaveAttribute("data-state", "connected", { timeout: 60_000 })
}

test("title bar Machines adds a server and lists connections from remote projects", async () => {
  test.setTimeout(120_000)
  const page = await launch({})
  if (!sshd) throw new Error("not started")
  const repo = join(rootDir, "example")
  await gitRepo(repo, "notes.md")
  const remote = connectServer(remoteData)
  await remote.client.projects.open.mutate({ path: repo })
  remote.close()

  const button = page.getByTestId("machine-status-control")
  const panel = page.getByTestId("machine-status-panel")
  await expect(button).toBeVisible()
  const agents = await page.getByTestId("agent-status-control").boundingBox()
  const machines = await button.boundingBox()
  if (!agents || !machines) throw new Error("Missing title bar controls")
  expect(machines.y).toBe(agents.y)
  expect(machines.x - agents.x).toBeGreaterThanOrEqual(agents.width)
  expect(machines.x - agents.x).toBeLessThan(agents.width * 2)
  await button.click()
  await expect(panel.getByRole("listitem").filter({ hasText: "This Mac" })).toContainText(
    "Connected",
  )
  await panel.getByRole("button", { name: "Add machine" }).click()
  await panel.getByTestId("settings-add-machine-host").fill(sshd.host)
  await panel.getByTestId("settings-add-machine-name").fill("Lab server")
  await panel.getByTestId("settings-add-machine-submit").click()
  const server = panel.getByRole("listitem").filter({ hasText: "Lab server" })
  await expect(server).toContainText("Connected", { timeout: 60_000 })
  await expect(server).toContainText(sshd.host)
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect(page.getByTestId("dashboard")).toBeVisible()

  await page.getByTestId("remote-project-item").click()
  await expect(page.getByTestId("central-add-menu")).toBeVisible()
  await expect(page.getByTestId("project-view-machine")).toHaveText("machine:Lab server")
  await expect(page.getByTestId("project-view-path")).toHaveText("~/example")
  await button.click()
  await expect(server).toContainText("Connected")
  await panel.getByRole("button", { name: "Settings" }).click()
  await expect(page.getByTestId("settings-section-machines")).toBeVisible()
})

test("the footer counts the machines with a PI Lab server and installs it on a host from the SSH config", async () => {
  test.setTimeout(120_000)
  if (!sshd) throw new Error("not started")
  const sshConfig = join(rootDir, "ssh-config")
  await writeFile(sshConfig, `Host gpu-box\nHost ${sshd.host}\n`)
  const page = await launch({ PI_LAB_TEST_SSH_CONFIG: sshConfig })

  const button = page.getByTestId("status-bar-hosts")
  const panel = page.getByTestId("status-bar-hosts-popover")
  const others = panel.getByTestId("status-bar-host")
  await expect(button).toHaveText("1 host")
  await button.click()
  await expect(panel.getByTestId("machine-status-local")).toContainText("Connected")
  await expect(others).toHaveCount(2)
  await panel.getByRole("button", { name: sshd.host }).click()
  await expect(panel.getByTestId("settings-add-machine-host")).toHaveValue(sshd.host)
  await panel.getByTestId("settings-add-machine-submit").click()
  await expect(panel.getByTestId("machine-status-remote")).toContainText("Connected", {
    timeout: 60_000,
  })
  await expect(button).toHaveText("2 hosts")
  await expect(others).toHaveText([/^gpu-box/])
})

test("Support remote machines starts on, can be turned off and locks on while a machine is added", async () => {
  test.setTimeout(120_000)
  const page = await launch({})
  if (!sshd) throw new Error("not started")
  await expect(page.getByTestId("dashboard")).toBeVisible()
  await expect(page.getByTestId("dashboard-machine-filter")).toHaveCount(0)
  await expect(page.getByTestId("sidebar-machine-filter")).toHaveCount(0)
  await expect(page.getByTestId("sidebar-machines")).toHaveCount(0)

  await openMachinesToggle(page)
  const toggle = page.getByTestId("settings-multi-machine")
  await expect(toggle).toBeChecked()
  await expect(page.getByTestId("settings-add-machine")).toBeVisible()
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  await expect(page.getByTestId("settings-local-server")).toBeVisible()
  await expect(page.getByTestId("settings-add-machine")).toHaveCount(0)
  await expect(page.getByTestId("machine-status-control")).toHaveCount(0)
  // The footer still counts this Mac, without a way to add machines.
  await page.getByTestId("status-bar-hosts").click()
  await expect(page.getByTestId("status-bar-hosts")).toHaveText("1 host")
  const footer = page.getByTestId("status-bar-hosts-popover")
  await expect(footer.getByTestId("machine-status-local")).toBeVisible()
  await expect(footer.getByTestId("status-bar-host")).toHaveCount(0)
  await expect(footer.getByRole("button", { name: "Add machine" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("settings-machines-behind-policy")).toHaveCount(0)
  await expect(page.getByTestId("settings-section-devices")).toHaveCount(0)

  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await expect(page.getByTestId("settings-add-machine")).toBeVisible()
  await expect(page.getByTestId("machine-status-control")).toBeVisible()
  await expect.poll(async () => (await machineFile()).multiMachine).toBe(true)

  await addMachine(page, sshd.host, "Lab server")
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await expect(toggle).toBeDisabled()
  await expect(page.getByTestId("settings-section-machines")).toContainText(
    "On while a machine is added. Remove all machines to turn it off.",
  )
  await page.getByTestId("settings-back").click()
  await expect(page.getByTestId("sidebar-machines")).toBeVisible()

  await page.getByTestId("sidebar-add-machine").click()
  await page.getByTestId("settings-machine-remove").click()
  await expect(page.getByTestId("settings-machines-empty")).toBeVisible()
  await expect(toggle).toBeEnabled()
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  await expect(page.getByTestId("settings-add-machine")).toHaveCount(0)
  await expect.poll(async () => (await machineFile()).multiMachine).toBe(false)
  await page.getByTestId("settings-back").click()
  await expect(page.getByTestId("sidebar-machines")).toHaveCount(0)
  await expect(page.getByTestId("sidebar-machine-filter")).toHaveCount(0)
})

test("add form: offers the Hosts of the ssh config, fills the Name, and shows the step while adding", async () => {
  test.setTimeout(120_000)
  if (!sshd) throw new Error("not started")
  const sshConfig = join(rootDir, "ssh-config")
  // An Include this user may not read is skipped; a trailing comment is not read as hosts.
  const locked = join(rootDir, "ssh-config-locked")
  await writeFile(locked, "Host locked-box\n")
  await chmod(locked, 0o000)
  await writeFile(
    sshConfig,
    `Include ${locked}\nHost *\n  ServerAliveInterval 30\nHost lab-box *.example.org # lab\n  User me\nHost ${sshd.host}\n`,
  )
  // A slow enroll keeps the "Starting and enrolling" step on screen.
  const page = await launch({
    PI_LAB_TEST_SSH_CONFIG: sshConfig,
    PI_LAB_TEST_REMOTE_ENROLL: `sleep 3; PI_LAB_DATA_DIR=${quote(remoteData)} ${quote(process.execPath)} ${quote(ENROLL_ENTRY)}`,
  })
  await openMachinesSettings(page)
  const options = page.getByTestId("settings-add-machine-host-suggestions").locator("option")
  await expect
    .poll(() =>
      options.evaluateAll((all) => all.map((option) => (option as HTMLOptionElement).value)),
    )
    .toEqual(["lab-box", sshd.host])
  const host = page.getByTestId("settings-add-machine-host")
  const name = page.getByTestId("settings-add-machine-name")
  await host.fill("lab-box")
  await expect(name).toHaveValue("lab-box")
  await host.fill(sshd.host)
  await expect(name).toHaveValue(sshd.host)
  await page.getByTestId("settings-add-machine-submit").click()
  const progress = page.getByTestId("settings-install-progress")
  await expect(progress).toHaveAttribute("data-step", "enrolling")
  await expect(progress).toContainText("Starting and enrolling…")
  await expect(host).toBeDisabled()
  await expect(name).toBeDisabled()
  const row = page.getByTestId("settings-machine").filter({ hasText: sshd.host })
  await expect(row).toHaveAttribute("data-state", "connected", { timeout: 60_000 })
  await expect(progress).toHaveCount(0)
  await expect(host).toBeEnabled()
  await expect(name).toBeEnabled()
})

test("add form: a login node needs the local server for experiments only", async () => {
  test.setTimeout(120_000)
  if (!sshd) throw new Error("not started")
  let page = await launch({})
  await addMachine(page, sshd.host, "Lab server")
  const machineId = (await storedMachines())[0]?.machineId ?? ""
  await page.getByTestId("settings-default-machine").selectOption(machineId)
  await expect.poll(async () => (await machineFile()).defaultMachine).toBe(machineId)
  await page.getByTestId("settings-local-server").selectOption("off")
  await expect.poll(async () => (await machineFile()).localServer).toBe("off")
  await app?.close()
  app = null
  page = await launch({})
  await openMachinesSettings(page)
  await expect(page.getByTestId("settings-machine")).toHaveAttribute("data-state", "connected")

  // The test sshd stands in for a Slurm login node for the next probe.
  const probe = join(sshd.dir, "probe")
  await writeFile(
    probe,
    "system=Linux\narch=x86_64\nglibc=2.35\nsystemd=works\nslurm=yes\nserver=none\napp=no\n",
  )
  const key = await readFile(join(sshd.dir, "client_key.pub"), "utf8")
  await writeFile(join(sshd.dir, "authorized_keys"), `command="cat ${probe}" ${key}`)
  await page.getByTestId("settings-add-machine-host").fill(sshd.host)
  await page.getByTestId("settings-add-machine-name").fill("Cluster")
  await page.getByTestId("settings-add-machine-submit").click()
  await expect(page.getByTestId("settings-login-node-experiments")).toBeDisabled()
  await expect(page.getByTestId("settings-login-node")).toContainText("turn on Local server")
  await expect(page.getByTestId("settings-login-node-install")).toBeEnabled()
})

test("tokens: adding a machine enrolls a device; removing it revokes the token on the remote", async () => {
  test.setTimeout(120_000)
  const page = await launch({})
  if (!sshd) throw new Error("not started")
  await addMachine(page, sshd.host, "Lab server")
  // The machine shows in the sidebar with its state (Settings hides the sidebar).
  await page.getByTestId("settings-back").click()
  await expect(page.getByTestId("sidebar-machine")).toHaveAttribute("data-state", "connected")

  const [stored] = await storedMachines()
  if (!stored) throw new Error("machine not stored")
  const remote = connectServer(remoteData)
  const remoteHello = await remote.client.server.hello.query()
  const remoteDevices = await remote.client.server.devices.list.query()
  remote.close()
  expect(stored).toMatchObject({
    machineId: remoteHello.machineId,
    name: "Lab server",
    sshHost: sshd.host,
  })
  expect(remoteDevices.find((device) => device.id === stored.deviceId)?.name).toMatch(/^PI Lab on /)
  expect(await remoteUpgradeStatus(stored.token)).toBe(101)

  // The sidebar's add action opens Settings > Machines.
  await page.getByTestId("sidebar-add-machine").click()
  await page.getByTestId("settings-machine-remove").click()
  await expect(page.getByTestId("settings-machines-empty")).toBeVisible()
  await expect(page.getByTestId("settings-machine-notice")).toHaveCount(0)
  await page.getByTestId("settings-back").click()
  await expect(page.getByTestId("sidebar-machines")).toHaveCount(0)
  expect(await storedMachines()).toEqual([])
  // The old token is refused on the remote.
  expect(await remoteUpgradeStatus(stored.token)).toBe(401)
})

test("updates: the behind policy offers its three choices and is kept after a restart", async () => {
  test.setTimeout(120_000)
  let page = await launch({})
  await openMachinesSettings(page)
  const policy = page.getByTestId("settings-machines-behind-policy")
  await expect(policy).toHaveValue("auto")
  await expect(policy.locator("option")).toHaveText(["Update automatically", "Ask me", "Never"])
  await expect(page.getByTestId("settings-section-machines")).toContainText(
    "When a machine is behind this app",
  )
  await expect(page.getByTestId("settings-add-machine")).toContainText(
    "If no PI Lab server runs there, PI Lab installs one.",
  )
  await policy.selectOption("ask")
  await expect.poll(async () => (await machineFile()).behindPolicy).toBe("ask")
  await app?.close()
  app = null

  page = await launch({})
  await openMachinesSettings(page)
  await expect(page.getByTestId("settings-machines-behind-policy")).toHaveValue("ask")
})

test("this Mac's devices: a device enrolled on the local server is listed and revoked from Settings", async () => {
  test.setTimeout(120_000)
  const page = await launch({})
  const local = connectServer(localData)
  const created = await local.client.server.devices.create.mutate({ name: "Phone stand-in" })
  local.close()
  await openMachinesSettings(page)
  const device = page.getByTestId("settings-device").filter({ hasText: "Phone stand-in" })
  await expect(device).toHaveAttribute("data-revoked", "false")
  await device.getByTestId("settings-device-revoke").click()
  await expect(device).toHaveAttribute("data-revoked", "true")
  expect(await upgradeStatus(localData, created.token)).toBe(401)
})

/** Close the machine's SSH tunnel and refuse its endpoint (an unreachable machine), or undo that. */
async function setMachineStopped(machineId: string, stopped: boolean): Promise<void> {
  if (!app) throw new Error("not started")
  await app.evaluate(
    async (_electron, input) => {
      const machines = (
        globalThis as {
          piLabTestMachines?: {
            stopForTest: (id: string) => Promise<void>
            startForTest: (id: string) => void
          }
        }
      ).piLabTestMachines
      if (!machines) throw new Error("no machines seam")
      if (input.stopped) await machines.stopForTest(input.machineId)
      else machines.startForTest(input.machineId)
    },
    { machineId, stopped },
  )
}

/** This Mac's own project cards (a remote card carries its machine id). */
function localCards(page: Page) {
  return page.locator('[data-testid="project-card"]:not([data-machine-id])')
}

test("two servers: remote projects show as full cards with a machine label, run a terminal there, grey out while disconnected", async () => {
  test.setTimeout(180_000)
  const localRepo = join(rootDir, "local-repo")
  const remoteRepo = join(rootDir, "remote-repo")
  await gitRepo(localRepo, "local.md")
  await gitRepo(remoteRepo, "remote.md")
  const remote = connectServer(remoteData)
  const remoteProject = await remote.client.projects.open.mutate({ path: remoteRepo })
  remote.close()

  const page = await launch({ PI_LAB_TEST_OPEN_PROJECT: localRepo })
  if (!sshd || !app) throw new Error("not started")
  // Before any machine: no labels, no filter (as today).
  await expect(localCards(page)).toHaveCount(1)
  await expect(page.getByTestId("machine-label")).toHaveCount(0)
  await expect(page.getByTestId("dashboard-machine-filter")).toHaveCount(0)

  await addMachine(page, sshd.host, "Lab server")
  const machineId = (await storedMachines())[0]?.machineId ?? ""
  await page.getByTestId("settings-nav-dashboard").click()
  await page.getByTestId("settings-project-card-timeline").click()
  await page.getByTestId("settings-back").click()
  // The status bar hosts item: one machine, connected.
  await expect(page.getByTestId("window-status-bar")).toBeVisible()
  await expect(page.getByTestId("status-bar-machine-dot")).toHaveAttribute(
    "data-state",
    "connected",
  )

  // The remote card is the same card as a local one: cover, agents line, buttons, milestone dots.
  const remoteCard = page.getByTestId("remote-project-card")
  await expect(remoteCard).toHaveCount(1, { timeout: 30_000 })
  await expect(remoteCard.getByTestId("project-card-title")).toHaveText("remote-repo")
  await expect(remoteCard.getByTestId("project-card-image")).toBeVisible()
  await expect(remoteCard.getByTestId("project-card-status")).toHaveText("No active agents")
  for (const button of [
    "project-card-status-button",
    "project-card-tasks",
    "project-card-analysis",
    "project-card-latex",
  ]) {
    await expect(remoteCard.getByTestId(button)).toBeVisible()
  }
  // A project on another machine has no folder here to reveal.
  await expect(remoteCard.getByTestId("project-card-auto-research")).toHaveCount(0)
  await remoteCard.getByTestId("project-card-body").click({ button: "right" })
  await expect(page.getByTestId("project-card-menu-edit")).toBeVisible()
  await expect(page.getByTestId("project-card-menu-reveal")).toHaveCount(0)
  await page.keyboard.press("Escape")
  // The label: monitor-cloud icon and the machine name at the end of the title line.
  const remoteLabel = remoteCard.getByTestId("machine-label")
  await expect(remoteLabel).toHaveText("Lab server")
  await expect(remoteLabel).toHaveAttribute("data-icon", "monitor-cloud")
  // This Mac's projects carry no label.
  await expect(localCards(page).getByTestId("machine-label")).toHaveCount(0)
  await expect(page.getByTestId("project-row").getByTestId("machine-label")).toHaveCount(0)
  const remoteRow = page.getByTestId("remote-project-item")
  await expect(remoteRow).toContainText("remote-repo")
  await expect(remoteRow.getByTestId("machine-label")).toHaveAttribute("data-icon", "monitor-cloud")
  // No machine dropdown in the sidebar.
  await expect(page.getByTestId("sidebar-machine-filter")).toHaveCount(0)

  // The milestone dots set the stage on the machine's server.
  await remoteCard.getByTestId("project-card-stage-step-experiments").click()
  await expect
    .poll(async () => {
      const check = connectServer(remoteData)
      const listed = await check.client.projects.list.query()
      check.close()
      return listed.find((project) => project.id === remoteProject.id)?.metadata?.stage ?? null
    })
    .toBe("experiments")
  await expect(remoteCard.getByTestId("project-card-stage-step-experiments")).toHaveAttribute(
    "aria-current",
    "step",
  )
  // Activity opens the project status card of the remote project.
  await remoteCard.getByTestId("project-card-status-button").click()
  await expect(page.getByTestId("project-status-dialog")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("project-status-dialog")).toHaveCount(0)
  // Auto-research reads the machine's settings: no skill linked there.
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-dashboard").click()
  await page.getByTestId("settings-card-button-auto-research").click()
  await page.getByTestId("settings-back").click()
  await remoteCard.getByTestId("project-card-auto-research").click()
  await expect(page.getByTestId("skill-link-dialog")).toContainText("is not linked to a skill yet")
  // The popup saves the choice on the machine's server.
  await page.getByTestId("skill-link-input").fill("auto-research")
  await page.getByTestId("skill-link-save").click()
  await expect(page.getByTestId("skill-link-dialog")).toHaveCount(0)
  const settingsCheck = connectServer(remoteData)
  expect((await settingsCheck.client.settings.get.query()).editor.autoResearchSkill).toBe(
    "auto-research",
  )
  settingsCheck.close()
  // Tasks follows the machine.
  await remoteCard.getByTestId("project-card-tasks").click()
  await expect(page).toHaveURL(new RegExp(`machineId=${machineId}`))
  await page.getByTestId("nav-project-dashboard").first().click()

  // The filter by machine.
  const filter = page.getByTestId("dashboard-machine-filter")
  await filter.selectOption(machineId)
  await expect(localCards(page)).toHaveCount(0)
  await expect(remoteCard).toHaveCount(1)
  await filter.selectOption("local")
  await expect(localCards(page)).toHaveCount(1)
  await expect(remoteCard).toHaveCount(0)
  await filter.selectOption("")

  // Open the remote project and run a terminal on that machine's server.
  await remoteCard.getByTestId("project-card-open").click()
  await expect(page).toHaveURL(new RegExp(`#/m/${machineId}/projects/`))
  await page.getByTestId("central-new-terminal").click()
  const terminal = page.locator('[data-testid="terminal"]:visible')
  await expect(terminal).toBeVisible({ timeout: 30_000 })
  await terminal.locator(".xterm-helper-textarea").focus()
  await page.keyboard.insertText('printf \'IN-%s\\n\' "$(basename "$PWD")"\r')
  await expect(terminal).toContainText("IN-remote-repo", { timeout: 30_000 })
  // The terminal session lives in the remote server's daemon.
  const check = connectServer(remoteData)
  const sessions = await check.client.terminal.list.query()
  check.close()
  expect(sessions.length).toBeGreaterThan(0)

  // Disconnect the machine: its projects stay, greyed, with their last data and monitor-off.
  await page.keyboard.press("Escape")
  await page.getByTestId("nav-project-dashboard").first().click()
  await setMachineStopped(machineId, true)
  await expect(remoteCard).toHaveAttribute("data-offline", "true", { timeout: 30_000 })
  await expect(remoteCard).toContainText("remote-repo")
  await expect(remoteLabel).toHaveAttribute("data-icon", "monitor-off")
  await expect(remoteRow).toHaveAttribute("data-offline", "true")
  await expect(remoteRow.getByTestId("machine-label")).toHaveAttribute("data-icon", "monitor-off")
  await expect(page.getByTestId("sidebar-machine")).toHaveAttribute("data-icon", "monitor-off")
  await expect(page.getByTestId("status-bar-machine-dot")).toHaveAttribute(
    "data-state",
    "disconnected",
  )

  // Reconnect: the machine's sockets open again on their own.
  await setMachineStopped(machineId, false)
  await expect(remoteCard).toHaveAttribute("data-offline", "false", { timeout: 30_000 })
  await expect(remoteLabel).toHaveAttribute("data-icon", "monitor-cloud")
})

test("Machines group: a click shows the machine's projects on the Dashboard; the right-click menu has settings, projects, reconnect, the machine card and remove", async () => {
  test.setTimeout(180_000)
  const localRepo = join(rootDir, "local-repo")
  const remoteRepo = join(rootDir, "remote-repo")
  await gitRepo(localRepo, "local.md")
  await gitRepo(remoteRepo, "remote.md")
  const remote = connectServer(remoteData)
  await remote.client.projects.open.mutate({ path: remoteRepo })
  const remoteHello = await remote.client.server.hello.query()
  remote.close()

  const page = await launch({ PI_LAB_TEST_OPEN_PROJECT: localRepo })
  if (!sshd) throw new Error("not started")
  await addMachine(page, sshd.host, "Lab server")
  const machineId = (await storedMachines())[0]?.machineId ?? ""
  await page.getByTestId("settings-back").click()
  const machineRow = page.getByTestId("sidebar-machine")
  await expect(machineRow).toHaveAttribute("data-state", "connected")
  await expect(machineRow).toHaveAttribute("data-icon", "monitor-cloud")
  const remoteCard = page.getByTestId("remote-project-card")
  await expect(remoteCard).toHaveCount(1, { timeout: 30_000 })

  // Left click: the Dashboard with only that machine's projects; the filter shows it and clears.
  await page.getByTestId("project-item").first().click()
  await expect(page.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  await machineRow.click()
  await expect(page.getByTestId("dashboard")).toBeVisible()
  const filter = page.getByTestId("dashboard-machine-filter")
  await expect(filter).toHaveValue(machineId)
  await expect(localCards(page)).toHaveCount(0)
  await expect(remoteCard).toHaveCount(1)
  // The sidebar still lists every project.
  await expect(page.getByTestId("project-item")).toHaveCount(1)
  await filter.selectOption("")
  await expect(localCards(page)).toHaveCount(1)

  // Right click: the menu.
  const menu = page.getByTestId("machine-menu")
  await machineRow.click({ button: "right" })
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Machine settings",
    "Show its projects",
    "Reconnect",
    "Machine card",
    "Remove machine",
  ])
  await expect(menu.getByTestId("machine-menu-update")).toHaveCount(0)

  // Show its projects: same as a left click.
  await menu.getByTestId("machine-menu-projects").click()
  await expect(menu).toHaveCount(0)
  await expect(filter).toHaveValue(machineId)
  await expect(localCards(page)).toHaveCount(0)
  await filter.selectOption("")

  // Machine settings: Settings > Machines.
  await machineRow.click({ button: "right" })
  await menu.getByTestId("machine-menu-settings").click()
  await expect(page.getByTestId("settings-section-machines")).toBeVisible()
  await page.getByTestId("settings-back").click()

  // Reconnect: a new connection; the machine is connected again.
  await machineRow.click({ button: "right" })
  await menu.getByTestId("machine-menu-reconnect").click()
  await expect(menu).toHaveCount(0)
  await expect(machineRow).toHaveAttribute("data-state", "connected", { timeout: 30_000 })

  // Machine card: the summary.
  await machineRow.click({ button: "right" })
  await menu.getByTestId("machine-menu-card").click()
  const card = page.getByTestId("machine-card")
  await expect(card).toBeVisible()
  await expect(card.getByTestId("machine-card-name")).toHaveText("Lab server")
  await expect(card.getByTestId("machine-card-ssh-host")).toHaveText(sshd.host)
  await expect(card.getByTestId("machine-card-address")).toHaveText(/^127\.0\.0\.1:\d+$/)
  await expect(card.getByTestId("machine-card-state")).toHaveText("Connected")
  await expect(card.getByTestId("machine-card-version")).toHaveText(remoteHello.version)
  await expect(card.getByTestId("machine-card-added")).not.toBeEmpty()
  await expect(card.getByTestId("machine-card-projects")).toHaveText("1")
  await expect(card.getByTestId("machine-card-local-server")).toHaveText("Always")
  await page.keyboard.press("Escape")
  await expect(card).toHaveCount(0)

  // A right click at the bottom of the window: the menu and the card stay inside it.
  const windowHeight = await page.evaluate(() => window.innerHeight)
  await machineRow.evaluate((row, y) => {
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: y }),
    )
  }, windowHeight - 4)
  await expect(menu).toBeVisible()
  const menuBox = await menu.boundingBox()
  // Placed near the pointer (lower half of the window), shifted up to fit.
  expect(menuBox?.y ?? 0).toBeGreaterThan(windowHeight / 2)
  expect((menuBox?.y ?? 0) + (menuBox?.height ?? 0)).toBeLessThanOrEqual(windowHeight)
  await menu.getByTestId("machine-menu-card").click()
  await expect(card).toBeVisible()
  await expect
    .poll(async () => {
      const box = await card.boundingBox()
      return (box?.y ?? 0) + (box?.height ?? windowHeight)
    })
    .toBeLessThanOrEqual(windowHeight)
  await page.keyboard.press("Escape")

  // Hide the remote project: Show hidden brings it back with Unhide; the card counts what shows.
  await remoteCard.getByTestId("project-card-body").click({ button: "right" })
  await page.getByTestId("project-card-menu-hide").click()
  await expect(remoteCard).toHaveCount(0)
  await expect(page.getByTestId("remote-project-item")).toHaveCount(0)
  await machineRow.click({ button: "right" })
  await menu.getByTestId("machine-menu-card").click()
  await expect(card.getByTestId("machine-card-projects")).toHaveText("0")
  await page.keyboard.press("Escape")
  await page.getByTestId("dashboard-show-hidden-projects").click()
  await expect(remoteCard).toHaveCount(1)
  await expect(page.getByTestId("remote-project-item")).toHaveCount(1)
  await remoteCard.getByTestId("project-card-body").click({ button: "right" })
  await page.getByTestId("project-card-menu-restore").click()
  await expect(remoteCard.getByTestId("project-card")).toHaveAttribute("data-hidden", "false")
  await expect(page.getByTestId("dashboard-show-hidden-projects")).toHaveCount(0)
  await expect(remoteCard).toHaveCount(1)

  // Remove machine: asks first; Cancel keeps it, Remove forgets it.
  await machineRow.click({ button: "right" })
  await menu.getByTestId("machine-menu-remove").click()
  const confirm = page.getByTestId("machine-remove-dialog")
  await expect(confirm).toContainText("Lab server")
  await confirm.getByTestId("machine-remove-cancel").click()
  await expect(confirm).toHaveCount(0)
  expect(await storedMachines()).toHaveLength(1)
  await machineRow.click({ button: "right" })
  await menu.getByTestId("machine-menu-remove").click()
  await confirm.getByTestId("machine-remove-confirm").click()
  await expect(page.getByTestId("sidebar-machines")).toHaveCount(0)
  await expect(remoteCard).toHaveCount(0)
  expect(await storedMachines()).toEqual([])
})

test("remote files: browse, search, edit, Download and Upload on another machine; no Finder actions", async () => {
  test.setTimeout(240_000)
  const remoteRepo = join(rootDir, "remote-repo")
  await gitRepo(remoteRepo, "remote.md")
  await mkdir(join(remoteRepo, "data", "deep"), { recursive: true })
  await writeFile(join(remoteRepo, "data", "a.csv"), "x,y\n1,2\n")
  await writeFile(join(remoteRepo, "data", "deep", "b-target.txt"), "deep\n")
  const remote = connectServer(remoteData)
  await remote.client.projects.open.mutate({ path: remoteRepo })
  remote.close()
  const downloads = join(rootDir, "downloads")
  await mkdir(downloads)
  const localFile = join(rootDir, "upload.txt")
  await writeFile(localFile, "from this Mac\n")

  const page = await launch({})
  if (!sshd || !app) throw new Error("not started")
  await addMachine(page, sshd.host, "Lab server")
  await page.getByTestId("settings-back").click()
  await page.getByTestId("remote-project-card").getByTestId("project-card-open").click()
  await expect(page.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })

  // Search: quick open lists the remote project's files.
  await page.getByTestId("launcher-file").click()
  await page.getByTestId("quick-open-input").fill("b-target")
  await expect(page.getByTestId("quick-open-result")).toHaveCount(1, { timeout: 30_000 })
  await page.keyboard.press("Escape")

  // Browse and edit: open a remote file, change it, save; the file on the machine changes.
  await page.getByTestId("panel-tab-files").click()
  const row = page.getByTestId("file-tree-file").filter({ hasText: "remote.md" })
  await row.click()
  const content = page.getByTestId("editor-buffer").locator(".cm-content")
  await expect(content).toContainText("# fixture", { timeout: 30_000 })
  await content.click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.insertText("edited on the Mac\n")
  await page.keyboard.press("ControlOrMeta+s")
  await expect
    .poll(() => readFile(join(remoteRepo, "remote.md"), "utf8"), { timeout: 30_000 })
    .toContain("edited on the Mac")

  // No Finder action for a file on another machine; Download saves it on this Mac.
  await row.click({ button: "right" })
  const menu = page.getByTestId("file-tree-context-menu")
  await expect(menu.getByTestId("file-tree-download")).toHaveText("Download…")
  await expect(menu.getByTestId("file-tree-reveal")).toHaveCount(0)
  await expect(menu.getByTestId("file-tree-copy-path")).toBeVisible()
  const saveTo = async (path: string) =>
    app?.evaluate(({ dialog }, chosen) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: chosen })
    }, path)
  await saveTo(join(downloads, "remote.md"))
  await menu.getByTestId("file-tree-download").click()
  await expect(page.getByTestId("file-tree-transfer")).toContainText(join(downloads, "remote.md"))
  expect(await readFile(join(downloads, "remote.md"), "utf8")).toContain("edited on the Mac")

  // A folder downloads with everything in it.
  const folder = page.getByTestId("file-tree-dir").filter({ hasText: "data" })
  await folder.click({ button: "right" })
  await expect(menu.getByTestId("file-tree-reveal")).toHaveCount(0)
  await saveTo(join(downloads, "data"))
  await menu.getByTestId("file-tree-download").click()
  await expect(page.getByTestId("file-tree-transfer")).toContainText(join(downloads, "data"))
  expect(await readFile(join(downloads, "data", "a.csv"), "utf8")).toBe("x,y\n1,2\n")
  expect(await readFile(join(downloads, "data", "deep", "b-target.txt"), "utf8")).toBe("deep\n")

  // Upload from the folder menu; the tree shows the new file.
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, localFile)
  await folder.click({ button: "right" })
  await menu.getByTestId("file-tree-upload").click()
  await expect
    .poll(() => readFile(join(remoteRepo, "data", "upload.txt"), "utf8").catch(() => ""), {
      timeout: 30_000,
    })
    .toBe("from this Mac\n")
  await expect(page.getByTestId("file-tree-file").filter({ hasText: "upload.txt" })).toBeVisible()

  // Uploading over an existing file asks first; Replace writes the new content.
  await writeFile(localFile, "second version\n")
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
  })
  await folder.click({ button: "right" })
  await menu.getByTestId("file-tree-upload").click()
  await expect
    .poll(() => readFile(join(remoteRepo, "data", "upload.txt"), "utf8"), { timeout: 30_000 })
    .toBe("second version\n")
})

test("a notebook of a project on another machine shows in its tab through a forwarded port (stand-in uvx)", async () => {
  test.setTimeout(180_000)
  const remoteRepo = join(rootDir, "remote-repo")
  await gitRepo(remoteRepo, "remote.md")
  await writeFile(
    join(remoteRepo, "analysis.ipynb"),
    JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] }),
  )
  const remote = connectServer(remoteData)
  await remote.client.projects.open.mutate({ path: remoteRepo })
  remote.close()

  const page = await launch({})
  if (!sshd) throw new Error("not started")
  await addMachine(page, sshd.host, "Lab server")
  await page.getByTestId("settings-back").click()
  await page.getByTestId("remote-project-card").getByTestId("project-card-open").click()
  await expect(page.getByTestId("project-view")).toBeVisible({ timeout: 30_000 })
  await page.getByTestId("panel-tab-files").click()
  await page.getByTestId("file-tree-file").filter({ hasText: "analysis.ipynb" }).click()
  await page.getByTestId("editor-open-notebook").click()
  const frame = page.getByTestId("notebook-frame")
  await expect(
    page.frameLocator('[data-testid="notebook-frame"]').locator("#notebook-stand-in"),
  ).toBeVisible({ timeout: 60_000 })
  // The frame loads from a local port forwarded over ssh, not the machine's notebook port.
  const port = Number(new URL((await frame.getAttribute("src")) ?? "").port)
  expect(port < 42_700 || port > 42_799).toBe(true)
  await expect(page.getByTestId("notebook-open-browser")).toHaveCount(0)
  // The stand-in page asks before unloading; PI Lab ignores that at quit, so leave the dialog alone.
  page.on("dialog", () => undefined)
})

test("Tasks, Analysis and LaTeX follow a project on another machine; its HTML report streams from there", async () => {
  test.setTimeout(180_000)
  const localRepo = join(rootDir, "local-repo")
  const remoteRepo = join(rootDir, "remote-repo")
  await gitRepo(localRepo, "local.md")
  await gitRepo(remoteRepo, "remote.md")
  await writeFile(
    join(remoteRepo, "TODO.md"),
    "# TODO\n\n- [ ] Remote only task\n- [~] Remote review task #status/review\n",
  )
  await mkdir(join(remoteRepo, "results", "run"), { recursive: true })
  await writeFile(
    join(remoteRepo, "results", "run", "report.html"),
    '<!doctype html><p id="ready">Remote report</p>',
  )
  const remote = connectServer(remoteData)
  await remote.client.projects.open.mutate({ path: remoteRepo })
  remote.close()

  const page = await launch({ PI_LAB_TEST_OPEN_PROJECT: localRepo })
  if (!sshd) throw new Error("not started")
  await addMachine(page, sshd.host, "Lab server")
  const machineId = (await storedMachines())[0]?.machineId ?? ""
  await page.getByTestId("settings-back").click()
  const card = page.getByTestId("remote-project-card")
  await expect(card).toHaveCount(1, { timeout: 30_000 })

  // Action needed: the remote project's task in review, under its machine; dismissing
  // it is kept by the remote server.
  const pending = page.getByTestId("attention-pending")
  const badge = () => app?.evaluate(({ app }) => app.getBadgeCount())
  await expect(pending).toBeVisible({ timeout: 30_000 })
  if (process.platform === "darwin") await expect.poll(badge).toBe(1)
  await page.locator('[data-testid="science-nav-item"][data-science-tab="attention"]').click()
  const remoteItem = page.getByTestId("attention-item").filter({ hasText: "Remote review task" })
  await expect(remoteItem).toBeVisible({ timeout: 30_000 })
  await expect(
    page.getByTestId("attention-group").filter({ has: remoteItem }).locator("h2"),
  ).toContainText("remote-repo· Lab server")
  await remoteItem.hover()
  await remoteItem.getByTestId("attention-dismiss").click()
  await expect(remoteItem).toHaveCount(0)
  await expect(pending).toHaveCount(0)
  if (process.platform === "darwin") await expect.poll(badge).toBe(0)
  const triagedRemote = connectServer(remoteData)
  const remoteItems = await triagedRemote.client.attention.list.query({
    experimentsRelPath: "EXPERIMENTS.md",
  })
  triagedRemote.close()
  expect(remoteItems.find((item) => item.title === "Remote review task")?.triage).toEqual({
    dismissed: true,
    snoozedUntil: null,
  })
  await page.getByTestId("nav-project-dashboard").first().click()

  // Tasks: the remote project's TODO.md.
  await card.getByTestId("project-card-tasks").click()
  await expect(page).toHaveURL(new RegExp(`machineId=${machineId}`))
  await expect(page.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("Remote only task")).toBeVisible({ timeout: 30_000 })

  // Analysis: the remote project's files; its HTML report streams through the machine.
  await page.getByTestId("nav-project-dashboard").first().click()
  await card.getByTestId("project-card-analysis").click()
  await openAnalysisExperiment(page, "run")
  await page
    .locator('[data-testid="analysis-file"][data-rel-path="results/run/report.html"]')
    .click()
  await expect(
    page.frameLocator('[data-testid="analysis-preview-html"]').locator("#ready"),
  ).toHaveText("Remote report", { timeout: 30_000 })
  const src = (await page.getByTestId("analysis-preview-html").getAttribute("src")) ?? ""
  expect(new URL(src).host.endsWith(`.${machineId}`)).toBe(true)
  // A terminal started there opens in that machine's Project view.
  await page.getByTestId("analysis-new-terminal").click()
  await expect(page).toHaveURL(new RegExp(`#/m/${machineId}/projects/`))
  await expect(page.getByTestId("project-view").getByTestId("terminal").first()).toBeVisible({
    timeout: 30_000,
  })

  // LaTeX Editor: shows the remote project.
  await page.getByTestId("nav-project-dashboard").first().click()
  await card.getByTestId("project-card-latex").click()
  await expect(page.getByTestId("science-latex")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId("latex-project-select")).toHaveText("remote-repo")
})

/** True when a server process for the local data folder runs (its `server.json` pid is alive). */
async function localServerRunning(): Promise<boolean> {
  const discovery = await readFile(join(localData, "server.json"), "utf8").catch(() => null)
  if (discovery === null) return false
  const { pid } = JSON.parse(discovery) as { pid: number }
  return spawnSync("kill", ["-0", String(pid)]).status === 0
}

test("local server and default machine: New project is preset to the default machine and creates the project there; with the local server off the app starts without it", async () => {
  test.setTimeout(240_000)
  const remoteRepo = join(rootDir, "remote-new")
  await gitRepo(remoteRepo, "new.md")
  await mkdir(join(remoteRepo, "results", "run"), { recursive: true })
  await writeFile(
    join(remoteRepo, "results", "run", "report.html"),
    '<!doctype html><p id="ready">Remote report</p>',
  )
  let page = await launch({})
  if (!sshd) throw new Error("not started")
  await openMachinesSettings(page)
  const localServer = page.getByTestId("settings-local-server")
  await expect(localServer).toHaveValue("always")
  await expect(localServer.locator("option")).toHaveText([
    "Always",
    "Only while PI Lab is open",
    "Off (client only)",
  ])
  // Before any machine: no default machine choice.
  await expect(page.getByTestId("settings-default-machine")).toHaveCount(0)

  await addMachine(page, sshd.host, "Lab server")
  const machineId = (await storedMachines())[0]?.machineId ?? ""
  const defaultMachine = page.getByTestId("settings-default-machine")
  await expect(defaultMachine).toHaveValue("local")
  // Off needs another default machine first.
  await localServer.selectOption("off")
  await expect(page.getByTestId("settings-local-server-error")).toContainText(
    "Choose another default machine",
  )
  await expect(localServer).toHaveValue("always")
  await defaultMachine.selectOption(machineId)
  await expect.poll(async () => (await machineFile()).defaultMachine).toBe(machineId)
  await localServer.selectOption("while-open")
  await expect.poll(async () => (await machineFile()).localServer).toBe("while-open")

  // New project is preset to the default machine; a path field replaces the folder dialog.
  await page.getByTestId("settings-back").click()
  await page.getByTestId("dashboard-add-project").click()
  await expect(page.getByTestId("add-project-machine")).toHaveValue(machineId)
  await page.getByTestId("add-project-folder").click()
  await page.getByTestId("add-project-remote-path").fill(remoteRepo)
  await page.getByTestId("add-project-remote-path-submit").click()
  const remoteCard = page.getByTestId("remote-project-card")
  await expect(remoteCard.filter({ hasText: "remote-new" })).toHaveCount(1, { timeout: 30_000 })
  const remote = connectServer(remoteData)
  const remoteProjects = await remote.client.projects.list.query()
  remote.close()
  expect(remoteProjects.map((project) => project.repoPath)).toContain(remoteRepo)

  // Off: the default cannot be this Mac.
  await openMachinesSettings(page)
  await localServer.selectOption("off")
  await expect.poll(async () => (await machineFile()).localServer).toBe("off")
  await expect(defaultMachine.locator("option")).toHaveText(["Lab server"])
  await app?.close()
  app = null
  expect(await localServerRunning()).toBe(false)

  // The next start has no local server and still lists the machine's projects.
  page = await launch({})
  await expect(
    page.getByTestId("remote-project-card").filter({ hasText: "remote-new" }),
  ).toHaveAttribute("data-offline", "false", { timeout: 30_000 })
  await expect(localCards(page)).toHaveCount(0)
  await expect(page.getByTestId("app-error")).toHaveCount(0)
  expect(await localServerRunning()).toBe(false)
  await page.getByTestId("dashboard-add-project").click()
  await expect(page.getByTestId("add-project-machine").locator("option")).toHaveText(["Lab server"])
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("default-agent-error")).toHaveCount(0)

  await page.getByTestId("machine-status-control").click()
  const panel = page.getByTestId("machine-status-panel")
  await expect(panel).toContainText("Lab server")
  await expect(panel).not.toContainText("This Mac")
  await page.keyboard.press("Escape")
  // This Mac has no server now, so the footer counts only the added machine.
  await expect(page.getByTestId("status-bar-hosts")).toHaveText("1 host")

  // A report of the machine streams without a local server.
  await page
    .getByTestId("remote-project-card")
    .filter({ hasText: "remote-new" })
    .getByTestId("project-card-analysis")
    .click()
  await openAnalysisExperiment(page, "run")
  await page
    .locator('[data-testid="analysis-file"][data-rel-path="results/run/report.html"]')
    .click()
  await expect(
    page.frameLocator('[data-testid="analysis-preview-html"]').locator("#ready"),
  ).toHaveText("Remote report", { timeout: 30_000 })

  await openMachinesSettings(page)
  await expect(page.getByTestId("settings-local-server")).toHaveValue("off")
  await expect(page.getByTestId("settings-section-devices")).toHaveCount(0)
  // The last machine cannot be removed while the local server is off.
  await page.getByTestId("settings-machine-remove").click()
  await expect(
    page.getByRole("alert").filter({ hasText: "Turn the local server on" }),
  ).toBeVisible()
  expect((await storedMachines()).map((machine) => machine.machineId)).toEqual([machineId])
})

/** The same synthetic SSH origin in two checkouts. No network operation uses this URL. */
async function pickerRepos(): Promise<{ local: string; remote: string }> {
  const local = join(rootDir, "source")
  const remote = join(rootDir, "target")
  for (const path of [local, remote]) {
    await gitRepo(path, "notes.md")
    await execFileAsync("git", [
      "-C",
      path,
      "remote",
      "add",
      "origin",
      "git@github.com:pi-lab-test/fixture.git",
    ])
  }
  return { local, remote }
}

/** Pin the remote executable even before the fixture is installed. Never use a real CLI. */
async function pinRemoteClaude(): Promise<void> {
  const server = connectServer(remoteData)
  await server.client.settings.updateAgents.mutate({
    executableOverrides: { "claude-code": join(rootDir, "bin", "claude") },
  })
  server.close()
}

/** Support the real setup probe and record interactive starts separately. */
async function installRemoteClaude(signedIn: boolean): Promise<void> {
  const file = join(rootDir, "bin", "claude")
  await writeFile(
    file,
    `#!/bin/sh
case "$1" in
  auth)
    echo "$*" >> ${quote(join(rootDir, "probes"))}
    echo '{"loggedIn":${signedIn},"authMethod":"claude.ai"}'
    exit 0 ;;
  --version) echo '2.1.0'; exit 0 ;;
  --help) exit 0 ;;
esac
case "$*" in
  *--output-format*stream-json*)
    # The SDK checks the model list before an interactive start.
    exec ${quote(process.execPath)} -e '
      require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
        const { request, request_id } = JSON.parse(line)
        if (request?.subtype === "initialize") console.log(JSON.stringify({
          type: "control_response",
          response: { subtype: "success", request_id, response: { models: [] } },
        }))
      })
    ' ;;
esac
pwd -P >> ${quote(join(rootDir, "starts"))}
echo "REMOTE-CLAUDE-READY"
exec /bin/cat
`,
  )
  await chmod(file, 0o755)
}

/** The source project's new agent dialog, before any prompt can be sent. */
async function chooseMachine(page: Page, name: string): Promise<void> {
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-agent").click()
  const dialog = page.getByTestId("new-agent-dialog")
  await dialog.getByLabel("Claude Code").locator("..").click()
  await expect(dialog.getByTestId("start-machine")).toBeVisible()
  await dialog.getByTestId("start-machine").selectOption({ label: name })
}

/** Establish an explicit link to the other checkout, without starting an agent. */
async function linkRemoteFolder(page: Page, remote: string): Promise<void> {
  const setup = page.getByRole("button", { name: "Set up project…" })
  await expect(setup).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole("button", { name: "Start agent" })).toBeDisabled()
  await setup.click()
  await page.getByText("Link existing folder", { exact: true }).click()
  await page.getByLabel("Folder path").fill(remote)
  await page.getByRole("button", { name: "Link folder" }).click()
  await expect(setup).toHaveCount(0)
}

/** Check the visible terminal, the process's folder and the server that owns its session. */
async function startOnRemote(page: Page, remote: string): Promise<void> {
  const dialog = page.getByTestId("new-agent-dialog")
  await expect(dialog.getByRole("button", { name: "Set up project…" })).toHaveCount(0)
  await dialog.getByTestId("start-main").check()
  await dialog.getByRole("button", { name: "Start agent" }).click()
  await expect(page.locator('[data-testid="terminal"]:visible')).toContainText(
    "REMOTE-CLAUDE-READY",
    { timeout: 30_000 },
  )
  expect((await readFile(join(rootDir, "starts"), "utf8")).trim()).toBe(remote)
  const server = connectServer(remoteData)
  const sessions = await server.client.terminal.list.query()
  server.close()
  expect(sessions.some((session) => session.cwd === remote)).toBe(true)
}

test("Agent start pickers link a project, show missing CLI steps and reuse the connected copy", async () => {
  test.setTimeout(180_000)
  if (!sshd) throw new Error("no sshd")
  const { local, remote } = await pickerRepos()
  await pinRemoteClaude()
  const page = await launch({ PI_LAB_TEST_OPEN_PROJECT: local })
  await addMachine(page, sshd.host, "Lab server")
  await page.getByTestId("settings-back").click()
  await localCards(page).getByTestId("project-card-open").click()
  await chooseMachine(page, "Lab server")
  await linkRemoteFolder(page, remote)
  await expect(page.getByText("Install Claude Code", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Start agent" })).toBeDisabled()
  const server = connectServer(remoteData)
  expect(await server.client.terminal.list.query()).toHaveLength(0)
  server.close()
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("new-agent-dialog")).toHaveCount(0)
  await installRemoteClaude(false)
  await chooseMachine(page, "Lab server")
  await expect(page.getByText("Sign in · Claude Code", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Start agent" })).toBeDisabled()
  await installRemoteClaude(true)
  await page.getByRole("button", { name: "Check again" }).click()
  await startOnRemote(page, remote)
  expect(await readFile(join(rootDir, "probes"), "utf8")).toContain("auth status --json")
})
test("Agent start pickers install the server on an SSH host and launch there", async () => {
  test.setTimeout(240_000)
  if (!sshd) throw new Error("no sshd")
  // A source build does not ship the installer archive. Build the same bundle the app installs.
  if (!packagedBinary) {
    await execFileAsync(process.execPath, [
      join(DESKTOP_DIR, "scripts", "package-server-bundle.cjs"),
      "0.0.0-picker-test",
    ])
  }
  // The stock fixture prestarts a server. Use a fresh data directory for the real install.
  await stopServerIn(remoteData)
  remoteData = join(rootDir, "new")
  const prefix = join(rootDir, "prefix")
  const config = join(rootDir, "config")
  await writeFile(config, `Host ${sshd.host}\n`)
  const { local, remote } = await pickerRepos()
  const page = await launch({
    PI_LAB_TEST_OPEN_PROJECT: local,
    PI_LAB_TEST_SSH_CONFIG: config,
    PI_LAB_TEST_REMOTE_PREFIX: prefix,
    PI_LAB_TEST_REMOTE_APP_PATH: join(rootDir, "absent.app"),
    PI_LAB_TEST_REMOTE_ENROLL: "false",
  })
  await openMachinesSettings(page)
  await page.getByTestId("settings-back").click()
  await localCards(page).getByTestId("project-card-open").click()
  await expect(page.getByTestId("project-view")).toBeVisible()
  await chooseMachine(page, sshd.host)
  await expect(page.getByTestId("settings-add-machine-host")).toHaveValue(sshd.host)
  await page.getByTestId("settings-add-machine-submit").click()
  // Remote support starts enabled. A fresh profile gets machines.json only after enrollment.
  await expect
    .poll(
      async () => {
        const machines = await storedMachines().catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error
          return []
        })
        return machines.map((entry) => entry.sshHost)
      },
      { timeout: 150_000 },
    )
    .toEqual([sshd.host])
  expect(await realpath(join(prefix, "current"))).toContain(`${join(prefix, "versions")}/`)
  await installRemoteClaude(true)
  await pinRemoteClaude()
  await linkRemoteFolder(page, remote)
  await startOnRemote(page, remote)
})

/** Save a chat using a real server and daemon, with only the agent CLI replaced. */
async function saveSearchChat(dataDir: string, projectId: string, text: string): Promise<void> {
  const executable = join(dataDir, "search-agent")
  const script = join(HERE, "fixtures", "chatStandIn.cjs")
  await writeFile(
    executable,
    `#!/bin/sh\nexport CLAUDE_CONFIG_DIR=${quote(join(dataDir, "claude"))}\nexec ${quote(process.execPath)} ${quote(script)} claude "$@"\n`,
    { mode: 0o755 },
  )
  const { client, close } = connectServer(dataDir)
  try {
    await installChatHooks(client, dataDir, "claude-code")
    await client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": executable },
    })
    const { sessionId } = await client.sessions.start.mutate({
      projectId,
      agentId: "claude-code",
      origin: "project",
      workspaceMode: "main",
    })
    const screen = async () => (await client.terminal.screenText.query({ sessionId })).text
    await expect.poll(screen, { timeout: 20000 }).toContain("Claude Code stand-in")
    for (const line of [text, "quit"]) {
      await client.terminal.write.mutate({ sessionId, data: line })
      await new Promise((resolve) => setTimeout(resolve, 600))
      await client.terminal.write.mutate({ sessionId, data: "\r" })
      if (line === text) await expect.poll(screen).toContain(`Echo: ${text}`)
    }
    await expect
      .poll(async () =>
        (await client.chat.pastSessions.query({ projectId })).map((row) => row.title),
      )
      .toContain(text)
  } finally {
    close()
  }
}

test("Search chats scopes results, opens a hit on a second server and names a disconnected machine", async () => {
  const info = test.info()
  test.setTimeout(120000)
  const here = join(rootDir, "Observatory")
  const other = join(rootDir, "Archive")
  const there = join(rootDir, "Weather")
  await gitRepo(here, "notes.md")
  await gitRepo(other, "notes.md")
  await gitRepo(there, "notes.md")
  const remote = connectServer(remoteData)
  const remoteProject = await remote.client.projects.open.mutate({ path: there })
  remote.close()
  await saveSearchChat(remoteData, remoteProject.id, "Cloud samples at dawn")
  const page = await launch({ ...agentHomes(localData), PI_LAB_TEST_OPEN_PROJECT: here })
  if (!sshd) throw Error("Missing test sshd")
  const local = connectServer(localData)
  const home = await local.client.projects.open.mutate({ path: here })
  const archive = await local.client.projects.open.mutate({ path: other })
  local.close()
  await saveSearchChat(localData, home.id, "Cloud samples at midday")
  await saveSearchChat(localData, archive.id, "Cloud samples at sunset")
  await addMachine(page, sshd.host, "Lab server")
  const machineId = (await storedMachines())[0]?.machineId
  if (!machineId) throw Error("No connected machine")
  await page.getByTestId("settings-back").click()
  await expect(page.getByTestId("remote-project-item")).toContainText("Weather", { timeout: 30000 })
  const localItem = page.getByTestId("project-item").filter({ hasText: "Observatory" })
  await localCards(page).filter({ hasText: "Observatory" }).getByTestId("project-card-open").click()
  await expect(localItem).toHaveAttribute("data-active", "true")
  await page.getByTestId("central-add-past-sessions").click()
  const input = page.locator('[data-testid="chat-search-input"]:visible')
  await expect(input).toBeVisible()
  await input.fill("cloud")
  const hits = page.locator('[data-testid="chat-search-hit"]:visible')
  await expect(hits.first()).toContainText("midday")
  await expect(hits.filter({ hasText: "dawn" })).toHaveCount(0)
  await expect(hits.filter({ hasText: "sunset" })).toHaveCount(0)
  const all = page.locator('[data-testid="chat-search-all"]:visible')
  await all.click()
  await expect(hits.filter({ hasText: "Archive" }).first()).toContainText("sunset")
  const remoteHit = hits.filter({ hasText: "Weather" }).first()
  await expect(remoteHit).toContainText("dawn")
  await expect(remoteHit).toContainText("Lab server")
  await page
    .locator('[data-testid="central-panel"]:visible')
    .screenshot({ path: info.outputPath("search-all-projects.png") })
  await remoteHit.click()
  await expect(page).toHaveURL(new RegExp(`#/m/${machineId}/projects/${remoteProject.id}`))
  await expect(page.locator('[data-testid="saved-chat"]:visible')).toContainText(
    "Cloud samples at dawn",
  )
  await expect(page.locator('[data-chat-match="true"]:visible')).toContainText("dawn")
  await expect(page.getByTestId("terminal")).toHaveCount(0)
  await page.getByTestId("central-add-past-sessions").click()
  await input.fill("cloud")
  await expect(hits.first()).toContainText("dawn")
  await expect(hits.filter({ hasText: "midday" })).toHaveCount(0)
  await all.click()
  await hits.filter({ hasText: "midday" }).first().click()
  await expect(page).toHaveURL(new RegExp(`#/projects/${home.id}`))
  await expect(localItem).toHaveAttribute("data-active", "true")
  await expect(page.locator('[data-chat-match="true"]:visible')).toContainText("midday")
  await page.getByTestId("central-add-past-sessions").click()
  await setMachineStopped(machineId, true)
  await expect(page.getByTestId("remote-project-item")).toHaveAttribute("data-offline", "true", {
    timeout: 30000,
  })
  await all.click()
  await input.fill("samples")
  await expect(page.locator('[data-testid="chat-search-error"]:visible').first()).toContainText(
    "Lab server",
    { timeout: 20000 },
  )
  await expect(hits.filter({ hasText: "Observatory" }).first()).toBeVisible()
  await expect(hits.filter({ hasText: "Weather" })).toHaveCount(0)
  await page
    .locator('[data-testid="central-panel"]:visible')
    .screenshot({ path: info.outputPath("search-offline.png") })
  await page.locator('[data-testid="chat-search-project"]:visible').click()
  await expect(hits.filter({ hasText: "Observatory" }).first()).toContainText("midday")
  await expect(hits.filter({ hasText: "Archive" })).toHaveCount(0)
  await expect(page.locator('[data-testid="chat-search-error"]:visible')).toHaveCount(0)
})

test("Chat storage cleans only the machine selected in Settings", async () => {
  test.setTimeout(120_000)
  if (!sshd) throw Error("Missing test sshd")
  const here = join(rootDir, "Observatory")
  const there = join(rootDir, "Archive")
  await gitRepo(here, "notes.md")
  await gitRepo(there, "notes.md")
  const page = await launch({ ...agentHomes(localData), PI_LAB_TEST_OPEN_PROJECT: here })
  const local = connectServer(localData)
  const remote = connectServer(remoteData)
  try {
    const storage = createRequire(join(DESKTOP_DIR, "package.json"))("better-sqlite3")
    for (const [connection, folder, dir] of [
      [local, here, localData],
      [remote, there, remoteData],
    ] as const) {
      const project = await connection.client.projects.open.mutate({ path: folder })
      await saveSearchChat(dir, project.id, "Measure cloud cover")
      const db = new storage(join(dir, "chats.db"))
      db.prepare("UPDATE chats SET last_activity=1").run()
      db.close()
    }
    await addMachine(page, sshd.host, "Lab server")
    await page.getByTestId("settings-nav-agents").click()
    const machine = page.getByTestId("settings-chat-machine")
    const cleanup = page.getByTestId("settings-chat-cleanup")
    const toggle = page.getByTestId("settings-limit-chat-output")
    const chats = page.getByTestId("settings-chat-storage")
    await expect(machine).toHaveValue("local")
    await expect(chats).toContainText("This Mac")
    await machine.selectOption({ label: "Lab server" })
    await expect(chats).toContainText("Lab server")
    await toggle.click()
    await expect(toggle).toHaveAttribute("aria-checked", "true")
    await cleanup.click()
    await expect(cleanup).toBeDisabled()
    await expect.poll(async () => (await remote.client.chat.storage.query()).eligibleCount).toBe(0)
    expect((await local.client.chat.storage.query()).eligibleCount).toBe(1)
    await machine.selectOption("local")
    await expect(toggle).toHaveAttribute("aria-checked", "false")
    await expect(cleanup).toBeEnabled()
    await cleanup.click()
    await expect.poll(async () => (await local.client.chat.storage.query()).eligibleCount).toBe(0)
    expect((await remote.client.settings.get.query()).editor.limitChatToolOutput).toBe(true)
  } finally {
    local.close()
    remote.close()
  }
})

/** Never scan installed agent profiles during a machine test. */
function agentHomes(folder: string) {
  return {
    CLAUDE_CONFIG_DIR: join(folder, "claude"),
    CODEX_HOME: join(folder, "codex"),
    GEMINI_HOME: join(folder, "gemini"),
    OPENCODE_DB: join(folder, "opencode.db"),
  }
}

test("A remote import and Delete in No project affect only the selected server and refresh All projects", async () => {
  test.setTimeout(120_000)
  if (!sshd) throw Error("Missing test sshd")
  const here = join(rootDir, "Observatory")
  await gitRepo(here, "notes.md")
  const page = await launch({ ...agentHomes(localData), PI_LAB_TEST_OPEN_PROJECT: here })
  const remote = connectServer(remoteData)
  const local = connectServer(localData)
  try {
    for (const [dir, word] of [
      [localData, "Local"],
      [remoteData, "Remote"],
    ] as const) {
      const folder = join(dir, "claude", "projects", "scratch")
      await mkdir(folder, { recursive: true })
      const record = {
        type: "user",
        sessionId: "outside",
        uuid: "q",
        entrypoint: "claude-desktop",
        cwd: join(rootDir, "scratch"),
        message: { content: `${word} observations` },
      }
      await writeFile(join(folder, "outside.jsonl"), `${JSON.stringify(record)}\n`)
    }
    await addMachine(page, sshd.host, "Lab server")
    await page.getByTestId("settings-nav-agents").click()
    await page.getByTestId("settings-chat-machine").selectOption({ label: "Lab server" })
    await expect(page.getByTestId("chat-import")).toContainText("Lab server")
    await page.getByTestId("chat-import-scan").click()
    await expect(page.getByTestId("chat-import-source")).toContainText("Claude desktop app")
    await page.getByTestId("chat-import-confirm").click()
    await expect(page.getByTestId("chat-import-result")).toContainText("Imported 1")
    expect(await local.client.chat.unassigned.query()).toEqual([])
    expect(await remote.client.chat.unassigned.query()).toMatchObject([
      { title: "Remote observations" },
    ])
    await page.getByTestId("settings-back").click()
    await page.keyboard.press("ControlOrMeta+p")
    await page.getByTestId("command-palette-input").fill("Search chats")
    await page.locator('[data-command-id="search-chats"]').click()
    const row = page.getByTestId("unassigned-chat")
    await expect(row).toContainText("Remote observations")
    await row.click()
    await expect(page.getByTestId("saved-chat")).toContainText("Remote observations")
    await page.getByTestId("past-chat-delete").click()
    await page.getByTestId("past-chat-confirm").click()
    await expect(page.getByTestId("unassigned-chat-view")).toHaveCount(0)
    expect(await remote.client.chat.unassigned.query()).toEqual([])
    await expect(row).toHaveCount(0)
  } finally {
    local.close()
    remote.close()
  }
})

/** Two actual servers over SSH. Only the remote server has the ACP stand-in. */
test("Structured chat runs only on the machine selected in Settings", async () => {
  test.setTimeout(120_000)
  if (!sshd) throw Error("Missing test sshd")
  const here = join(rootDir, "here")
  const there = join(rootDir, "there")
  await gitRepo(here, "notes.md")
  await gitRepo(there, "notes.md")
  const exe = join(rootDir, "bin", "agy")
  const log = join(remoteData, "sent")
  const gate = join(remoteData, "proceed")
  await writeFile(
    exe,
    `#!/bin/sh
case "$1" in
  models) echo gemini; exit 0 ;;
  --version) echo '1.6.2'; exit 0 ;;
  --help) exit 0 ;;
esac
exec ${quote(process.execPath)} ${quote(join(HERE, "fixtures", "structuredStandIn.cjs"))} ${quote(log)} ${quote(gate)} "$@"
`,
    { mode: 0o755 },
  )
  const remote = connectServer(remoteData)
  const page = await launch({ PI_LAB_TEST_OPEN_PROJECT: here, ...agentHomes(localData) })
  const local = connectServer(localData)
  try {
    await remote.client.projects.open.mutate({ path: there })
    await remote.client.settings.updateAgents.mutate({ executableOverrides: { gemini: exe } })
    await addMachine(page, sshd.host, "Lab server")
    await page.getByTestId("settings-nav-agents").click()
    await page.getByTestId("settings-chat-machine").selectOption({ label: "Lab server" })
    await expect(page.getByTestId("settings-chat-storage")).toContainText("Lab server")
    const mode = page.getByTestId("settings-chat-mode")
    await expect(mode).toHaveValue("terminal")
    await mode.selectOption("structured")
    await expect
      .poll(async () => (await remote.client.settings.get.query()).editor.structuredChat)
      .toBe(true)
    expect((await local.client.settings.get.query()).editor.structuredChat).toBe(false)
    await page.getByTestId("settings-back").click()
    await page.getByTestId("remote-project-item").click()
    await page.getByTestId("central-add-menu").click()
    await page.getByTestId("central-add-agent").click()
    const chooser = page.getByTestId("new-agent-dialog")
    await chooser.getByLabel("Gemini").locator("..").click()
    await chooser.getByRole("button", { name: "Start agent" }).click()
    const chat = page.getByTestId("chat-view")
    await expect(chat).toBeVisible({ timeout: 15000 })
    const selector = chat.getByRole("combobox", { name: "Mode", exact: true })
    await selector.selectOption("plan")
    await expect(selector).toHaveValue("plan")
    const input = chat.getByTestId("chat-input")
    await input.fill("First")
    await input.press("Enter")
    await expect(chat.getByTestId("chat-assistant")).toHaveText("Reading")
    await writeFile(gate, "resume")
    // A remote request counts in the shell and only in its own project's Threads.
    const waiting = page.getByTestId("status-bar-needs-action")
    await expect(waiting).toHaveText("1 agent needs your attention", { timeout: 12000 })
    await page.getByTestId("right-sidebar-pin").click()
    await page.getByTestId("pin-menu-tab-threads").click()
    await page.keyboard.press("Escape")
    await page.getByTestId("panel-tab-threads").click()
    const needsYou = page.getByTestId("panel-threads").getByRole("group", { name: "Needs you" })
    await expect(needsYou).toContainText("Needs you · 1")
    const permission = (
      await remote.client.attention.list.query({ experimentsRelPath: "runs.json" })
    ).find((item) => item.kind === "agent-waiting")
    if (!permission) throw Error("Missing remote permission")
    const { key, projectId, fingerprint } = permission
    await remote.client.attention.dismiss.mutate({ key, projectId, fingerprint })
    await expect(waiting).toHaveCount(0, { timeout: 12000 })
    await expect(needsYou).toHaveCount(0)
    await expect(chat.getByRole("button", { name: "Allow once" })).toBeVisible()

    await chat.getByRole("button", { name: "Allow once" }).click()
    await expect(chat.getByTestId("chat-assistant")).toHaveText(["Reading notes", "Allowed"])
    expect(await readFile(log, "utf8")).toBe("First\n")
    expect(await remote.client.chat.search.query({ query: "Allowed" })).toHaveLength(1)
    expect(await local.client.chat.search.query({ query: "Allowed" })).toEqual([])
    expect(await remote.client.terminal.list.query()).toEqual([])
    expect(await local.client.terminal.list.query()).toEqual([])
  } finally {
    local.close()
    remote.close()
  }
})

test("Agents status opens the remote session when both servers have the same project ID", async () => {
  test.setTimeout(120_000)
  if (!sshd) throw Error("Missing test sshd")
  const here = join(localData, "Observatory")
  const there = join(remoteData, "Observatory")
  await gitRepo(here, "notes.md")
  await gitRepo(there, "notes.md")
  const page = await launch({ PI_LAB_TEST_OPEN_PROJECT: here, ...agentHomes(localData) })
  const local = connectServer(localData)
  const remote = connectServer(remoteData)
  try {
    const { id } = await local.client.projects.open.mutate({ path: here })
    // Seed a matching project id, as if the profile had been copied to another machine.
    const Database = createRequire(join(DESKTOP_DIR, "package.json"))("better-sqlite3")
    const db = new Database(join(remoteData, "local.db"))
    db.prepare(
      "INSERT INTO projects(id,repo_path,name,last_opened_at,created_at,updated_at) VALUES (?,?,'Observatory',1,1,1)",
    ).run(id, there)
    db.close()
    expect((await remote.client.projects.open.mutate({ path: there })).id).toBe(id)
    const input = {
      projectId: id,
      agentId: "test-activity",
      origin: "project",
      workspaceMode: "main",
    } as const
    await local.client.sessions.start.mutate(input)
    const remoteSession = await remote.client.sessions.start.mutate(input)
    await addMachine(page, sshd.host, "Lab server")
    const machineId = (await storedMachines())[0]?.machineId
    if (!machineId) throw Error("No connected machine")
    await page.getByTestId("settings-back").click()
    for (const view of ["project", "tasks", "analysis", "latex"]) {
      await test.step(view, async () => {
        if (view === "project") {
          await page.getByTestId("remote-project-item").click()
          await expect(page.getByTestId("project-view")).toBeVisible()
        } else {
          await page.getByTestId("nav-project-dashboard").first().click()
          await page.getByTestId("remote-project-card").getByTestId(`project-card-${view}`).click()
          await expect(page).toHaveURL(new RegExp(`#/science/${view}.*machineId=${machineId}`))
        }
        await page.getByTestId("agent-status-control").click()
        const panel = page.getByTestId("agent-status-panel")
        await panel.getByRole("button", { name: /Observatory/ }).click()
        await expect(panel).toBeHidden()
        await expect(page).toHaveURL(
          new RegExp(`#/m/${machineId}/projects/${id}.*${remoteSession.sessionId}`),
        )
        await expect(page.locator('[data-testid="terminal"]:visible')).toHaveAttribute(
          "data-session-id",
          remoteSession.sessionId,
        )
      })
    }
  } finally {
    local.close()
    remote.close()
  }
})
