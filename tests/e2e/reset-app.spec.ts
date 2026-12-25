import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TestDialogResponder } from "../../apps/desktop/src/main/runtime/testDialogs"
import { _electron as electron, expect, test } from "./fixtures/playwright"
import { connectServer, processAlive } from "./fixtures/serverClient"
import { stopServerIn } from "./fixtures/stopServer"

const desktop = join(import.meta.dirname, "../../apps/desktop")
const main = join(desktop, "out/main/index.js")
const executablePath = createRequire(join(desktop, "package.json"))("electron") as string

test("Reset PI Lab asks first, starts fresh across a relaunch and leaves project files alone", async () => {
  test.setTimeout(90_000)
  const root = await mkdtemp(join(tmpdir(), "pi-lab-reset-"))
  const data = join(root, "state")
  const project = join(root, "example")
  const worktree = join(data, "worktrees", "sample")
  const nextArgs = join(root, "relaunch.json")
  const launch = (args: string[]) =>
    electron.launch({
      executablePath,
      args,
      env: {
        ...process.env,
        PI_LAB_TEST_RETAIN_SERVER: "1",
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_FIRST_RUN: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: data,
        PI_LAB_TEST_PICK_DIRECTORY: project,
        PI_LAB_SOCKET_PATH: join(data, "daemon.sock"),
      },
    })
  await mkdir(project)
  await mkdir(worktree, { recursive: true })
  await writeFile(join(project, "notes.md"), "Project text")
  await writeFile(join(worktree, "draft.md"), "Unsaved worktree text")
  let app = await launch([main])
  try {
    // Capture Electron's restart arguments so Playwright can attach to the new process.
    await app.evaluate(({ app }, path) => {
      app.relaunch = (options) =>
        process
          .getBuiltinModule("fs")
          .writeFileSync(path, JSON.stringify(options?.args ?? process.argv.slice(1)))
    }, nextArgs)
    const page = await app.firstWindow()
    await expect(page.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
    await page.getByRole("button", { name: "Finish setup" }).click()
    await page.getByTestId("dashboard-add-project").click()
    await page.getByTestId("add-project-folder").click()
    await expect(page.getByTestId("project-item").filter({ hasText: "example" })).toBeVisible()
    await page.getByTestId("nav-settings").click()
    const keepRunning = page.getByTestId("settings-keep-running-after-close")
    await keepRunning.click()
    await expect(keepRunning).toHaveAttribute("aria-checked", "false")
    await page.evaluate(() => localStorage.setItem("pi-lab.example", "enabled"))
    const reset = page
      .getByTestId("settings-section-general")
      .getByRole("button", { name: "Reset PI Lab" })
    await expect(reset).toBeVisible()
    // Restored drafts are usually safe on quit. Reset also replaces local storage.
    const projects = connectServer(data)
    const [registered] = await projects.client.projects.list.query()
    projects.close()
    const storageKey = `pi-lab.projectWorkspace.v2.${registered.id}`
    await page.evaluate((key) => {
      localStorage.setItem(
        key,
        JSON.stringify({
          buffers: [
            {
              relPath: "notes.md",
              content: "draft",
              savedContent: "saved",
              externalChange: false,
              epoch: 0,
              baseline: { mtimeMs: 1, size: 5 },
            },
          ],
          sessions: [],
          active: null,
          activeRelPath: null,
          belowEditorRun: null,
          rightSidebarCollapsed: false,
          rightSidebarActiveId: null,
          pinnedPanels: [],
        }),
      )
    }, storageKey)
    await page.reload()
    await reset.click()
    await expect(page.getByTestId("reset-app-error")).toContainText("Save or close")
    await page.evaluate((key) => {
      localStorage.setItem("pi-lab.projectWorkspace.v2.removed", localStorage.getItem(key) ?? "")
      localStorage.removeItem(key)
    }, storageKey)
    await page.reload()
    await reset.click()
    await expect
      .poll(() =>
        app.evaluate(
          () =>
            (globalThis as { piLabTestDialogs?: TestDialogResponder }).piLabTestDialogs
              ?.records()
              .at(-1)?.response,
        ),
      )
      .toBe(1)
    await expect(keepRunning).toHaveAttribute("aria-checked", "false")
    expect(await page.evaluate(() => localStorage.getItem("pi-lab.example"))).toBe("enabled")
    await app.evaluate(() =>
      (globalThis as { piLabTestDialogs?: TestDialogResponder }).piLabTestDialogs?.answer(
        "Reset PI Lab",
        0,
      ),
    )
    const link = connectServer(data)
    const priorToken = await readFile(join(data, "server-token"), "utf8")
    try {
      const { sessionId } = await link.client.terminal.spawn.mutate({
        command: process.execPath,
        args: ["-e", "setInterval(()=>{},1000)"],
        cwd: project,
        cols: 80,
        rows: 24,
      })
      const live = async () =>
        (await link.client.terminal.list.query()).some((s) => s.id === sessionId && s.alive)
      await reset.click()
      await expect(page.getByTestId("reset-app-error")).toContainText("Close agents")
      expect(await live()).toBe(true)
      await link.client.terminal.kill.mutate({ sessionId })
      await expect.poll(live).toBe(false)
    } finally {
      link.close()
    }
    await Promise.all([app.waitForEvent("close", { timeout: 12_000 }), reset.click()])
    app = await launch(JSON.parse(await readFile(nextArgs, "utf8")))
    const fresh = await app.firstWindow()
    await expect(fresh.getByTestId("first-run-setup")).toBeVisible({ timeout: 30_000 })
    expect(processAlive(link.discovery.pid)).toBe(false)
    expect(await readFile(join(data, "server-token"), "utf8")).not.toBe(priorToken)
    expect(await fresh.evaluate(() => localStorage.getItem("pi-lab.example"))).toBeNull()
    await fresh.getByRole("button", { name: "Finish setup" }).click()
    await expect(fresh.getByTestId("dashboard")).toBeVisible()
    await expect(fresh.getByTestId("project-item")).toHaveCount(0)
    await fresh.getByTestId("nav-settings").click()
    await expect(fresh.getByTestId("settings-keep-running-after-close")).toHaveAttribute(
      "aria-checked",
      "true",
    )
    expect(await readFile(join(project, "notes.md"), "utf8")).toBe("Project text")
    expect(await readFile(join(worktree, "draft.md"), "utf8")).toBe("Unsaved worktree text")
  } finally {
    await app.close().catch(() => undefined)
    await stopServerIn(data)
    await rm(root, { recursive: true, force: true })
  }
})
