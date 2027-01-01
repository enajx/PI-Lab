import { execFile } from "node:child_process"
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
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

const execFileAsync = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
const standInScript = join(here, "fixtures", "chatStandIn.cjs")
/** A valid 1x1 PNG, the agent's figure. */
const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

/**
 * Review of an agent's work on a TODO item. Real built app (hidden windows,
 * own data folder, daemon socket and Claude config folder in a temp folder).
 * Claude Code's executable is pinned in Settings to the chat stand-in
 * (fixtures/chatStandIn.cjs), which writes a Claude transcript and runs the
 * hook command PI Lab passes at launch, so its turns end through the real
 * Stop hook. No real agent starts and no API key is used.
 */
test("An agent's finished turn puts its task in review; the review shows its work, sends it back and approves it", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-tr-")))
  const repoDir = join(dataDir, "repo")
  const standIn = join(dataDir, "stand-in")
  const todo = join(repoDir, "TODO.md")
  let app: ElectronApplication | null = null
  try {
    await execFileAsync("git", ["init", "-b", "main", repoDir])
    await writeFile(join(repoDir, "notes.md"), "# Notes\n")
    await writeFile(
      todo,
      ["# TODO", "", "## Implementation", "", "- [ ] Plot the loss curves #rq/RQ1", ""].join("\n"),
    )
    await writeFile(
      join(repoDir, "RESEARCH.md"),
      "# Research\n\n### RQ1 · Warmup\n\nDoes a longer warmup help small models?\n",
    )
    await execFileAsync("git", ["-C", repoDir, "add", "."])
    await execFileAsync("git", [
      "-C",
      repoDir,
      "-c",
      "user.name=PI Lab Test",
      "-c",
      "user.email=test@pi-lab.local",
      "commit",
      "-m",
      "fixture",
    ])
    await writeFile(
      standIn,
      `#!/bin/sh\nexec '${process.execPath}' '${standInScript}' claude "$@"\n`,
    )
    await chmod(standIn, 0o755)

    app = await electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
        PI_LAB_TEST_OPEN_PROJECT: repoDir,
        CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
      },
    })
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    const pinned = connectServer(dataDir)
    await installChatHooks(pinned.client, dataDir, "claude-code")
    await pinned.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": standIn },
    })
    pinned.close()

    // Settings > Review: you approve agent work by default.
    await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
    await window.getByTestId("nav-settings").click()
    await window.getByTestId("settings-nav-review").click()
    const approver = window.getByLabel("Who approves agent work")
    await expect(approver).toHaveValue("user")
    await expect(approver.locator("option")).toHaveText([
      "You",
      "The agent that did the work",
      "Another agent",
      "No one (no review)",
    ])
    await window.getByTestId("settings-back").click()
    await window.evaluate(() => localStorage.setItem("pi-lab.terminalChat", "true"))
    await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
    await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
    await expect(window.getByTestId("tasks-heading-board")).toBeVisible({ timeout: 30_000 })

    // Start the agent on the task from its card; its session opens in Project view.
    const frame = window
      .locator('[data-testid^="task-card-frame-"]')
      .filter({ hasText: "Plot the loss curves" })
    await frame.hover()
    await frame.getByRole("button", { name: "Assign to agent" }).click()
    await window.getByLabel("Agent to start").selectOption({ label: "Claude Code" })
    // Model and effort for this launch, from the agent's effort list in Settings.
    await window.getByLabel("Model", { exact: true }).selectOption({ label: "Custom" })
    await window.getByLabel("Custom", { exact: true }).fill("test-model")
    const effort = window.getByLabel("Reasoning effort")
    await expect(effort.locator("option")).toHaveText([
      "Settings default",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultracode",
    ])
    await effort.selectOption("high")
    await window.getByLabel("Main checkout").check()
    await window.getByRole("button", { name: "Start" }).click()
    const central = window.locator('[data-testid="central-session"]:visible')
    await expect(central.getByTestId("terminal")).toContainText("Claude Code stand-in", {
      timeout: 30_000,
    })
    // The stand-in was started with them.
    const processes = (await execFileAsync("ps", ["-ax", "-o", "command"])).stdout
    const launched = processes.split("\n").find((line) => line.includes(standInScript)) ?? ""
    expect(launched).toContain("--model test-model")
    expect(launched).toContain("--effort high")
    // The choices are remembered for Claude Code: the TODO view's Assign to agent menu shows them.
    const tasksNav = window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]')
    await central.getByRole("button", { name: "Show task in Tasks" }).click()
    const viewAgent = window
      .getByTestId("todo-view")
      .getByRole("button", { name: "Assign to agent" })
    await viewAgent.click()
    await window.getByLabel("Agent to start").selectOption({ label: "Claude Code" })
    await expect(window.getByLabel("Model", { exact: true })).toHaveValue("test-model")
    await expect(window.getByLabel("Reasoning effort")).toHaveValue("high")
    await viewAgent.click()
    await expect(window.getByLabel("Reasoning effort")).toBeHidden()

    await frame.getByTestId("task-agent-running").click()

    // A turn that ends with the agent asking a question is not finished work.
    await central.getByTestId("session-view-chat").click()
    const input = central.getByTestId("chat-input")
    await input.fill("Should I use a log scale?")
    await input.press("Enter")
    await expect(central.getByTestId("chat-assistant").last()).toHaveText(
      "Echo: Should I use a log scale?",
      { timeout: 30_000 },
    )
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    expect(await readFile(todo, "utf8")).toMatch(
      /- \[~\] Plot the loss curves #id\/\w+ #status\/wip #rq\/RQ1\n/,
    )

    // The agent's work: a figure, then a turn that ends with its Stop hook.
    await writeFile(join(repoDir, "loss.png"), Buffer.from(ONE_PIXEL_PNG, "base64"))
    await writeFile(join(repoDir, "loss.html"), "<h1>Loss curves page</h1>")
    await input.fill("hello")
    await input.press("Enter")
    await expect(central.getByTestId("chat-assistant").last()).toHaveText(
      "Hello from the stand-in",
      { timeout: 30_000 },
    )
    await expect
      .poll(async () => readFile(todo, "utf8"), { timeout: 30_000 })
      .toMatch(/- \[~\] Plot the loss curves #id\/\w+ #status\/review #rq\/RQ1\n/)

    // On the board the card waits for review; its Review button opens the review.
    await tasksNav.click()
    await expect(frame.getByTestId("task-review-badge")).toHaveText("Waiting for review", {
      timeout: 30_000,
    })
    await frame.getByRole("button", { name: "Review", exact: true }).click()
    const review = window.getByTestId("task-review")
    await expect(review.getByTestId("review-summary")).toHaveText("Hello from the stand-in", {
      timeout: 30_000,
    })
    await expect(review.getByTestId("review-files")).toContainText("loss.png")
    await expect(review.getByTestId("review-artefacts")).toContainText("loss.png")
    await expect(review.getByTestId("review-research")).toContainText(
      "Does a longer warmup help small models?",
    )
    // Artefacts: an image shows as a thumbnail; an HTML page opens in a project view tab.
    await expect(
      review.getByTestId("review-artefacts").getByRole("img", { name: "loss.png" }),
    ).toBeVisible({ timeout: 30_000 })
    await review.getByRole("button", { name: "Open loss.html" }).click()
    await expect(window.getByTestId("science-tasks")).toBeHidden({ timeout: 30_000 })
    await expect(
      window.getByTestId("central-tab-select").filter({ hasText: "loss.html" }),
    ).toBeVisible({ timeout: 30_000 })
    await window.locator('[data-testid="science-nav-item"][data-science-tab="tasks"]').click()
    await frame.getByRole("button", { name: "Review", exact: true }).click()

    // Send back with a note: WIP, sent back, the note in the details and sent to the agent.
    await review.getByLabel("Review note").fill("Add a log scale")
    await expect(review.getByLabel("Send the note to the agent session")).toBeChecked()
    await review.getByRole("button", { name: "Send back" }).click()
    await expect(review).toBeHidden({ timeout: 30_000 })
    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
    // The note is in the details and the task is marked sent back. The agent got the
    // note (the stand-in starts a turn only on input) and answers it: when that turn
    // ends, the task waits for review again.
    await expect
      .poll(async () => readFile(todo, "utf8"), { timeout: 30_000 })
      .toMatch(
        new RegExp(
          `- \\[~\\] Plot the loss curves #id/\\w+ #status/review #rq/RQ1 #review/changes\n  Review \\(${today}\\): Add a log scale\n`,
        ),
      )

    // Approve: done and approved.
    await frame.getByRole("button", { name: "Review", exact: true }).click()
    await window.getByTestId("task-review").getByRole("button", { name: "Approve" }).click()
    await expect
      .poll(async () => readFile(todo, "utf8"), { timeout: 30_000 })
      .toMatch(/- \[x\] Plot the loss curves #id\/\w+ #status\/done #rq\/RQ1 #review\/approved\n/)
  } finally {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
