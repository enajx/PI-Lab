import { execFile } from "node:child_process"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"
import { connectServer, installChatHooks } from "./fixtures/serverClient"

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, "..", "..", "apps", "desktop")
const MAIN_ENTRY = join(DESKTOP_DIR, "out", "main", "index.js")
const ELECTRON_PATH = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as string
const execFileAsync = promisify(execFile)

let app: ElectronApplication
let dataDir: string

/** A git repo with the given TODO.md. */
async function repo(dir: string, todo: string[]): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main", dir])
  const run = (args: string[]) => execFileAsync("git", ["-C", dir, ...args])
  await run(["config", "user.email", "test@pi-lab.local"])
  await run(["config", "user.name", "PI Lab Test"])
  await writeFile(join(dir, "TODO.md"), `${todo.join("\n")}\n`)
  await run(["add", "."])
  await run(["commit", "-m", "initial"])
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-lab-e2e-attention-"))
  await repo(join(dataDir, "alpha"), [
    "# TODO",
    "- [ ] Write intro #id/intro #blocked-by/data",
    "- [ ] Collect data #id/data",
    "- [~] Urgent review #status/review #priority/urgent",
    "- [x] Old thing",
  ])
  await repo(join(dataDir, "beta"), ["# TODO", "- [~] Second review #status/review"])
  app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [MAIN_ENTRY],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
      CODEX_HOME: join(dataDir, "codex"),
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: join(dataDir, "alpha"),
    },
  })
  await expect((await app.firstWindow()).getByTestId("app-ready")).toBeVisible({
    timeout: 30_000,
  })
  const server = connectServer(dataDir)
  await server.client.projects.open.mutate({ path: join(dataDir, "beta") })
  server.close()
})

test.afterEach(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test("Action needed highlights the entire row when hovering its title", async () => {
  const page = await app.firstWindow()
  await page.locator('[data-science-tab="attention"]').click()
  const row = page.getByTestId("attention-item").nth(1)
  const title = row.getByTestId("attention-item-open")
  await row.click({ position: { x: 8, y: 12 } })
  await expect(row).toHaveAttribute("data-selected", "true")
  await title.hover()
  await expect(title).toHaveCSS("background-image", "none")
  await expect(row).not.toHaveCSS("background-image", "none")
  await expect(row).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await expect(title).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
})

test("Action needed indicators track untriaged items even outside the inbox", async () => {
  const page = await app.firstWindow()
  const nav = page.locator('[data-science-tab="attention"]')
  const dot = nav.getByTestId("attention-pending")
  const badge = () => app.evaluate(({ app }) => app.getBadgeCount())
  await expect(nav).toHaveAccessibleName("Action needed (3)", { timeout: 15_000 })
  await expect(dot).toBeVisible()
  if (process.platform === "darwin") await expect.poll(badge, { timeout: 15_000 }).toBe(3)
  await page.getByTestId("sidebar-collapse-toggle").click()
  await expect(dot).toBeVisible()
  await nav.click()
  const items = page.getByTestId("attention-item")
  await expect(items).toHaveCount(3)
  const search = page.getByTestId("attention-search")
  await search.fill("no match")
  await expect(items).toHaveCount(0)
  await expect(nav).toHaveAccessibleName("Action needed (3)")
  await search.clear()
  await expect(items).toHaveCount(3)
  for (const action of ["attention-dismiss", "attention-snooze-day", "attention-dismiss"]) {
    const count = await items.count()
    await items.first().hover()
    await items.first().getByTestId(action).click()
    await expect(items).toHaveCount(count - 1)
    if (process.platform === "darwin") await expect.poll(badge).toBe(count - 1)
  }
  await expect(dot).toHaveCount(0)
  await page.getByTestId("attention-triaged-tab").click()
  await items.first().hover()
  await items.first().getByTestId("attention-restore").click()
  await expect(dot).toBeVisible()
  if (process.platform === "darwin") {
    await expect.poll(badge).toBe(1)
    await page.evaluate(() => window.close())
    await expect.poll(() => page.isClosed()).toBe(true)
    await expect.poll(badge).toBe(0)
  }
})

test("Action needed lists every project's items; filter, group, dismiss, snooze and open them", async () => {
  const window = await app.firstWindow()
  const nav = window.locator('[data-testid="science-nav-item"][data-science-tab="attention"]')
  await nav.hover()
  await expect(window.getByTestId("sidebar-feature-help-label")).toHaveText("Action needed")
  await nav.click()
  await expect(window.getByTestId("attention-view")).toBeVisible()
  const attentionHeader = window.getByTestId("attention-view").locator(":scope > header").first()
  const filterRow = window.getByTestId("attention-search").locator("xpath=..").locator("xpath=..")
  await expect(attentionHeader).toHaveClass(/app-drag/)
  await expect(attentionHeader.getByTestId("attention-signals-toggle")).toHaveCount(0)
  await expect(filterRow.getByTestId("attention-signals-toggle")).toBeVisible()

  const items = window.getByTestId("attention-item")
  const item = (title: string) => items.filter({ hasText: title })
  // Grouped by project, most urgent first inside each project.
  await expect(items).toHaveText([/Urgent review/, /Write intro/, /Second review/], {
    timeout: 30_000,
  })
  await expect(window.getByTestId("attention-group").locator("h2")).toHaveText(["alpha2", "beta1"])
  await expect(item("Urgent review")).toHaveAttribute("data-kind", "task-review")
  await expect(item("Write intro")).toContainText("Blocked by data")
  await expect(window.getByTestId("attention-inbox-tab")).toContainText("3")

  // Only some projects.
  await window.getByTestId("attention-project-filter").click()
  await window.getByRole("menu").getByText("beta").click()
  await expect(items).toHaveText([/Second review/])
  await expect(window.getByTestId("attention-project-filter")).toHaveText("1 projects")
  await window.getByText("Show every project").click()
  await window.keyboard.press("Escape")
  await expect(items).toHaveCount(3)

  // Group by kind.
  await window.getByTestId("attention-grouping").selectOption("kind")
  await expect(window.getByTestId("attention-group").locator("h2")).toHaveText([
    "Waiting for your review2",
    "Blocked1",
  ])
  await window.getByTestId("attention-grouping").selectOption("project")

  // Dismiss, then bring it back from Dismissed and snoozed.
  await item("Second review").hover()
  await item("Second review").getByTestId("attention-dismiss").click()
  await expect(item("Second review")).toHaveCount(0)
  await window.getByTestId("attention-triaged-tab").click()
  await expect(items).toHaveText([/Second review/])
  await item("Second review").hover()
  await item("Second review").getByTestId("attention-restore").click()
  await expect(items).toHaveCount(0)
  await window.getByTestId("attention-inbox-tab").click()
  await expect(items).toHaveCount(3)

  // Keyboard: select a row, s snoozes it for a day.
  await item("Write intro").click({ position: { x: 4, y: 4 } })
  await window.keyboard.press("s")
  await expect(item("Write intro")).toHaveCount(0)
  await expect(window.getByTestId("attention-triaged-tab")).toContainText("1")

  // Opening a task item shows its project in Tasks.
  await item("Urgent review").getByTestId("attention-item-open").click()
  await expect(window.getByTestId("science-tasks")).toBeVisible({ timeout: 30_000 })
  await expect(window).toHaveURL(/projectId=/)
})

test("Decisions follows the filtered inbox and advances after keyboard and mouse answers", async () => {
  const page = await app.firstWindow()
  const previous = page.getByTestId("dashboard")
  await expect(previous).toBeVisible()
  await page.keyboard.press("Tab")
  const decision = page.getByTestId("decision")
  await expect(decision).toContainText("Urgent review")
  await expect(decision).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(decision).toContainText("Write intro")
  await page.keyboard.press("2")
  await expect(decision).toContainText("Second review")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(decision).toContainText("Urgent review")
  await decision.getByRole("button", { name: /Dismiss/ }).click()
  await expect(page.getByTestId("attention-triaged-tab")).toContainText("3")
  await expect(decision).toHaveCount(0)
  await page.keyboard.press("Shift+Tab")
  await expect(previous).toBeVisible()
  await page.locator('[data-science-tab="attention"]').click()
  await page.getByTestId("attention-triaged-tab").click()
  await expect(page.getByTestId("attention-item")).toHaveCount(3)
})

test("Next decision can be rebound in Settings and respects Action needed search", async () => {
  const page = await app.firstWindow()
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-shortcuts").click()
  await page.getByTestId("shortcut-next-decision-rebind").click()
  await page.keyboard.press("n")
  await expect(page.getByTestId("shortcut-next-decision")).toHaveText("N")
  await page.getByTestId("settings-back").click()
  await page.locator('[data-testid="science-nav-item"][data-science-tab="attention"]').click()
  await page.getByTestId("attention-search").fill("review")
  await page.getByTestId("attention-inbox-tab").click()
  await page.keyboard.press("Tab")
  const decision = page.getByTestId("decision")
  await expect(decision).toContainText("Urgent review")
  await page.keyboard.press("n")
  await expect(decision).toContainText("Second review")
  await page.keyboard.press("n")
  await expect(decision).toContainText("Urgent review")
  await page.keyboard.press("Shift+Tab")
  await expect(page.getByTestId("attention-item")).toHaveCount(2)
})

test("Decisions sends numbered, arrow and mouse answers to the Claude terminal stand-in", async () => {
  test.skip(process.platform === "win32", "POSIX stand-in launcher")
  test.setTimeout(90000)
  const page = await app.firstWindow()
  const executable = join(dataDir, "stand-in")
  await writeFile(
    executable,
    `#!/bin/sh\nexec '${process.execPath}' '${join(HERE, "fixtures", "chatStandIn.cjs")}' claude "$@"\n`,
  )
  await chmod(executable, 0o755)
  const server = connectServer(dataDir)
  await installChatHooks(server.client, dataDir, "claude-code")
  await server.client.settings.updateAgents.mutate({
    executableOverrides: { "claude-code": executable },
  })
  server.close()
  await page.evaluate(() => localStorage.setItem("pi-lab.terminalChat", "true"))
  await page.getByTestId("project-item").filter({ hasText: "alpha" }).click()
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-agent").click()
  const chooser = page.getByTestId("new-agent-dialog")
  await chooser.getByLabel("Claude Code").locator("..").click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  // The banner can scroll out of view when the terminal resizes. Wait for the idle prompt.
  await expect(page.locator('[data-testid="terminal"]:visible')).toContainText(/─+\s*❯\s*─+/, {
    timeout: 20000,
  })
  await page.getByTestId("session-view-chat").click()
  const decision = page.getByTestId("decision")
  for (const method of ["number", "arrows", "mouse"]) {
    const input = page.getByTestId("chat-input")
    await input.fill("run tool")
    await input.press("Enter")
    await expect(page.getByTestId("chat-prompt-card")).toContainText("Allow Bash?")
    await page.getByTestId("chat-state").click()
    await page.keyboard.press("Tab")
    await expect(decision).toContainText("Urgent review")
    await expect(page.getByTestId("attention-inbox-tab")).toContainText("4", { timeout: 12000 })
    await page.keyboard.press("Tab")
    if ((await decision.textContent())?.includes("Write intro")) await page.keyboard.press("Tab")
    await expect(decision).toContainText("touch build.log")
    await expect(decision.getByRole("button").first()).toContainText("Yes")
    await expect(decision.getByRole("button", { name: /Dismiss/ })).toBeVisible()
    await expect(decision.getByRole("button", { name: /Snooze until tomorrow/ })).toBeVisible()
    if (method === "number") await page.keyboard.press("1")
    else if (method === "arrows") {
      await page.keyboard.press("ArrowUp")
      await page.keyboard.press("Enter")
    } else await decision.getByRole("button").first().click()
    await expect(decision).toContainText(/Write intro|Second review/)
    await page.keyboard.press("Shift+Tab")
    await expect(page.getByTestId("chat-assistant").last()).toHaveText(
      method === "arrows" ? "Command not run" : "Command done",
      { timeout: 10000 },
    )
  }
})

test("Decisions keeps the current item when an earlier project arrives on refresh", async () => {
  const page = await app.firstWindow()
  await page.keyboard.press("Tab")
  const decision = page.getByTestId("decision")
  await expect(decision).toContainText("Urgent review")
  const path = join(dataDir, "aardvark")
  await repo(path, ["# TODO", "- [~] New review #status/review"])
  const server = connectServer(dataDir)
  await server.client.projects.open.mutate({ path })
  server.close()
  await expect(page.getByTestId("attention-inbox-tab")).toContainText("4", { timeout: 12000 })
  await expect(decision).toContainText("Urgent review")
  await page.keyboard.press("Tab")
  await expect(decision).toContainText("Write intro")
})

test("The inbox, footer and Lab agree on plan and plain text requests until answered", async () => {
  test.skip(process.platform === "win32", "POSIX stand-in launcher")
  test.setTimeout(90000)
  const page = await app.firstWindow()
  const executable = join(dataDir, "stand-in")
  await writeFile(
    executable,
    `#!/bin/sh\nexec '${process.execPath}' '${join(HERE, "fixtures", "chatStandIn.cjs")}' codex "$@"\n`,
  )
  await chmod(executable, 0o755)
  const server = connectServer(dataDir)
  await installChatHooks(server.client, dataDir, "codex")
  await server.client.settings.updateAgents.mutate({ executableOverrides: { codex: executable } })
  server.close()
  await page.evaluate(() => localStorage.setItem("pi-lab.terminalChat", "true"))
  const project = page.getByTestId("project-item").filter({ hasText: "alpha" })
  await project.click()
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-agent").click()
  const chooser = page.getByTestId("new-agent-dialog")
  await chooser.getByLabel("Codex").locator("..").click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(page.locator('[data-testid="terminal"]:visible')).toContainText("Codex stand-in", {
    timeout: 20000,
  })
  await page.getByTestId("session-view-chat").click()
  const input = page.getByTestId("chat-input")
  const send = async (message: string) => {
    await input.fill(message)
    await input.press("Enter")
  }
  const check = async (detail: string | null) => {
    await page.locator('[data-science-tab="attention"]').click()
    const requests = page.locator('[data-testid="attention-item"][data-kind="agent-waiting"]')
    await expect(page.getByTestId("attention-inbox-tab")).toContainText(detail ? "4" : "3", {
      timeout: 12000,
    })
    if (detail) await expect(requests).toContainText(detail)
    else await expect(requests).toHaveCount(0)
    const count = page.getByTestId("status-bar-needs-action")
    if (detail) await expect(count).toContainText("1 agent needs your attention")
    else await expect(count).toHaveCount(0)
    await page.getByTestId("nav-dashboard").click()
    await expect(page.getByTestId("project-card").filter({ hasText: "alpha" })).toHaveAttribute(
      "data-state",
      detail ? "attention" : "idle",
    )
    await project.click()
  }
  await send("make a plan")
  const card = page.getByTestId("chat-prompt-card")
  await expect(card).toContainText("Plan")
  await check("Waits for your permission")
  await card.getByRole("button", { name: "Yes, implement this plan", exact: true }).click()
  await expect(page.getByTestId("chat-assistant").last()).toHaveText("Plan approved")
  await check(null)
  await send("ask me")
  await expect(page.getByTestId("chat-assistant").last()).toHaveText("Is the plot ready?")
  await check("Asks you a question")
  await send("yes")
  await expect(page.getByTestId("chat-assistant").last()).toHaveText("Echo: yes")
  await check(null)
})
