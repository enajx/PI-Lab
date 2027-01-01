import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import {
  test as base,
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
} from "./playwright"
import { connectServer, installChatHooks } from "./serverClient"
import { stopServerIn } from "./stopServer"

const desktopRequire = createRequire(resolve("apps/desktop/package.json"))
export const Database = desktopRequire("better-sqlite3")
const exec = promisify(execFile)

export interface Profile {
  dir: string
  chats: string
  launch(retainDaemon?: boolean): Promise<Page>
  stop(): Promise<void>
}

/** Every launch uses the built app, hidden, with a private project, daemon and stand-in agents. */
export const test = base.extend<{ profile: Profile }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture dependencies
  profile: async ({}, use) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "pl-save-")))
    const repo = join(dir, "sample")
    const overrides = {
      "claude-code": join(dir, "stand-in"),
      codex: join(dir, "codex"),
      gemini: join(dir, "agy"),
      opencode: join(dir, "opencode"),
    }
    let app: ElectronApplication | undefined
    async function stop() {
      await app?.close()
      app = undefined
    }
    let retaining = false
    async function launch(retainDaemon?: boolean) {
      retaining = retainDaemon === true
      app = await electron.launch({
        executablePath: desktopRequire("electron"),
        args: [resolve("apps/desktop/out/main/index.js")],
        env: {
          ...process.env,
          PI_LAB_TEST_MODE: "1",
          PI_LAB_TEST_RETAIN_DAEMON: retaining ? "1" : "0",
          PI_LAB_TEST_HIDE_WINDOWS: "1",
          PI_LAB_DATA_DIR: dir,
          PI_LAB_SOCKET_PATH: join(dir, "daemon.sock"),
          PI_LAB_TEST_OPEN_PROJECT: repo,
          CLAUDE_CONFIG_DIR: join(dir, "claude-config"),
          CODEX_HOME: join(dir, "codex-home"),
          GEMINI_HOME: join(dir, "gemini-home"),
          OPENCODE_DB: join(dir, "opencode.db"),
          STAND_IN_KEY_LOG: join(dir, "keys.log"),
        },
      })
      const page = await app.firstWindow()
      await expect(page.getByTestId("app-ready")).toBeVisible({ timeout: 30000 })
      const connection = connectServer(dir)
      try {
        await installChatHooks(connection.client, dir, "claude-code")
        await installChatHooks(connection.client, dir, "codex")
        await connection.client.settings.updateAgents.mutate({
          executableOverrides: overrides,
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
      for (const [id, executable] of Object.entries(overrides)) {
        const format = id === "claude-code" ? "claude" : id === "gemini" ? "agy" : id
        const script = id === "opencode" ? "opencodeStandIn.cjs" : "chatStandIn.cjs"
        const argument = id === "opencode" ? "" : format
        await writeFile(
          executable,
          `#!/bin/sh
if [ "$1" = debug ] && [ "$2" = models ]; then echo '{"models":[]}'; exit 0; fi
if [ "$1" = agents ] && [ "$2" = --json ]; then
  if [ -f '${dir}/active.json' ]; then cat '${dir}/active.json'; else echo '[]'; fi
  exit 0
fi
printf '%s\\n' "$@" >> '${dir}/argv.log'
exec '${process.execPath}' '${resolve("tests/e2e/fixtures", script)}' ${argument} "$@"\n`,
          { mode: 0o755 },
        )
      }
      await use({ dir, chats: join(dir, "chats.db"), launch, stop })
    } finally {
      if (retaining && app) await stopServerIn(dir)
      await stop()
      await rm(dir, { recursive: true, force: true })
    }
  },
})
/** Read the saved user turns through a separate connection. */
export function saved(profile: Profile): string[] {
  if (!existsSync(profile.chats)) return []
  const db = new Database(profile.chats, { readonly: true })
  try {
    return db.prepare("SELECT text FROM chat_items WHERE kind='user' ORDER BY rowid").pluck().all()
  } finally {
    db.close()
  }
}

/** Wait for the stand-in agent to accept input. */
export async function waitForAgentReady(terminal: Locator, label: string): Promise<void> {
  // A resize can scroll the banner away while the input prompt stays visible.
  const prompts: Record<string, RegExp | string> = {
    "Claude Code": /─+\s*❯\s*─+/,
    Codex: /›\s*\? for shortcuts/,
    Gemini: /─+\s*>\s*─+/,
    OpenCode: "ctrl+p commands",
  }
  const prompt = prompts[label]
  if (!prompt) throw new Error(`Unknown stand-in agent: ${label}`)
  await expect(terminal).toContainText(prompt, { timeout: 20000 })
}

export async function startAgent(page: Page, label: string, ...before: string[]): Promise<string> {
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-agent").click()
  const chooser = page.getByTestId("new-agent-dialog")
  await chooser.getByLabel(label).locator("..").click()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(chooser).toBeHidden()
  const terminal = page.locator('[data-testid="terminal"]:visible')
  await expect
    .poll(async () => before.includes((await terminal.getAttribute("data-session-id")) ?? ""))
    .toBe(false)
  await waitForAgentReady(terminal, label)
  const id = await terminal.getAttribute("data-session-id")
  if (!id) throw new Error("Missing session id")
  return id
}

export async function turn(profile: Profile, page: Page, id: string, text: string): Promise<void> {
  const terminal = page.locator(`[data-session-id="${id}"][data-testid="terminal"]`)
  const connection = connectServer(profile.dir)
  try {
    await connection.client.terminal.write.mutate({ sessionId: id, data: text })
    // The agent takes an Enter right after text as a new line, so wait until it has read the text.
    await expect(terminal).toContainText(text)
    await page.waitForTimeout(600)
    await connection.client.terminal.write.mutate({ sessionId: id, data: "\r" })
  } finally {
    connection.close()
  }
  await expect(terminal).toContainText(`Echo: ${text}`)
}

/** Simulate an upgrade with one past PI Lab session and no chat database. */
export async function previousInstall(profile: Profile, enabled: boolean): Promise<string> {
  const page = await profile.launch()
  if (!enabled) {
    await page.getByTestId("nav-settings").click()
    await page.getByTestId("settings-nav-agents").click()
    const toggle = page.getByTestId("settings-save-agent-chats")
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

/** Enable Antigravity transcript capture in this profile's isolated Gemini home. */
export async function enableGeminiHooks(page: Page): Promise<void> {
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-agents").click()
  await page.getByTestId("settings-agy-hooks").click()
  await expect(page.getByTestId("settings-agy-hooks-installed")).toBeVisible()
  await page.getByTestId("settings-back").click()
}
