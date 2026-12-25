import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { DaemonClient } from "../../packages/pty-daemon/src/index"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"

const desktop = fileURLToPath(new URL("../../apps/desktop/", import.meta.url))
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string

test("the Project terminal follows right panel drag and collapse without terminal focus", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-lab-terminal-resize-"))
  const project = join(dataDir, "project")
  const socketPath = join(dataDir, "daemon.sock")
  const daemon = new DaemonClient(socketPath)
  let app: ElectronApplication | undefined
  try {
    await mkdir(project)
    app = await electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out/main/index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: socketPath,
        PI_LAB_TEST_OPEN_PROJECT: project,
      },
    })
    const page = await app.firstWindow()
    await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await page.getByTestId("project-item").click()
    await page.getByTestId("central-add-menu").click()
    await page.getByTestId("central-add-terminal").click()
    const terminal = page.locator('[data-testid="terminal"]:visible')
    const input = terminal.locator(".xterm-helper-textarea")
    await expect(input).toBeAttached({ timeout: 30_000 })
    await daemon.connect()
    const session = (await daemon.list()).find((entry) => entry.alive)
    if (!session) throw new Error("Project shell did not start")
    const columns = async () => (await daemon.screenText(session.id)).cols
    const collapse = page.getByTestId("right-sidebar-collapse")
    await collapse.focus()
    await expect(input).not.toBeFocused()

    const sidebar = page.getByTestId("right-sidebar")
    const screen = terminal.locator(".xterm-screen")
    const width = (locator: typeof screen) => locator.evaluate((element) => element.clientWidth)
    const beforeDrag = await columns()
    const sidebarWidth = await width(sidebar)
    const screenWidth = await width(screen)
    const edge = await page.getByTestId("right-sidebar-edge-drag").boundingBox()
    if (!edge) throw new Error("Right panel resize handle was not visible")
    const x = edge.x + edge.width / 2
    const y = edge.y + edge.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 100, y, { steps: 5 })
    await page.mouse.up()
    await expect.poll(() => width(sidebar)).toBeGreaterThan(sidebarWidth)
    await expect(input).not.toBeFocused()
    await expect.poll(columns).toBeLessThan(beforeDrag)
    await expect.poll(() => width(screen)).toBeLessThan(screenWidth)

    const beforeCollapse = await columns()
    const beforeCollapseWidth = await width(screen)
    await collapse.click()
    await expect(page.getByTestId("right-sidebar-expand")).toBeVisible()
    await expect(input).not.toBeFocused()
    await expect.poll(columns).toBeGreaterThan(beforeCollapse)
    await expect.poll(() => width(screen)).toBeGreaterThan(beforeCollapseWidth)
  } finally {
    daemon.close()
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
