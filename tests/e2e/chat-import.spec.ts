import { randomUUID } from "node:crypto"
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { gunzipSync } from "node:zlib"
import { Database, type Profile, saved, test, turn } from "./fixtures/chatProfile"
import { expect, type Page } from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

test.skip(process.platform === "win32", "POSIX stand-in")
test.beforeEach(() => test.setTimeout(120000))

const timestamp = "2026-04-11T09:45:00.000Z"

/** Each fixture is an agent file. No setup in the local chat database. */
async function transcript(path: string, lines: unknown[]) {
  await mkdir(dirname(path), { recursive: true })
  const data = `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`
  await writeFile(path, data, { mode: 0o600 })
  return { path, data, bytes: Buffer.byteLength(data), modified: (await stat(path)).mtimeMs }
}

/** A main Claude chat with one tool and a child message which must stay out. */
async function claude(profile: Profile, cwd: string, entrypoint: string, prompt: string) {
  const sessionId = randomUUID()
  const header = { sessionId, cwd, entrypoint, timestamp, isSidechain: false }
  const folder = join(profile.dir, "claude-config", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"))
  return transcript(join(folder, `${sessionId}.jsonl`), [
    { type: "file-history-snapshot" },
    { ...header, type: "user", uuid: "q", message: { role: "user", content: prompt } },
    {
      ...header,
      type: "assistant",
      uuid: "tool",
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id: "call", name: "Bash", input: { command: "echo ordinary" } },
        ],
      },
    },
    {
      ...header,
      type: "user",
      uuid: "reply",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "call", content: "ordinary" }],
      },
    },
    {
      ...header,
      type: "assistant",
      uuid: "child",
      isSidechain: true,
      message: { role: "assistant", content: "Sidechain whisper" },
    },
    {
      ...header,
      type: "assistant",
      uuid: "answer",
      message: { role: "assistant", content: [{ type: "text", text: "Morning dew evaporates." }] },
    },
  ])
}

/** A Codex rollout with display messages, an app tool and an ordinary function. */
async function codex(profile: Profile, cwd: string, originator: string, source: unknown) {
  const id = randomUUID()
  const folder = join(profile.dir, "codex-home", "sessions", "2026", "04", "11")
  const item = (body: unknown) => ({
    timestamp,
    type: "event_msg",
    payload: { type: "item_completed", item: body },
  })
  return transcript(
    join(folder, `rollout-2026-04-11T09-45-00-${id}.jsonl`),
    [
      { timestamp, type: "session_meta", payload: { id, cwd, originator, source, timestamp } },
      item({
        type: "UserMessage",
        id: "q",
        content: [{ type: "text", text: "Measure the humidity" }],
      }),
      {
        timestamp,
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          call_id: "standalone",
          name: "exec",
          input: "text(21 + 21)",
        },
      },
      {
        timestamp,
        type: "response_item",
        payload: {
          type: "custom_tool_call_output",
          call_id: "standalone",
          output: [{ type: "text", text: "42" }],
        },
      },
      {
        timestamp,
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          call_id: "wrapper",
          name: "exec",
          input: "text(await tools.sample({hour:7}))",
        },
      },
      item({
        type: "McpToolCall",
        id: "probe",
        server: "weather",
        tool: "sample",
        status: "completed",
        arguments: { hour: 7 },
        result: { content: [{ type: "text", text: "72 percent" }] },
      }),
      {
        timestamp,
        type: "response_item",
        payload: {
          type: "custom_tool_call_output",
          call_id: "wrapper",
          output: [{ type: "text", text: "72 percent" }],
        },
      },
      {
        timestamp,
        type: "response_item",
        payload: {
          type: "function_call",
          name: "request_user_input_async",
          call_id: "when",
          arguments: '{"hour":9}',
        },
      },
      {
        timestamp,
        type: "response_item",
        payload: { type: "function_call_output", call_id: "when", output: "agreed" },
      },
      item({
        type: "AgentMessage",
        id: "answer",
        content: [{ type: "text", text: "The hygrograph is ready." }],
      }),
      { timestamp, type: "event_msg", payload: { type: "task_complete" } },
    ].map((record, index) => ({
      ...record,
      timestamp: new Date(Date.parse(timestamp) + index * 1000).toISOString(),
    })),
  )
}

async function settings(page: Page): Promise<void> {
  await page.getByTestId("nav-settings").click()
  await page.getByTestId("settings-nav-agents").click()
  await expect(page.getByTestId("settings-chat-storage")).toBeVisible()
}

async function scan(page: Page): Promise<void> {
  await page.getByTestId("chat-import-scan").click({ timeout: 5000 })
  await expect(page.getByTestId("chat-import-confirm")).toBeVisible({ timeout: 30000 })
}

async function copy(page: Page, count: number): Promise<void> {
  await page.getByTestId("chat-import-confirm").click()
  await expect(page.getByTestId("chat-import-result")).toContainText(`Imported ${count}`, {
    timeout: 45000,
  })
}

test("Settings previews by app before copying, excludes children and makes headless runs optional", async ({
  profile,
}, info) => {
  const page = await profile.launch()
  const folder = join(profile.dir, "sample")
  const one = await claude(profile, folder, "claude-desktop", "Record the morning dew")
  const two = await codex(profile, join(profile.dir, "scratch"), "Codex Desktop", "vscode")
  await claude(profile, folder, "sdk-cli", "Unattended summary")
  await transcript(join(dirname(two.path), "rollout-orphan.jsonl"), [
    { timestamp, type: "session_meta", payload: { id: randomUUID(), originator: "codex-tui" } },
    {
      timestamp,
      type: "response_item",
      payload: { type: "function_call_output", id: "orphan", output: "no matching call" },
    },
  ])
  await codex(profile, folder, "codex-tui", {
    subagent: { thread_spawn: { parent_thread_id: randomUUID() } },
  })
  await settings(page)
  await scan(page)
  await expect(page.getByTestId("chat-import-scan")).toHaveText("Refresh preview")
  await expect(page.getByTestId("chat-import-confirm")).toHaveText("Import threads")
  const rows = page.getByTestId("chat-import-source")
  await expect(rows).toHaveCount(3)
  for (const [app, file] of [
    ["Claude desktop app", one],
    ["Codex in the ChatGPT app", two],
  ] as const) {
    const row = rows.filter({ hasText: app })
    await expect(row).toContainText("1")
    await expect(row.locator(`[title="${file.bytes} bytes"]`)).toBeVisible()
  }
  const toggle = page.getByTestId("chat-import-headless")
  await expect(toggle).not.toBeChecked()
  expect(saved(profile)).toEqual([])
  await page.getByTestId("chat-import").screenshot({ path: info.outputPath("import-preview.png") })
  await copy(page, 2)
  expect(saved(profile).sort()).toEqual(["Measure the humidity", "Record the morning dew"])
  await scan(page)
  await toggle.check()
  await copy(page, 3)
  expect(saved(profile).sort()).toEqual([
    "Measure the humidity",
    "Record the morning dew",
    "Unattended summary",
  ])
  for (const file of [one, two]) {
    expect(await readFile(file.path, "utf8")).toBe(file.data)
    expect((await stat(file.path)).mtimeMs).toBe(file.modified)
  }
})

test("First run setup imports only the selected agent and never starts a later import by itself", async ({
  profile,
}, info) => {
  const page = await profile.launch()
  const cwd = join(profile.dir, "sample")
  await claude(profile, cwd, "cli", "Read the rain gauge")
  await codex(profile, cwd, "codex-tui", "cli")
  // The test-mode subscription check recognises the name of the stand-in.
  const connection = connectServer(profile.dir)
  try {
    const claudeCli = join(profile.dir, "claude")
    await copyFile(join(profile.dir, "stand-in"), claudeCli)
    await connection.client.settings.updateAgents.mutate({
      executableOverrides: {
        "claude-code": claudeCli,
        codex: join(profile.dir, "codex"),
        gemini: join(profile.dir, "agy"),
        opencode: join(profile.dir, "missing", "opencode"),
      },
    })
  } finally {
    connection.close()
  }
  await page.keyboard.press("ControlOrMeta+p")
  await page.getByTestId("command-palette-input").fill("Run first-launch setup")
  await page.locator('[data-command-id="open-first-run-setup"]').click()
  await expect(page.getByTestId("first-run-setup-finish")).toBeVisible()
  await expect(page.getByRole("button", { name: "Find chats" })).toHaveCount(0)
  const codexButton = page.getByTestId("setup-import-codex")
  const geminiButton = page.getByTestId("setup-import-gemini")
  await expect(page.getByTestId("setup-import-claude-code")).toHaveText("Import threads")
  await expect(page.getByTestId("setup-install-show-opencode")).toHaveText("Install")
  await expect(codexButton).toHaveText("Import threads")
  await expect(geminiButton).toHaveText("Import threads")
  await page.getByTestId("first-run-setup").screenshot({ path: info.outputPath("agent-cards.png") })
  await page.getByTestId("setup-install-show-opencode").click()
  await page
    .getByTestId("setup-install-opencode")
    .screenshot({ path: info.outputPath("setup-install.png") })
  await page.keyboard.press("Escape")
  await geminiButton.click()
  await expect(page.getByText("No chats found.")).toBeVisible()
  await page.keyboard.press("Escape")
  await codexButton.click()
  await expect(page.getByTestId("chat-import-source")).toContainText(["Codex"])
  await expect(page.getByTestId("chat-import-source")).toHaveCount(1)
  expect(saved(profile)).toEqual([])
  await page.getByTestId("chat-import").screenshot({ path: info.outputPath("setup-import.png") })
  await copy(page, 1)
  await page.keyboard.press("Escape")
  await page.getByTestId("first-run-setup-finish").click()
  await profile.stop()
  await claude(profile, cwd, "cli", "Outside after closing")
  await profile.launch()
  expect(saved(profile)).toEqual(["Measure the humidity"])
})

/** Open the global palette on the dashboard. */
async function allProjects(page: Page): Promise<void> {
  await page.keyboard.press("ControlOrMeta+p")
  await page.getByTestId("command-palette-input").fill("Search chats")
  await page.locator('[data-command-id="search-chats"]').click()
  await expect(page.getByTestId("chat-search-all")).toHaveAttribute("aria-pressed", "true")
}

test("All projects lists and searches No project, reads both desktop formats and continues a chosen chat", async ({
  profile,
}, info) => {
  const page = await profile.launch()
  const scratch = join(profile.dir, "scratch")
  await claude(profile, scratch, "claude-desktop", "Record the morning dew")
  const other = await codex(profile, scratch, "Codex Desktop", "vscode")
  await settings(page)
  await scan(page)
  await copy(page, 2)
  await scan(page)
  await copy(page, 2)
  const db = new Database(profile.chats, { readonly: true })
  const calls = db
    .prepare(
      "SELECT tool_name,tool_input,tool_result FROM chat_items WHERE kind='tool-call' ORDER BY tool_name",
    )
    .all() as { tool_name: string; tool_input: Buffer; tool_result: Buffer }[]
  expect(
    calls.map((c) => [
      c.tool_name,
      JSON.parse(gunzipSync(c.tool_input).toString()),
      gunzipSync(c.tool_result).toString(),
    ]),
  ).toEqual([
    ["Bash", { command: "echo ordinary" }, "ordinary"],
    ["exec", "text(21 + 21)", "42"],
    ["request_user_input_async", { hour: 9 }, "agreed"],
    ["sample", { hour: 7 }, "72 percent"],
  ])
  expect(db.prepare("SELECT count(*) FROM chat_items").pluck().get()).toBe(8)
  expect(db.prepare("SELECT count(*) FROM chats WHERE project_id IS NULL").pluck().get()).toBe(2)
  db.close()
  await expect(page.getByTestId("settings-removed-chats")).toHaveCount(0)
  await page.getByTestId("settings-back").click()
  await allProjects(page)
  const recent = page.getByTestId("unassigned-chat")
  await expect(recent).toHaveCount(2)
  await expect(recent.first()).toContainText("No project")
  await expect(recent.filter({ hasText: "Record the morning dew" })).toContainText(
    "Claude desktop app",
  )
  await page.getByTestId("chat-search-input").fill("hygrograph")
  const hit = page.getByTestId("chat-search-hit")
  await expect(hit).toHaveCount(1)
  await expect(hit).toContainText("No project")
  await expect(hit).toContainText("Codex in the ChatGPT app")
  await expect(hit).not.toContainText("Codex · Codex")
  await page
    .getByRole("dialog", { name: "Search chats" })
    .screenshot({ path: info.outputPath("import-search.png") })
  await hit.click()
  const view = page.getByTestId("saved-chat")
  await expect(view).toContainText("Measure the humidity")
  await expect(view).toContainText("The hygrograph is ready.")
  await expect(view).toContainText("Codex in the ChatGPT app")
  await expect(page.getByTestId("past-chat-continue")).toBeDisabled()
  await page.getByTestId("chat-project-choice").selectOption({ label: "sample" })
  const work = view.getByTestId("chat-work")
  await work.getByRole("button").click()
  await expect(work).toContainText("sample")
  await expect(work).toContainText("request_user_input_async")
  await page
    .getByTestId("unassigned-chat-view")
    .screenshot({ path: info.outputPath("import-unassigned.png") })
  await page.getByTestId("past-chat-continue").click()
  await expect(page.getByTestId("past-chat-dialog")).toContainText("Resume this session?")
  await page.getByTestId("past-chat-confirm").click()
  await expect(page.locator('[data-testid="terminal"]:visible')).toContainText("Codex stand-in", {
    timeout: 20000,
  })
  const argv = await readFile(join(profile.dir, "argv.log"), "utf8")
  expect(argv).toContain(`resume\n${JSON.parse(other.data.split("\n")[0] ?? "").payload.id}`)
})

test("An imported project chat opens in Past sessions and cannot return through rescan after Delete", async ({
  profile,
}) => {
  const page = await profile.launch()
  const nested = join(profile.dir, "sample", "dry")
  await mkdir(nested, { recursive: true })
  const outside = await claude(profile, nested, "claude-desktop", "Compare the barometers")
  await codex(profile, join(profile.dir, "sample-other"), "codex-tui", "cli")
  await settings(page)
  await scan(page)
  await copy(page, 2)
  await page.getByTestId("settings-back").click()
  await page.getByTestId("project-item").click()
  await page.getByTestId("central-add-menu").click()
  await page.getByTestId("central-add-past-sessions").click()
  const row = page.getByTestId("past-chat-row")
  await expect(row).toHaveCount(1)
  await expect(row).toContainText("Claude desktop app")
  const input = page.getByTestId("chat-search-input")
  await input.fill("hygrograph")
  await expect(page.getByTestId("chat-search-empty")).toBeVisible()
  await page.getByTestId("chat-search-all").click()
  await expect(page.getByTestId("chat-search-hit")).toContainText("No project")
  await input.fill("")
  await page.getByTestId("chat-search-project").click()
  await row.click()
  await expect(page.getByTestId("saved-chat")).toContainText("Morning dew evaporates.")
  await expect(page.getByTestId("saved-chat")).not.toContainText("Sidechain whisper")
  await page.getByTestId("past-chat-delete").click()
  await page.getByTestId("past-chat-confirm").click()
  await expect.poll(() => saved(profile)).toEqual(["Measure the humidity"])
  await profile.stop()
  const next = await profile.launch()
  await settings(next)
  await scan(next)
  await expect(next.getByTestId("chat-import-source")).toHaveCount(1)
  await copy(next, 1)
  expect(saved(profile)).toEqual(["Measure the humidity"])
  expect(await readFile(outside.path, "utf8")).toBe(outside.data)
})

test("An import uses the project of the worktree and the original nested folder on resume", async ({
  profile,
}) => {
  const page = await profile.launch()
  await expect(page.getByTestId("project-item")).toBeVisible({ timeout: 30_000 })
  const connection = connectServer(profile.dir)
  try {
    const [project] = await connection.client.projects.list.query()
    if (!project) throw new Error("Missing sample project")
    const { worktree } = await connection.client.workspaces.create.mutate({
      projectId: project.id,
      kind: "worktree",
      name: "weather-records",
    })
    if (!worktree) throw new Error("Missing sample worktree")
    const nested = join(worktree.path, "days")
    await mkdir(nested, { recursive: true })
    await claude(profile, nested, "cli", "Rainy Friday")
    await settings(page)
    await scan(page)
    await copy(page, 1)
    const sessions = await connection.client.chat.pastSessions.query({ projectId: project.id })
    expect(sessions.map((s) => s.title)).toEqual(["Rainy Friday"])
    await page.getByTestId("settings-back").click()
    await page.getByTestId("project-item").click()
    await page.getByTestId("central-add-menu").click()
    await page.getByTestId("central-add-past-sessions").click()
    await page.getByTestId("past-chat-row").click()
    await page.getByTestId("past-chat-continue").click()
    await page.getByTestId("past-chat-confirm").click()
    const terminal = page.locator('[data-testid="terminal"]:visible')
    await expect(terminal).toContainText("Claude Code stand-in", { timeout: 20000 })
    const sessionId = await terminal.getAttribute("data-session-id")
    if (!sessionId) throw new Error("Missing resumed terminal")
    const db = new Database(join(profile.dir, "local.db"), { readonly: true })
    const selected = db
      .prepare("SELECT workspace_id FROM agent_sessions WHERE session_id=?")
      .pluck()
      .get(sessionId)
    db.close()
    const ws = await connection.client.workspaces.get.query({ id: selected })
    expect(ws.worktreeId).toBe(worktree.id)
    const root = join(profile.dir, "agent-hooks")
    const folders = await readdir(root)
    expect(folders).toHaveLength(1)
    expect(await readFile(join(root, folders[0] ?? "", "working-dir"), "utf8")).toBe(nested)
  } finally {
    connection.close()
  }
})

test("The server and Settings stay responsive while importing a large session", async ({
  profile,
}) => {
  const page = await profile.launch()
  const cwd = join(profile.dir, "sample")
  const sessionId = randomUUID()
  const path = join(profile.dir, "claude-config", "projects", "sample", `${sessionId}.jsonl`)
  await transcript(
    path,
    Array.from({ length: 30000 }, (_, i) => ({
      sessionId,
      cwd,
      timestamp,
      entrypoint: "cli",
      type: i ? "assistant" : "user",
      uuid: `message-${i}`,
      message: { content: `Compare the daily readings ${i} ${"temperature ".repeat(42)}` },
    })),
  )
  await settings(page)
  await scan(page)
  const connection = connectServer(profile.dir)
  try {
    await connection.client.server.hello.query()
    await page.getByTestId("chat-import-confirm").click()
    const pending = page.getByTestId("chat-import-busy")
    await expect(pending).toBeVisible()
    const start = Date.now()
    let checks = 0,
      largest = 0
    while (await pending.isVisible()) {
      const before = Date.now()
      await connection.client.settings.get.query()
      await page.getByTestId("settings-chat-size").innerText()
      largest = Math.max(largest, Date.now() - before)
      checks++
      await page.waitForTimeout(20)
    }
    console.log(
      "Import elapsed ms",
      Date.now() - start,
      "Settings checks",
      checks,
      "longest ms",
      largest,
    )
    expect(checks).toBeGreaterThan(3)
    expect(largest).toBeLessThan(1500)
    await expect(page.getByTestId("chat-import-result")).toContainText("1")
    const db = new Database(profile.chats, { readonly: true })
    expect(db.prepare("SELECT count(*) FROM chat_items").pluck().get()).toBe(30000)
    db.close()
  } finally {
    connection.close()
  }
})

test("A preview cannot authorize a replaced file or a new chat that arrived later", async ({
  profile,
}) => {
  const page = await profile.launch()
  const cwd = join(profile.dir, "sample")
  const first = await claude(profile, cwd, "cli", "First sample")
  await settings(page)
  await scan(page)
  await writeFile(first.path, first.data.replace("First sample", "A longer replacement"))
  await claude(profile, cwd, "cli", "Outside during scan")
  await copy(page, 0)
  expect(saved(profile)).toEqual([])
  await scan(page)
  await copy(page, 2)
  expect(saved(profile).sort()).toEqual(["A longer replacement", "Outside during scan"])
})

test("OpenCode and agy import main sessions from their own stores", async ({ profile }) => {
  const page = await profile.launch()
  const db = new Database(join(profile.dir, "opencode.db"))
  db.exec(`
 CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, time_created INTEGER, parent_id TEXT);
 CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
 CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
 INSERT INTO session_message VALUES ('q','ses_parent','user',1,1713348000000,1713348000000,'{"text":"Check the wind"}');
 INSERT INTO session_message VALUES ('q2','ses_child','user',1,1713348000000,1713348000000,'{"text":"Child session"}');
 `)
  db.prepare(
    "INSERT INTO session_v2 VALUES ('ses_parent',?,1713348000000,NULL), ('ses_child',?,1713348000000,'ses_parent')",
  ).run(join(profile.dir, "sample"), join(profile.dir, "sample"))
  db.close()
  const path = join(
    profile.dir,
    "gemini-home",
    "antigravity-cli",
    "brain",
    randomUUID(),
    ".system_generated",
    "logs",
    "transcript.jsonl",
  )
  await transcript(path, [
    {
      step_index: 1,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      content: "Measure sunlight",
      created_at: timestamp,
    },
    {
      step_index: 2,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      content: "Bright at noon",
      created_at: timestamp,
    },
  ])
  await settings(page)
  await scan(page)
  await expect(page.getByTestId("chat-import-source")).toHaveCount(2)
  await copy(page, 2)
  expect(saved(profile).sort()).toEqual(["Check the wind", "Measure sunlight"])
  await page.getByTestId("settings-back").click()
  await allProjects(page)
  await page.getByTestId("chat-search-input").fill("Bright")
  await expect(page.getByTestId("chat-search-hit")).toContainText("agy")
})

test("An imported Claude desktop chat active outside PI Lab cannot be deleted", async ({
  profile,
}) => {
  const page = await profile.launch()
  const source = await claude(
    profile,
    join(profile.dir, "scratch"),
    "claude-desktop",
    "External observations",
  )
  const sessionId = JSON.parse(source.data.split("\n")[1] ?? "").sessionId
  await settings(page)
  await scan(page)
  await copy(page, 1)
  await writeFile(join(profile.dir, "active.json"), JSON.stringify([{ sessionId }]))
  await page.getByTestId("settings-back").click()
  await allProjects(page)
  await page.getByTestId("unassigned-chat").click()
  await page.getByTestId("past-chat-delete").click()
  await page.getByTestId("past-chat-confirm").click()
  await expect(page.getByTestId("saved-chat-error")).toContainText(/running session/)
  await expect(page.getByTestId("saved-chat").getByRole("alert")).toHaveCount(0)
  expect(saved(profile)).toEqual(["External observations"])
  await writeFile(join(profile.dir, "active.json"), "[]")
  await page.getByTestId("past-chat-delete").click()
  await page.getByTestId("past-chat-confirm").click()
  await expect.poll(() => saved(profile)).toEqual([])
  await expect(page.getByTestId("unassigned-chat")).toHaveCount(0)
  expect(await readFile(source.path, "utf8")).toEqual(source.data)
})

test("Import reports a damaged record and keeps the readable messages", async ({ profile }) => {
  const page = await profile.launch()
  const source = await claude(profile, join(profile.dir, "sample"), "cli", "Broken weather station")
  await writeFile(source.path, source.data.replace("\n", "\n{broken record\n"))
  await settings(page)
  await scan(page)
  await page.getByTestId("chat-import-confirm").click()
  await expect(page.getByTestId("chat-import-result")).toContainText("Imported 0")
  await expect(page.getByTestId("chat-import-unreadable")).toContainText(
    "Any messages PI Lab could read were kept.",
  )
  expect(saved(profile)).toEqual(["Broken weather station"])
})

test("Continue with links No project to its new session and back", async ({ profile }) => {
  const page = await profile.launch()
  await codex(profile, join(profile.dir, "scratch"), "Codex Desktop", "vscode")
  await settings(page)
  await scan(page)
  await copy(page, 1)
  await page.getByTestId("settings-back").click()
  await allProjects(page)
  await page.getByTestId("unassigned-chat").click()
  await page.getByTestId("chat-project-choice").selectOption({ label: "sample" })
  await page.getByTestId("past-chat-continue-with").click()
  const dialog = page.getByTestId("continue-with-dialog")
  await dialog.getByLabel("Claude Code", { exact: true }).locator("..").click()
  await dialog.getByRole("button", { name: "Start Claude Code", exact: true }).click()
  const terminal = page.locator('[data-testid="terminal"]:visible')
  await expect(terminal).toContainText("Claude Code stand-in", { timeout: 20000 })
  const sessionId = await terminal.getAttribute("data-session-id")
  if (!sessionId) throw Error("Missing Claude session")
  await turn(profile, page, sessionId, "Which sample?")
  const back = page.getByTestId("continued-from").filter({ visible: true })
  await expect(back).toContainText("Codex")
  await back.click()
  const source = page.getByTestId("unassigned-chat-view")
  await expect(source).toContainText("The hygrograph is ready.")
  await source.getByTestId("continued-to").click()
  await expect(source).toBeHidden()
  await expect(page.locator('[data-testid="saved-chat"]:visible')).toContainText("Which sample?")
  await expect(back).toContainText("Codex")
})
