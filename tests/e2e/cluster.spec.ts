import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"

/**
 * Whole-app E2E: launch the real Electron build, boot to
 * `app-ready`, navigate to the Cluster science tab, and prove it is wired end to
 * end — machines imported from a **fixture ssh-config** (seeded via the
 * `?sshConfigPath` test seam, NOT the real `~/.ssh/config`) appear as cards with
 * the hide affordance.
 *
 * MUST run under Node (not Bun) — Playwright's `_electron` launcher hangs under
 * Bun.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string

const SSH_CONFIG_FIXTURE = `
Host gpu-box
  HostName 10.0.0.5
  User researcher
  Port 2222

Host laptop
  HostName laptop.local
  User ada

Host *
  ServerAliveInterval 60
`

let app: ElectronApplication
let dataDir: string
let sshConfigPath: string

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-cluster-"))
  sshConfigPath = join(dataDir, "ssh-config")
  await writeFile(sshConfigPath, SSH_CONFIG_FIXTURE)

  await writeFile(
    join(dataDir, "nvidia-smi"),
    "#!/bin/sh\nprintf '%s\\n' '0, Fixture GPU, 25, 100, 250'\n",
    { mode: 0o700 },
  )
  const sshPath = join(dataDir, "ssh")
  await writeFile(
    sshPath,
    `#!/bin/sh
while [ "$1" != "--" ]; do
  [ "$#" -gt 0 ] || exit 2
  shift
done
PATH="\${0%/*}"
case "$2" in
  gpu-box)
    sinfo() {
      [ ! -f "\${0%/*}/slurm-unavailable" ] || return 1
      printf '%s\n' 'node01|idle' 'node01|idle' 'node02|allocated' 'node03|down*'
    }
    ;;
  laptop) ;;
  *) exit 2 ;;
esac
uptime() { printf '%s\n' 'fixture uptime'; }
eval "$3"
`,
    { mode: 0o700 },
  )

  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PATH: [dataDir, process.env.PATH].join(delimiter),
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      // Seed the Cluster tab from the fixture ssh-config (not the real one).
      PI_LAB_TEST_SSH_CONFIG: sshConfigPath,
    },
  })
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("cluster tab imports machines from a fixture ssh-config", async () => {
  const window = await app.firstWindow()

  // Boot gate.
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })

  // Navigate to the Cluster science tab via the sidebar nav.
  const clusterNav = window.locator('[data-testid="science-nav-item"][data-science-tab="cluster"]')
  await expect(clusterNav).toBeVisible({ timeout: 30_000 })
  await clusterNav.click()

  // The tab renders.
  await expect(window.getByTestId("science-cluster")).toBeVisible({ timeout: 30_000 })

  // The `?sshConfigPath` seam imports the fixture's two concrete hosts (the
  // wildcard `Host *` is skipped), so two cards appear.
  const cards = window.getByTestId("machine-card")
  await expect(cards).toHaveCount(2, { timeout: 30_000 })

  // The imported hosts are present, and each card carries the hide toggle.
  await expect(window.locator('[data-testid="machine-card"][data-host="gpu-box"]')).toBeVisible()
  await expect(window.locator('[data-testid="machine-card"][data-host="laptop"]')).toBeVisible()
  await expect(window.getByTestId("toggle-hidden").first()).toBeVisible()

  // Cluster uses the same shared resize primitive, with its own 280px base;
  // all cards remain uniform and the old scalar slider is gone.
  await expect(window.getByTestId("cluster-card-size")).toHaveCount(0)
  await expect(window.getByTestId("cluster-grid")).toHaveAttribute(
    "data-card-grid-base-column",
    "280",
  )
  await expect(window.getByTestId("cluster-grid")).toHaveAttribute("data-card-grid-height", "1")
  const firstItem = window.getByTestId("machine-card-drag").first()
  await expect(firstItem).toHaveAttribute("data-card-span", "1x1")
  await window.getByTestId("card-resize-handle").first().focus()
  await window.keyboard.press("ArrowDown")
  await expect(window.getByTestId("cluster-grid")).toHaveAttribute("data-card-grid-height", "1.1")
  await expect(firstItem).toHaveAttribute("data-card-span", "1x1")
})

test("cluster cards show Slurm node states and ordinary SSH telemetry", async () => {
  const window = await app.firstWindow()
  await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
  await window.locator('[data-testid="science-nav-item"][data-science-tab="cluster"]').click()

  const cluster = window.locator('[data-testid="machine-card"][data-host="gpu-box"]')
  const host = window.locator('[data-testid="machine-card"][data-host="laptop"]')
  await cluster.getByTestId("refresh-machine").click()
  await expect(cluster.getByTestId("slurm-node-states")).toContainText("idle")
  await expect(cluster.getByTestId("slurm-node-states")).toContainText("allocated")
  await expect(cluster.getByTestId("slurm-node-states")).toContainText("down*")
  await expect(cluster.getByTestId("slurm-node-states").getByRole("listitem")).toHaveText([
    "allocated 1",
    "down* 1",
    "idle 1",
  ])
  await expect(cluster.getByTestId("gpu-summary")).toHaveCount(0)

  await writeFile(join(dataDir, "slurm-unavailable"), "")
  await window.getByTestId("refresh-all").click()
  await expect(cluster.getByText("Slurm status unavailable")).toBeVisible()
  await expect(cluster.getByTestId("machine-status")).toHaveAttribute("data-reachable", "true")
  await expect(cluster.getByTestId("slurm-node-states")).toHaveCount(0)

  await expect(host.getByTestId("gpu-row")).toContainText("Fixture GPU")
  await expect(host.getByTestId("slurm-node-states")).toHaveCount(0)
})
