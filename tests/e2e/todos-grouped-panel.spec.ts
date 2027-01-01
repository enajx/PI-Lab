import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { _electron as electron, expect, type Locator, test } from "./fixtures/playwright"
import { connectServer, installChatHooks } from "./fixtures/serverClient"

const execFileAsync = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
const chatStandIn = join(here, "fixtures", "chatStandIn.cjs")
/** Screenshots for the user, when the run is given a folder for them. */
const shots = process.env.PI_LAB_TEST_SCREENSHOTS

/**
 * The project view's TODOs panel, grouped view: tasks grouped by status and by
 * worktree, with an agent session started for one task in a new worktree. Real
 * built app (hidden windows, own data folder, daemon socket and Claude config
 * folder in a temp folder). Claude Code's executable is pinned to the chat
 * stand-in (fixtures/chatStandIn.cjs), whose turns end through the real Stop
 * hook. No real agent starts and no API key is used.
 */

/** Each group of the panel as [header text, row titles]. */
async function groups(panel: Locator): Promise<Array<[string, string[]]>> {
  const result: Array<[string, string[]]> = []
  for (const group of await panel.getByTestId("todo-group").all()) {
    result.push([
      (await group.getByTestId("todo-group-header").textContent()) ?? "",
      await group.getByTestId("todo-row-title").allTextContents(),
    ])
  }
  return result
}

test("TODOs panel: grouped by status and by worktree, with an agent waiting in a worktree", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(180_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-tg-")))
  const repoDir = join(dataDir, "repo")
  const standIn = join(dataDir, "stand-in")
  await execFileAsync("git", ["init", "-b", "main", repoDir])
  await writeFile(
    join(repoDir, "TODO.md"),
    [
      "# TODO",
      "",
      "- [ ] Train model #id/train1",
      "- [~] Clean data",
      "- [ ] Write notes",
      "- [x] Old step",
      "",
    ].join("\n"),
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
    ["#!/bin/sh", `exec '${process.execPath}' '${chatStandIn}' claude "$@"`, ""].join("\n"),
  )
  await chmod(standIn, 0o755)
  const app = await electron.launch({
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
  try {
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    await expect(window.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
    if (shots) await mkdir(shots, { recursive: true })

    // An agent on "Train model" in a new worktree; with no review its finished turn waits for input.
    const server = connectServer(dataDir)
    await installChatHooks(server.client, dataDir, "claude-code")
    await server.client.settings.updateAgents.mutate({
      executableOverrides: { "claude-code": standIn },
      defaultAgentId: "claude-code",
    })
    await server.client.settings.updateEditor.mutate({ reviewApprover: "none" })
    const [project] = await server.client.projects.list.query()
    const projectId = project?.id ?? ""
    const started = await server.client.sessions.start.mutate({
      projectId,
      agentId: "claude-code",
      origin: "tasks",
      workspaceMode: "worktree",
      task: { relPath: "TODO.md", id: "train1" },
    })
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    const sent = await server.client.chat.send.mutate({
      sessionId: started.sessionId,
      messageId: `e2e-${Date.now()}`,
      text: "hello",
    })
    expect(sent.status).toBe("sent")
    await expect
      .poll(async () => (await server.client.sessions.taskSessions.query())[0]?.state, {
        timeout: 30_000,
      })
      .toBe("waiting")
    const workspaces = await server.client.workspaces.list.query({ projectId })
    server.close()
    const branch = workspaces.find((entry) => entry.id === started.workspaceId)?.branch ?? ""
    expect(branch).not.toBe("")

    // Project view > TODOs: the Markdown first, then the grouped view.
    await window.getByTestId("project-item").click()
    await window.getByTestId("panel-tab-todos").click()
    const panel = window.getByTestId("panel-todos")
    await expect(panel).toContainText("Train model")
    await window.getByRole("button", { name: "Grouped view" }).click()
    await expect
      .poll(() => groups(panel), { timeout: 30_000 })
      .toEqual([
        ["Waiting for input1", ["Train model"]],
        ["Working1", ["Clean data"]],
        ["In review0", []],
        ["To do1", ["Write notes"]],
        ["Done1", ["Old step"]],
      ])
    const waiting = panel.getByTestId("todo-row").filter({ hasText: "Train model" })
    await expect(waiting.getByTestId("todo-row-meta")).toHaveText(`${branch} · Claude Code`)
    await expect(waiting.getByTestId("todo-row-time")).toHaveText(/just now|seconds? ago/)
    await expect(waiting.getByTestId("todo-row-attention")).toBeVisible()
    if (shots) await window.screenshot({ path: join(shots, "todos-grouped-status.png") })

    // Group by worktree: the agent's worktree, then the tasks with no agent session.
    await window.getByRole("button", { name: "Group by worktree" }).click()
    await expect
      .poll(() => groups(panel), { timeout: 30_000 })
      .toEqual([
        [`repo${branch}1`, ["Train model"]],
        ["No agent session3", ["Clean data", "Write notes", "Old step"]],
      ])
    if (shots) await window.screenshot({ path: join(shots, "todos-grouped-worktree.png") })
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
