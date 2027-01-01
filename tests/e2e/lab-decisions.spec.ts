import { execFileSync } from "node:child_process"
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { _electron as electron, expect, test } from "./fixtures/playwright"
import { connectServer, installChatHooks } from "./fixtures/serverClient"

const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "../../apps/desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string

/** Two simultaneous Claude Code stand-in requests through the real daemon and PTYs. */
test("Lab decisions open and answer only the selected thread", async () => {
  test.skip(process.platform === "win32", "POSIX fixture")
  test.setTimeout(90000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-decisions-")))
  const project = await mkdtemp(join(dataDir, "sample"))
  execFileSync("git", ["init", "-b", "main", project])
  const fixture = join(dataDir, "stand-in")
  await writeFile(
    fixture,
    `#!/bin/sh\nexec '${process.execPath}' '${join(here, "fixtures/chatStandIn.cjs")}' claude "$@"\n`,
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
  const page = await app.firstWindow()
  await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30000 })
  const server = connectServer(dataDir)
  try {
    const { client } = server
    await installChatHooks(client, dataDir, "claude-code")
    await client.settings.updateAgents.mutate({ executableOverrides: { "claude-code": fixture } })
    await expect(page.getByTestId("project-item")).toHaveCount(1)
    const [row] = await client.projects.list.query()
    if (!row) throw new Error("Missing project")
    const projectId = row.id
    await page.evaluate((id) => {
      localStorage.setItem("pi-lab.sections.showLab", "true")
      localStorage.setItem(
        `pi-lab.lab.project.${id}`,
        JSON.stringify({
          agentId: "claude-code",
          prompt: "Check",
          skills: [],
          memory: "",
          sessionId: null,
        }),
      )
    }, projectId)
    await page.reload()
    await page.locator('[data-science-tab="lab"]:visible').click()
    await page.getByRole("button", { name: "Start orchestrator" }).click()
    // Leave both experiments off. The default orchestrator runs in a terminal.
    const terminal = page.getByTestId("science-lab").getByTestId("terminal")
    await expect(terminal).toContainText("Claude Code stand-in", { timeout: 15000 })
    await expect(page.getByTestId("session-view-chat")).toHaveCount(0)
    const start = async () =>
      (
        await client.sessions.start.mutate({
          projectId,
          agentId: "claude-code",
          origin: "project",
          workspaceMode: "main",
        })
      ).sessionId
    const first = await start()
    const second = await start()
    await new Promise((resolve) => setTimeout(resolve, 1500))
    for (const sessionId of [first, second]) {
      expect(
        (
          await client.chat.send.mutate({
            sessionId,
            messageId: crypto.randomUUID(),
            text: "run tool",
          })
        ).status,
      ).toBe("sent")
    }
    const waiting = async () =>
      (await client.attention.list.query({ experimentsRelPath: "runs.json" })).flatMap((item) =>
        item.detail === "permission" && item.link.to === "agent" ? [item.link.sessionId] : [],
      )
    await expect.poll(waiting).toHaveLength(2)
    const cards = page.getByTestId("lab-decision")
    await expect(cards).toHaveCount(0)
    await page.getByRole("button", { name: "Thread decisions" }).click({ timeout: 5000 })
    await expect(cards).toHaveCount(2, { timeout: 12000 })
    const target = cards.filter({ hasText: second.slice(-6) })
    await expect(target).toContainText("touch build.log")
    await target.getByRole("button", { name: "Open thread" }).click()
    const thread = page.getByTestId("panel-threads")
    await expect(thread.getByRole("heading")).toContainText(second.slice(-6))
    await expect(thread.getByTestId("chat-prompt-card")).toContainText("touch build.log")
    // Typing in the centre must reach the orchestrator while the thread waits on the right.
    await terminal.click()
    await page.keyboard.type("centre only")
    // chatStandIn treats Enter within 400 ms of typing as part of a paste.
    await new Promise((resolve) => setTimeout(resolve, 450))
    await page.keyboard.press("Enter")
    await expect(terminal).toContainText("Echo: centre only")
    await expect(thread).not.toContainText("centre only")
    await target.getByRole("button", { name: "Yes", exact: true }).click()
    await expect(target).toHaveCount(0)
    await expect.poll(waiting).toEqual([first])
    await expect(thread.getByTestId("chat-assistant").last()).toHaveText("Command done", {
      timeout: 10000,
    })
    await expect(cards).toHaveCount(1)
    await expect(cards).toContainText(first.slice(-6))

    // Triage a permission that the terminal still shows, then ask in a structured chat.
    await thread.getByRole("button", { name: "All threads" }).click()
    const needsYou = thread.getByRole("group", { name: "Needs you" })
    const count = page.getByTestId("status-bar-needs-action")
    await expect(needsYou).toContainText(first.slice(-6))
    const item = (await client.attention.list.query({ experimentsRelPath: "runs.json" })).find(
      (entry) => entry.link.to === "agent" && entry.link.sessionId === first,
    )
    if (!item) throw new Error("Missing first permission")
    const ref = { projectId, key: item.key, fingerprint: item.fingerprint }
    await client.attention.snooze.mutate({ ...ref, until: Date.now() + 60_000 })
    await expect(cards).toHaveCount(0, { timeout: 12000 })
    await expect(count).toHaveCount(0)
    await expect(needsYou).toHaveCount(0)

    const executable = join(dataDir, "agy")
    const log = join(dataDir, "sent")
    await writeFile(
      executable,
      `#!/bin/sh\nexec '${process.execPath}' '${join(here, "fixtures/structuredStandIn.cjs")}' '${log}' unused "$@"\n`,
      { mode: 0o755 },
    )
    await client.settings.updateAgents.mutate({
      executableOverrides: { gemini: executable, "claude-code": fixture },
    })
    await client.settings.updateEditor.mutate({ structuredChat: true })
    const { sessionId } = await client.sessions.start.mutate({
      projectId,
      agentId: "gemini",
      origin: "project",
      workspaceMode: "main",
    })
    await client.chat.structuredCommand.mutate({
      sessionId,
      command: { type: "configure", controls: { mode: "plan" } },
    })
    await client.chat.structuredCommand.mutate({
      sessionId,
      command: { type: "send", delivery: "queue", message: { id: "start", text: "Ask" } },
    })
    await expect(cards).toContainText("Is the plot ready?", { timeout: 12000 })
    await expect(count).toHaveText("1 agent needs your attention")
    await expect(needsYou).toContainText(sessionId.slice(-6))
    await cards.getByLabel("Is the plot ready?").fill("Second")
    await cards.getByRole("button", { name: "Send" }).click()
    await expect.poll(() => readFile(log, "utf8")).toBe("Ask\nSecond\n")
    await expect(cards).toHaveCount(0)
    await expect(count).toHaveCount(0, { timeout: 12000 })
    await expect(needsYou).toHaveCount(0)
  } finally {
    server.close()
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
