import { execFile } from "node:child_process"
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { _electron as electron, expect, test } from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "../../apps/desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string

/** Real desktop app, daemon and chat with an isolated Codex stand-in. */
test("Threads sends directly only to an eligible Codex child", async () => {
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
exec '${process.execPath}' '${join(here, "fixtures/directCodex.cjs")}' '${dataDir}' "$@"
`,
  )
  await chmod(fixture, 0o755)
  const state = join(dataDir, "state")
  await writeFile(state, "idle")
  const db = new DatabaseSync(join(dataDir, "state_5.sqlite"))
  db.exec(`CREATE TABLE threads (id TEXT,agent_nickname TEXT,model TEXT,rollout_path TEXT);
 CREATE TABLE thread_spawn_edges (parent_thread_id TEXT,child_thread_id TEXT,status TEXT);
 INSERT INTO thread_spawn_edges VALUES ('root','blue','open')`)
  db.prepare("INSERT INTO threads VALUES ('blue','Blue','demo',?)").run(join(dataDir, "reply"))
  db.close()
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
      CODEX_HOME: dataDir,
      CLAUDE_CONFIG_DIR: join(dataDir, "claude"),
    },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30000 })
    const server = connectServer(dataDir)
    await server.client.settings.updateEditor.mutate({ structuredChat: true })
    await server.client.settings.updateAgents.mutate({
      executableOverrides: { codex: fixture },
    })
    await expect(page.getByTestId("project-item")).toHaveCount(1)
    const [current] = await server.client.projects.list.query()
    if (!current) throw Error("Missing fixture project")
    const worker = await server.client.sessions.start.mutate({
      projectId: current.id,
      agentId: "codex",
      origin: "project",
      workspaceMode: "main",
    })

    await page.reload()
    await expect(page.getByTestId("project-item")).toHaveCount(1)
    await page.getByTestId("project-item").filter({ hasText: "sample" }).click()
    await page.getByTestId("right-sidebar-pin").click()
    await page.getByTestId("pin-menu-tab-threads").click({ timeout: 5000 })
    await page.keyboard.press("Escape")
    await page.getByTestId("panel-tab-threads").click({ timeout: 5000 })
    const panel = page.getByTestId("panel-threads")
    await panel.getByRole("button", { name: /Blue/ }).click({ timeout: 10000 })
    const draft = panel.getByRole("textbox")
    const send = panel.getByRole("button", { name: "Send directly" })
    await draft.fill("unique")
    await send.click({ timeout: 5000 })
    await expect(panel).toContainText("Echo: unique")
    await writeFile(state, "active")
    await draft.fill("next")
    await send.click()
    await expect(panel).toContainText("Echo: next")
    await expect(panel).toContainText("Saved history")
    await draft.fill("ask")
    await send.click()
    const approval = panel.getByTestId("chat-prompt-card")
    await expect(approval).toContainText("inspect blue")
    await expect(panel).not.toContainText("inspect red")
    await approval.getByRole("button", { name: "Decline" }).click()
    await expect(approval).toHaveCount(0)
    await expect.poll(() => readFile(log, "utf8")).toContain("answer blue decline")
    const scope = {
      projectId: current.id,
      sessionId: worker.sessionId,
      childId: `${worker.sessionId}:blue`,
      text: "blocked",
    }
    await expect(
      server.client.sessions.sendToChild.mutate({ ...scope, projectId: "foreign" }),
    ).rejects.toThrow()
    await expect(
      server.client.sessions.sendToChild.mutate({ ...scope, childId: `${worker.sessionId}:red` }),
    ).rejects.toThrow()
    for (const value of ["wrong", "false", "missing"]) {
      await writeFile(state, value)
      await expect(server.client.sessions.sendToChild.mutate(scope)).rejects.toThrow()
    }
    await expect(send).toHaveCount(0)
    await expect(panel.getByRole("button", { name: "Ask parent to relay" })).toBeVisible()
    expect(await readFile(log, "utf8")).toBe(
      "turn/start blue  unique\nturn/steer blue live next\nturn/steer blue live ask\nanswer red rejected\nanswer blue decline\n",
    )
    server.close()
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
