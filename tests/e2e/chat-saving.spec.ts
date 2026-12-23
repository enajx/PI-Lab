import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import {
  test as base,
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
} from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

const desktopRequire = createRequire(resolve("apps/desktop/package.json"))
const Database = desktopRequire("better-sqlite3")
const exec = promisify(execFile)

interface Profile {
  dir: string
  chats: string
  launch(): Promise<Page>
  stop(): Promise<void>
}

/** Every launch uses the built app, hidden, with a private project, daemon and Claude stand-in. */
const test = base.extend<{ profile: Profile }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture dependencies
  profile: async ({}, use) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "pl-save-")))
    const repo = join(dir, "sample")
    const standIn = join(dir, "stand-in")
    let app: ElectronApplication | undefined
    async function stop() {
      await app?.close()
      app = undefined
    }
    async function launch() {
      app = await electron.launch({
        executablePath: desktopRequire("electron"),
        args: [resolve("apps/desktop/out/main/index.js")],
        env: {
          ...process.env,
          PI_LAB_TEST_MODE: "1",
          PI_LAB_TEST_HIDE_WINDOWS: "1",
          PI_LAB_DATA_DIR: dir,
          PI_LAB_SOCKET_PATH: join(dir, "daemon.sock"),
          PI_LAB_TEST_OPEN_PROJECT: repo,
          CLAUDE_CONFIG_DIR: join(dir, "claude-config"),
          CODEX_HOME: join(dir, "codex-home"),
          STAND_IN_KEY_LOG: join(dir, "keys.log"),
        },
      })
      const page = await app.firstWindow()
      await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30000 })
      const connection = connectServer(dir)
      try {
        await connection.client.settings.updateAgents.mutate({
          executableOverrides: { "claude-code": standIn },
        })
      } finally {
        connection.close()
      }
      return page
    }
    try {
      await exec("git", ["init", "-b", "main", repo])
      await exec("git", [
        "-C",
        repo,
        "-c",
        "user.name=PI Lab Test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "--allow-empty",
        "-m",
        "fixture",
      ])
      await writeFile(
        standIn,
        `#!/bin/sh\nexec '${process.execPath}' '${resolve("tests/e2e/fixtures/chatStandIn.cjs")}' claude "$@"\n`,
        { mode: 0o755 },
      )
      await use({ dir, chats: join(dir, "chats.db"), launch, stop })
    } finally {
      await stop()
      await rm(dir, { recursive: true, force: true })
    }
  },
})
test.skip(process.platform === "win32", "POSIX stand-in")
test.beforeEach(() => test.setTimeout(120_000))

/** Read the saved user turns through a separate connection. */
function saved(profile: Profile): string[] {
  if (!existsSync(profile.chats)) return []
  const db = new Database(profile.chats, { readonly: true })
  try {
    return db.prepare("SELECT text FROM chat_items WHERE kind='user' ORDER BY rowid").pluck().all()
  } finally {
    db.close()
  }
}

async function start(page: Page, ...before: string[]): Promise<string> {
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-agent").click()
  const chooser = page.getByTestId("new-agent-dialog")
  await chooser.getByLabel("Claude Code").locator("..").click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(chooser).toBeHidden()
  const terminal = page.locator('[data-testid="terminal"]:visible')
  await expect
    .poll(async () => before.includes((await terminal.getAttribute("data-session-id")) ?? ""))
    .toBe(false)
  await expect(terminal).toContainText("Claude Code stand-in", { timeout: 20000 })
  const id = await terminal.getAttribute("data-session-id")
  if (!id) throw new Error("Missing session id")
  return id
}

async function turn(profile: Profile, page: Page, id: string, text: string): Promise<void> {
  const connection = connectServer(profile.dir)
  try {
    await connection.client.terminal.write.mutate({ sessionId: id, data: text })
    await page.waitForTimeout(600)
    await connection.client.terminal.write.mutate({ sessionId: id, data: "\r" })
  } finally {
    connection.close()
  }
  await expect(page.locator(`[data-session-id="${id}"][data-testid="terminal"]`)).toContainText(
    `Echo: ${text}`,
  )
}

async function settings(page: Page) {
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-agents").click()
  const toggle = page.getByTestId("settings-save-agent-chats")
  await expect(toggle).toBeEnabled()
  return toggle
}

test("An unusable chats.db shows a notice and the agent can still answer", async ({
  profile,
}, info) => {
  await mkdir(profile.chats)
  const page = await profile.launch()
  const notice = page.getByTestId("chat-saving-failed")
  await expect(notice).toBeVisible()
  await info.attach("failure-notice", {
    body: await notice.screenshot({ path: info.outputPath("failure-notice.png") }),
    contentType: "image/png",
  })
  await notice.getByRole("button", { name: "Dismiss" }).click()
  await settings(page)
  await expect(page.getByTestId("settings-section-agents")).toContainText(
    "PI Lab stopped saving chats",
  )
  await page.getByTestId("settings-back").click()
  await page.getByTestId("project-item").click()
  await turn(profile, page, await start(page), "still working")
})

test("Turning saving off keeps saved chats and excludes a new session", async ({
  profile,
}, info) => {
  const page = await profile.launch()
  await page.getByTestId("project-item").click()
  const first = await start(page)
  await turn(profile, page, first, "keep this")
  await expect.poll(() => saved(profile)).toEqual(["keep this"])
  const toggle = await settings(page)
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await info.attach("save-agent-chats", {
    body: await toggle.locator("..").screenshot({ path: info.outputPath("save-agent-chats.png") }),
    contentType: "image/png",
  })
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  await page.getByTestId("settings-back").click()
  const id = await start(page, first)
  await turn(profile, page, id, "while off")
  expect(saved(profile)).toEqual(["keep this"])
  await settings(page)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await page.getByTestId("settings-back").click()
  await turn(profile, page, id, "after enabling")
  await turn(profile, page, await start(page, first, id), "new session")
  await expect.poll(() => saved(profile)).toContain("new session")
  await profile.stop()
  expect(saved(profile)).toEqual(["keep this", "new session"])
})

/** Simulate an upgrade with one past PI Lab session and no chat database. */
async function previousInstall(profile: Profile, enabled: boolean): Promise<string> {
  const page = await profile.launch()
  if (!enabled) {
    const toggle = await settings(page)
    await toggle.click()
    await expect(toggle).toHaveAttribute("aria-checked", "false")
  }
  await profile.stop()
  for (const suffix of ["", "-shm", "-wal"]) await rm(profile.chats + suffix, { force: true })
  const conversation = randomUUID()
  const db = new Database(join(profile.dir, "local.db"))
  try {
    const inserted = db
      .prepare(`INSERT INTO agent_sessions
      (id,session_id,project_id,agent_id,state,exited_at,conversation_id,created_at,updated_at,task_rel_path,task_id)
      SELECT 'past','past',id,'claude-code','exited',2,?,1,2,'tasks/TODO.md','sample' FROM projects LIMIT 1`)
      .run(conversation)
    expect(inserted.changes).toBe(1)
  } finally {
    db.close()
  }
  const folder = join(
    profile.dir,
    "claude-config",
    "projects",
    join(profile.dir, "sample").replace(/[^a-zA-Z0-9]/g, "-"),
  )
  await mkdir(folder, { recursive: true })
  const path = join(folder, `${conversation}.jsonl`)
  await writeFile(path, '{"type":"user","uuid":"before","message":{"content":"past turn"}}\n')
  return path
}

test("An upgrade imports past sessions only once, even across restarts", async ({ profile }) => {
  const path = await previousInstall(profile, true)
  await profile.launch()
  await expect.poll(() => saved(profile)).toEqual(["past turn"])
  await profile.stop()
  await appendFile(path, '{"type":"user","uuid":"after","message":{"content":"added later"}}\n')
  await profile.launch()
  await profile.stop()
  expect(saved(profile)).toEqual(["past turn"])
  const db = new Database(profile.chats, { readonly: true })
  try {
    expect(db.prepare("SELECT task_rel_path,task_id FROM chat_tasks").all()).toEqual([
      { task_rel_path: "tasks/TODO.md", task_id: "sample" },
    ])
  } finally {
    db.close()
  }
})

test("Turning saving off before an upgrade skips the import", async ({ profile }) => {
  await previousInstall(profile, false)
  const page = await profile.launch()
  const toggle = await settings(page)
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  expect(saved(profile)).toEqual([])
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await profile.stop()
  await profile.launch()
  await profile.stop()
  expect(saved(profile)).toEqual([])
})

test("A later terminal cannot copy a conversation from while saving was off", async ({
  profile,
}) => {
  const page = await profile.launch()
  await page.getByTestId("project-item").click()
  const toggle = await settings(page)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  await page.getByTestId("settings-back").click()
  const first = await start(page)
  await turn(profile, page, first, "keep private")
  const local = new Database(join(profile.dir, "local.db"), { readonly: true })
  const conversation = local
    .prepare("SELECT conversation_id FROM agent_sessions WHERE session_id=?")
    .pluck()
    .get(first)
  local.close()
  expect(conversation).toBeTruthy()
  await settings(page)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-checked", "true")
  await profile.stop()
  // The stand-in reports the same conversation from a new terminal, like a resume.
  await writeFile(
    join(profile.dir, "stand-in"),
    `#!/bin/sh\nexec '${process.execPath}' '${resolve("tests/e2e/fixtures/chatStandIn.cjs")}' claude --session-id '${conversation}' "$@"\n`,
  )
  const next = await profile.launch()
  await next.getByTestId("project-item").click()
  await turn(profile, next, await start(next, first), "resumed")
  await profile.stop()
  expect(saved(profile)).not.toContain("keep private")
})
