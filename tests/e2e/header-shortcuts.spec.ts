import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { _electron as electron, expect, test } from "./fixtures/playwright"

const execFileAsync = promisify(execFile)

test("Project removes its top bar shortcut menu and navigation buttons", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-lab-header-controls-"))
  const repo = join(dir, "project")
  await mkdir(repo, { recursive: true })
  await writeFile(join(repo, "PROJECT.md"), "# Fixture project\n")
  await execFileAsync("git", ["init", "-b", "main", repo])
  await execFileAsync("git", ["-C", repo, "add", "."])
  await execFileAsync("git", [
    "-C",
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "-m",
    "Fixture",
  ])
  const desktop = join(process.cwd(), "apps/desktop")
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: Optional packaged app verification.
  const binary = process.env.PI_LAB_PACKAGED_BINARY
  const app = await electron.launch({
    executablePath: binary ?? createRequire(join(desktop, "package.json"))("electron"),
    args: binary ? [] : [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_DATA_DIR: join(dir, "data"),
      PI_LAB_SOCKET_PATH: join(dir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repo,
    },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await page.getByTestId("project-item").click()
    await expect(page.getByTestId("project-view")).toBeVisible()
    await expect(page.getByTestId("project-view-shortcuts-add")).toHaveCount(0)
    await expect(page.getByTestId("project-view-tasks")).toHaveCount(0)
    await expect(page.getByTestId("project-header-paper")).toHaveCount(0)
    for (const id of ["auto-research", "plan-research", "status", "research-diary"]) {
      await expect(page.getByTestId(`project-view-${id}`)).not.toBeVisible()
    }
    await expect(page.getByTestId("agent-status-control")).toBeVisible()
    await expect(page.getByTestId("central-add-menu")).toBeVisible()
    await expect(page.getByTestId("right-sidebar-new-file")).toBeVisible()

    const actions = page.getByTestId("project-view-actions")
    await actions.click()
    const menu = page.getByRole("group", { name: "More actions" })
    await expect(menu).toBeVisible()
    await menu.screenshot({ path: test.info().outputPath("project-actions.png") })
    await menu.getByRole("button", { name: "Research journal" }).click()
    await expect(menu).toBeHidden()
    await expect(page.getByTestId("research-diary-panel")).toBeVisible()
    await page.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
    await expect(page.getByTestId("tasks-project-select")).toBeVisible()
    await expect(page.getByTestId("tasks-research-diary")).toBeHidden()
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})
