import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { _electron as electron, expect, test } from "./fixtures/playwright"
import { connectServer, installChatHooks } from "./fixtures/serverClient"

const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "../../apps/desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string

/** Real desktop app, daemon and chat with an isolated Claude Code stand-in. */
test("Lab manager opts in to Threads and routes replies to the selected project session", async () => {
  await checkThreads(true)
})

test("Lab manager keeps the default terminal usable while messaging a thread", async () => {
  await checkThreads(false)
})

async function checkThreads(wrapper: boolean): Promise<void> {
  test.skip(process.platform === "win32", "POSIX fixture")
  test.setTimeout(90000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-lab-")))
  const project = join(dataDir, "sample")
  await promisify(execFile)("git", ["init", "-b", "main", project])
  const fixture = join(dataDir, "stand-in")
  const log = join(dataDir, "args")
  await writeFile(log, "")
  await writeFile(
    fixture,
    `#!/bin/sh
printf '%s\\n' "$@" >> '${log}'
exec '${process.execPath}' '${join(here, "fixtures/chatStandIn.cjs")}' claude "$@"
`,
  )
  await chmod(fixture, 0o755)
  const app = await electron.launch({
    executablePath: electronPath,
    args: [join(desktop, "out/main/index.js")],
    env: {
      ...process.env,
      PI_LAB_TEST_MODE: "1",
      PI_LAB_TEST_HIDE_WINDOWS: "1",
      PI_LAB_DATA_DIR: dataDir,
      PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
      PI_LAB_TEST_OPEN_PROJECT: project,
      CLAUDE_CONFIG_DIR: join(dataDir, "claude"),
    },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30000 })
    const server = connectServer(dataDir)
    await installChatHooks(server.client, dataDir, "claude-code")
    await server.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": fixture },
    })
    await expect(page.getByTestId("project-item")).toHaveCount(1)
    const [current] = await server.client.projects.list.query()
    if (!current) throw Error("Missing fixture project")
    const worker = await server.client.sessions.start.mutate({
      projectId: current.id,
      agentId: "claude-code",
      model: "sonnet",
      origin: "project",
      workspaceMode: "main",
    })
    server.close()
    if (wrapper) await page.evaluate(() => localStorage.setItem("pi-lab.terminalChat", "true"))
    await page.reload()
    await expect(page.getByTestId("project-item")).toHaveCount(1)
    await page.getByTestId("project-item").filter({ hasText: "sample" }).click()
    await page.getByTestId("right-sidebar-pin").click()
    await page.getByTestId("pin-menu-tab-threads").click({ timeout: 5000 })
    await page.keyboard.press("Escape")
    await page.getByTestId("panel-tab-threads").click({ timeout: 5000 })
    await expect(page.getByTestId("panel-threads")).toContainText(worker.sessionId.slice(-6))
    await expect.poll(() => readFile(log, "utf8")).toContain("--session-id")
    const args = (await readFile(log, "utf8")).split("\n")
    const conversationId = args[args.indexOf("--session-id") + 1]
    if (!conversationId) throw Error("Missing conversation ID")
    const children = join(dataDir, "claude", "projects", "example", conversationId, "subagents")
    await mkdir(children, { recursive: true })
    await writeFile(
      join(children, "agent-blue.meta.json"),
      JSON.stringify({ description: "Blue", model: "fixture-child", spawnDepth: 1 }),
    )
    await writeFile(
      join(children, "agent-green.meta.json"),
      JSON.stringify({ description: "Green", parentAgentId: "blue", spawnDepth: 2 }),
    )
    await writeFile(
      join(children, "agent-blue.jsonl"),
      `${JSON.stringify({
        type: "assistant",
        isSidechain: true,
        message: { content: [{ type: "text", text: "Blue reply" }] },
      })}\n`,
    )
    const lab = page.locator('[data-science-tab="lab"]:visible')
    await expect(lab).toHaveCount(0)
    await page.getByTestId("nav-settings").click()
    await page.getByTestId("settings-nav-sections").click()
    await page.getByTestId("settings-show-lab-section").click({ timeout: 5000 })
    await page.getByTestId("settings-back").click()
    await lab.click()
    const panel = page.getByTestId("science-lab").getByTestId("panel-threads")

    await page.getByLabel("Orchestrator agent").selectOption("claude-code")
    await page.getByLabel("Orchestrator prompt").fill("Check assumptions")
    await page.getByRole("button", { name: "Next", exact: true }).click()
    await page.getByRole("button", { name: "Save setup" }).click()
    expect(await readFile(log, "utf8")).not.toContain("Check assumptions")
    await page.getByRole("button", { name: "Start orchestrator" }).click()
    const chat = page
      .getByTestId("science-lab")
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Orchestrator", exact: true }) })
    if (wrapper) {
      const input = page.getByTestId("chat-input")
      await expect(input).toBeVisible({ timeout: 15000 })
      await input.fill("check this project")
      await input.press("Enter")
    } else {
      await expect(chat).toContainText("❯", { timeout: 15000 })
      await chat.locator(".xterm-helper-textarea").focus()
      await page.keyboard.type("check this project", { delay: 25 })
      await page.waitForTimeout(600) // The stand-in treats an immediate Enter as pasted text.
      await page.keyboard.press("Enter")
    }
    await expect(chat).toContainText("Echo: check this project", { timeout: 15000 })
    await expect(
      page.getByTestId("science-lab").locator("section").getByTestId("thread-model"),
    ).toBeVisible()

    await page.getByTestId("lab-threads").click()
    await panel.getByRole("button", { name: new RegExp(worker.sessionId.slice(-6)) }).click()
    await expect(panel.getByTestId("thread-model")).toContainText("sonnet")
    await panel.getByTestId("chat-input").fill("only worker")
    await panel.getByTestId("chat-input").press("Enter")
    await expect(panel).toContainText("Echo: only worker")
    await expect(chat).not.toContainText("only worker")
    await panel.getByRole("button", { name: "All threads" }).click()
    await expect(panel.getByRole("button", { name: /Blue/ })).toBeVisible()
    await expect(panel.getByRole("button", { name: /Green/ })).toHaveCount(0)
    await panel.getByLabel("Show deeper levels").check()
    await expect(panel.getByRole("button", { name: /Green/ })).toBeVisible()
    await panel.getByRole("button", { name: /Blue/ }).click()
    await expect(panel).toContainText("Blue reply")
    await expect(panel.getByTestId("thread-model")).toContainText("fixture-child")
    await panel.getByLabel("Message to relay").fill("relay test")
    await panel.getByRole("button", { name: "Ask parent to relay" }).click()
    await expect(panel).toContainText("Relay requested")
    await panel.getByRole("button", { name: "All threads" }).click()
    await panel.getByRole("button", { name: new RegExp(worker.sessionId.slice(-6)) }).click()
    await expect(panel).toContainText("relay test")
    await expect(chat).not.toContainText("relay test")
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
}
