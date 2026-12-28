import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { _electron as electron, expect, test } from "./fixtures/playwright"

const execFileAsync = promisify(execFile)

test("Project Skills and Routines menus separate launches from navigation", async () => {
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
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_TEST_AGENT_ID: "test-echo",
      PI_LAB_TEST_SKILLS_HOME: join(dir, "home"),
      PI_LAB_DATA_DIR: join(dir, "data"),
      PI_LAB_SOCKET_PATH: join(dir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: repo,
    },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId("project-item")).toBeVisible()
    await execFileAsync("/usr/bin/sqlite3", [
      join(dir, "data", "local.db"),
      `UPDATE projects SET agent_config='{"agentId":"test-echo"}'`,
    ])
    await page.getByTestId("project-item").click()
    await expect(page.getByTestId("project-view")).toBeVisible()
    await expect(page.getByTestId("project-view-shortcuts-add")).not.toBeVisible()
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
    const menu = page.getByRole("group", { name: "Skills" })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole("button").first()).toHaveAccessibleName(/^Project status/)
    await expect(menu.getByRole("button", { name: "Research journal", exact: true })).toHaveCount(0)
    await expect(menu.getByRole("button").last()).toHaveAccessibleName(/Add skill shortcut/)
    const journal = menu.getByRole("button", { name: "Update research journal" })
    await expect(journal).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
    await expect(page.getByTestId("project-view")).toBeVisible()
    const routines = page.getByTestId("project-view-routines")
    await routines.click()
    await expect(page.getByRole("group", { name: "Routines" })).toBeVisible()
    await expect(menu).toBeHidden()
    await page.keyboard.press("Escape")
    await expect(routines).toHaveAttribute("aria-expanded", "false")
    await actions.click()
    await journal.click()
    await expect(menu).toBeHidden()
    await expect(page.getByTestId("terminal")).toContainText("AGENT-UI-OK", { timeout: 15000 })
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})
