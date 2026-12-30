import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { connectRemoteServer, LINUX_HOST, remote, remoteOk } from "../support/linuxHost"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"

/**
 * The desktop app with a real Linux machine (see tests/support/linuxHost.ts):
 * Add machine installs the server there, and a project on it opens with its
 * files and a terminal. The server is a detached process in a temp folder, not
 * the service: tests/bundle/linuxInstall.test.ts covers systemd.
 */

const DESKTOP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "desktop")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const VERSION = "0.0.1-linuxe2e"

const host = LINUX_HOST ?? ""
const dir = `/tmp/plt-${randomBytes(3).toString("hex")}`
let rootDir: string
let app: ElectronApplication | null = null

test.skip(LINUX_HOST === null, "needs PI_LAB_TEST_LINUX_HOST")

test.beforeAll(async () => {
  execFileSync(process.execPath, [
    join(DESKTOP_DIR, "scripts", "package-server-bundle.cjs"),
    VERSION,
    "linux-x64",
  ])
  rootDir = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-e2e-linux-")))
  await mkdir(join(rootDir, "local"))
  await remoteOk(
    host,
    `mkdir -m 700 ${dir} && mkdir ${dir}/example && cd ${dir}/example && git init -q -b main . &&
     echo '# fixture' > notes.md && git add . &&
     git -c user.name=Test -c user.email=test@pi-lab.local commit -qm fixture`,
  )
})

test.afterAll(async () => {
  await app?.close()
  await remote(host, `pkill -KILL -f ^${dir}/; rm -rf ${dir}`, null)
  await rm(rootDir, { recursive: true, force: true })
  const bundle = join(DESKTOP_DIR, "release", "server", `pi-lab-server-${VERSION}-linux-x64.tar.gz`)
  await rm(bundle, { force: true })
  await rm(`${bundle}.sha256`, { force: true })
})

async function launch(): Promise<Page> {
  const localData = join(rootDir, "local")
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [join(DESKTOP_DIR, "out", "main", "index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: localData,
      PI_LAB_SOCKET_PATH: join(localData, "daemon.sock"),
      PI_LAB_TEST_REMOTE_DATA_DIR: `${dir}/d`,
      PI_LAB_TEST_REMOTE_PREFIX: `${dir}/p`,
      PI_LAB_TEST_REMOTE_APP_PATH: `${dir}/no-app`,
      PI_LAB_TEST_REMOTE_ENROLL: "false",
    },
  })
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  return page
}

test("adds a Linux machine, opens a project there with its files and a terminal", async () => {
  test.setTimeout(240_000)
  const page = await launch()
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-machines").click()
  await page.getByTestId("settings-add-machine-host").fill(host)
  await page.getByTestId("settings-add-machine-name").fill("Linux box")
  await page.getByTestId("settings-add-machine-submit").click()
  await expect(page.getByTestId("settings-install-progress")).toContainText("Copying server", {
    timeout: 60_000,
  })
  const row = page.getByTestId("settings-machine").filter({ hasText: "Linux box" })
  await expect(row).toHaveAttribute("data-state", "connected", { timeout: 120_000 })

  const server = await connectRemoteServer(host, `${dir}/d`, join(rootDir, "client"))
  await server.client.projects.open.mutate({ path: `${dir}/example` })
  await page.getByTestId("settings-back").click()
  await page.getByTestId("remote-project-item").click({ timeout: 60_000 })
  await expect(page.getByTestId("project-view-machine")).toHaveText("machine:Linux box")
  // Sleep prevention needs macOS, so it is not offered for this machine.
  await expect(page.getByTestId("caffeine-control")).toHaveCount(0)

  await page.getByTestId("central-new-terminal").click()
  const terminal = page.locator('[data-testid="terminal"]:visible')
  await expect(terminal).toBeVisible({ timeout: 30_000 })
  await terminal.locator(".xterm-helper-textarea").focus()
  await page.keyboard.type("echo $(uname -s)-$(cat notes.md | tr -d '# ')-$(printf 'ü' | wc -m)")
  await page.keyboard.press("Enter")
  await expect(terminal).toContainText("Linux-fixture-1", { timeout: 30_000 })

  // The terminal belongs to the machine: it keeps running after the app closes.
  await page.keyboard.type(`echo $$ > ${dir}/shell.pid`)
  await page.keyboard.press("Enter")
  await expect
    .poll(async () => (await remote(host, `cat ${dir}/shell.pid`, null)).stdout.trim())
    .toMatch(/^\d+$/)
  server.close()
  await app?.close()
  app = null
  await remoteOk(host, `sleep 5; kill -0 $(cat ${dir}/shell.pid)`)
})
