import { createHash } from "node:crypto"
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setImmediate } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { gunzipSync } from "node:zlib"
import { resolveChatMigrationsDir, runChatMigrations } from "@pi-lab/local-db"
import Database from "better-sqlite3"
import { expect, onTestFinished, test } from "vitest"
import { type ImportCandidate, runChatImport } from "./chatImport"

const timestamp = "2026-01-02T03:04:05Z"

/** Exercise both worker jobs directly, with synthetic agent folders and a migrated chat store. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pi-lab-import-"))
  const { sqlite: db } = runChatMigrations(join(dir, "chats.db"), resolveChatMigrationsDir(), null)
  onTestFinished(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const homes = { claude: dir, codex: dir, agy: dir, opencode: join(dir, "opencode.db") }
  const common = {
    database: db.name,
    sessions: [{ agentId: "claude-code", conversationId: "launched" }],
  }
  const preview = () => runChatImport({ ...common, op: "preview", homes })
  const projectPath = join(dir, "sample")
  const worktree = join(dir, "worktree")
  const roots = [
    { projectId: "outer", projectPath: dir, root: dir },
    { projectId: "project", projectPath, root: projectPath },
    { projectId: "project", projectPath, root: worktree },
  ]
  const copy = (files: ImportCandidate[], limitToolOutput: boolean) =>
    runChatImport({ ...common, op: "copy", files, roots, limitToolOutput })
  function write(path: string, lines: unknown[]) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n"))
    return path
  }
  function claude(id: string, entrypoint: string) {
    return write(join(dir, "projects", "sample", `${id}.jsonl`), [
      { type: "file-history-snapshot" },
      {
        type: "user",
        uuid: "u",
        sessionId: id,
        entrypoint,
        timestamp,
        cwd: join(worktree, "src"),
        message: { content: `Hello ${id}` },
      },
    ])
  }
  return { db, dir, homes, preview, copy, write, claude, projectPath, worktree, roots }
}

test("import preview and copy both honor exclusions, deleted chats and file changes", async () => {
  const { dir, db, preview, copy, claude, write } = fixture()
  for (const id of ["launched", "disabled", "deleted", "agent-background", "stale", "delete-later"])
    claude(id, "cli")
  const excluded = join(dir, "excluded-chats")
  mkdirSync(excluded)
  writeFileSync(
    join(
      excluded,
      createHash("sha256")
        .update(JSON.stringify(["claude-code", "disabled"]))
        .digest("hex"),
    ),
    "",
  )
  db.exec("INSERT INTO deleted_chats VALUES('claude-code','deleted',1)")
  write(join(dir, "projects", "sample", "empty.jsonl"), [{ type: "file-history-snapshot" }])
  writeFileSync(join(dir, "projects", "sample", "broken.jsonl"), "{oops")
  const previewed = await preview()
  expect(previewed.unreadable).toBe(1)
  expect(previewed.sources).toMatchObject([{ app: "Claude Code", count: 2, headlessCount: 0 }])
  expect(db.prepare("SELECT count(*) FROM chats").pluck().get()).toBe(0)
  db.exec("INSERT INTO deleted_chats VALUES('claude-code','delete-later',2)")
  appendFileSync(join(dir, "projects", "sample", "stale.jsonl"), "\n{}")
  expect(await copy(previewed.files, false)).toEqual({ imported: 0, skipped: 2, unreadable: 0 })
  expect(db.prepare("SELECT count(*) FROM chats").pluck().get()).toBe(0)
})

test("imports refresh a worktree chat without duplicates and preserve its original tool limit", async () => {
  const { db, preview, copy, claude, projectPath, worktree } = fixture()
  const file = claude("one", "sdk-ts")
  const event = (type: string, uuid: string, content: unknown) =>
    `\n${JSON.stringify({ type, uuid, timestamp, message: { content } })}`
  const output = event("user", "result", [
    { type: "tool_result", tool_use_id: "command", content: "x".repeat(90_000) },
  ])
  appendFileSync(
    file,
    event("assistant", "t", [
      { type: "tool_use", id: "command", name: "Read", input: { file: "report" } },
    ]) + output,
  )
  const first = await preview()
  expect(first.sources).toMatchObject([
    { app: "sdk-ts", count: 1, bytes: statSync(file).size, headlessCount: 0 },
  ])
  expect(await copy(first.files, true)).toEqual({ imported: 1, skipped: 0, unreadable: 0 })
  appendFileSync(file, event("assistant", "last", "newreply"))
  expect(await copy((await preview()).files, false)).toEqual({
    imported: 1,
    skipped: 0,
    unreadable: 0,
  })
  expect(
    db
      .prepare(
        "SELECT project_id,project_path,working_dir,source,source_app,transcript_path FROM chats",
      )
      .all(),
  ).toEqual([
    {
      project_id: "project",
      project_path: projectPath,
      working_dir: join(worktree, "src"),
      source: "import",
      source_app: "sdk-ts",
      transcript_path: file,
    },
  ])
  expect(db.prepare("SELECT count(*) FROM chat_items").pluck().get()).toBe(3)
  const result = db
    .prepare("SELECT tool_result FROM chat_items WHERE kind='tool-call'")
    .pluck()
    .get() as Buffer
  expect(gunzipSync(result).length).toBe(65536)
  expect(
    db.prepare("SELECT body FROM chat_search WHERE chat_search MATCH 'newreply'").pluck().get(),
  ).toBe("newreply")
})

test("import can match a project added after setup without moving an attached chat", async () => {
  const { db, claude, preview, copy, roots, worktree } = fixture()
  mkdirSync(worktree)
  claude("free", "cli")
  claude("attached", "cli")
  const projects = roots.splice(0)
  await copy((await preview()).files, false)
  expect(db.prepare("SELECT DISTINCT project_path FROM chats").pluck().all()).toEqual([""])
  db.exec(`INSERT INTO chat_sessions SELECT id, 'terminal' FROM chats WHERE conversation_id='attached';
    UPDATE chats SET project_path='/chosen',project_id='chosen' WHERE conversation_id='attached'`)
  roots.push(...projects)
  await copy((await preview()).files, false)
  expect(db.prepare("SELECT project_id FROM chats ORDER BY conversation_id").pluck().all()).toEqual(
    ["chosen", "project"],
  )
})

test("import counts headless runs separately from CLI and desktop sessions", async () => {
  const { dir, claude, write, preview } = fixture()
  const cli = claude("main", "cli")
  const headless = claude("sdk", "sdk-cli")
  const rollout = (id: string, originator: string, source: unknown) =>
    write(join(dir, "sessions", "2026", "01", "02", `rollout-${id}.jsonl`), [
      { timestamp, type: "session_meta", payload: { id, originator, source } },
      {
        timestamp,
        type: "event_msg",
        payload: { type: "user_message", id: "user", message: "Hello" },
      },
    ])
  const exec = rollout("a", "codex_exec", "exec")
  rollout("b", "Paradev", "vscode")
  rollout("c", "codex-tui", { subagent: { thread_spawn: { parent_thread_id: "b" } } })
  rollout("d", "Codex Desktop", "vscode")
  rollout("e", "Codex Desktop", "exec")
  const { sources } = await preview()
  expect(sources).toMatchObject([
    {
      app: "Claude Code",
      count: 1,
      bytes: statSync(cli).size,
      headlessCount: 1,
      headlessBytes: statSync(headless).size,
    },
    { app: "Codex", count: 0, bytes: 0, headlessCount: 1, headlessBytes: statSync(exec).size },
    { app: "Codex in the ChatGPT app", count: 1, headlessCount: 1 },
    { app: "Paradev", count: 1, headlessCount: 0 },
  ])
})

test("import reads agy requests and only parent OpenCode sessions without changing either source", async () => {
  const { db, dir, homes, write, preview, copy } = fixture()
  const agy = write(
    join(
      dir,
      "antigravity-cli",
      "brain",
      "conversation",
      ".system_generated",
      "logs",
      "transcript.jsonl",
    ),
    [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        content: "<USER_REQUEST>Report</USER_REQUEST>",
        created_at: timestamp,
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        content: "Ready",
        created_at: timestamp,
      },
    ],
  )
  openCodeFixture(homes.opencode)
  const modified = () => [agy, homes.opencode].map((path) => statSync(path).mtimeMs)
  const before = modified()
  const scan = await preview()
  expect(scan.sources.map((row) => row.app).sort()).toEqual(["OpenCode", "agy"])
  expect(await copy(scan.files, false)).toEqual({ imported: 2, skipped: 0, unreadable: 0 })
  expect(db.prepare("SELECT title,project_path FROM chats ORDER BY title").all()).toEqual([
    { title: "Outside", project_path: "" },
    { title: "Report", project_path: "" },
  ])
  expect(db.prepare("SELECT text FROM chat_items ORDER BY text").pluck().all()).toEqual([
    "Done",
    "Ready",
    "Report",
    "Run",
  ])
  expect(modified()).toEqual(before)
})

function openCodeFixture(path: string): void {
  const source = new Database(path)
  source.exec(`CREATE TABLE session_v2(id TEXT PRIMARY KEY,directory TEXT,parent_id TEXT,title TEXT);
    CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INTEGER,time_created INTEGER,data TEXT);
    CREATE TABLE session_part(message_id TEXT,ordinal INTEGER,type TEXT,time_created INTEGER,data TEXT);
    INSERT INTO session_v2 VALUES('main','/demo',NULL,'Outside'),('child','/demo','main','Child');
    INSERT INTO session_message VALUES('m','main','user',1,1,'{"text":"Run"}'),('n','child','user',1,1,'{"text":"Hide"}'),
    ('a','main','assistant',2,2,'{"time":{"completed":4}}');
    INSERT INTO session_part VALUES('a',0,'text',3,'{"text":"Done"}')`)
  source.close()
}

test("import warns about malformed lines and keeps the readable messages on both sides", async () => {
  const { claude, preview, copy, db } = fixture()
  const path = claude("mixed", "cli")
  appendFileSync(
    path,
    '\n{"type":"assistant","message":{"content":"incomplete"}\n{"type":"assistant","uuid":"reply","message":{"content":"Ready"}}',
  )
  expect(await copy((await preview()).files, false)).toEqual({
    imported: 0,
    unreadable: 1,
    skipped: 0,
  })
  expect(db.prepare("SELECT text FROM chat_items ORDER BY position").pluck().all()).toEqual([
    "Hello mixed",
    "Ready",
  ])
})

test.each([
  "missing",
  "damaged",
  "empty",
])("import skips changed OpenCode rows and continues if its database is %s", async (state) => {
  const { homes, claude, preview, copy, db } = fixture()
  openCodeFixture(homes.opencode)
  const initial = await preview()
  const source = new Database(homes.opencode)
  source.exec("UPDATE session_part SET type='reasoning',ordinal=1,time_created=1234")
  source.close()
  expect.soft(await copy(initial.files, false)).toEqual({ imported: 0, skipped: 1, unreadable: 0 })
  claude("available", "cli")
  const latest = await preview()
  rmSync(homes.opencode)
  if (state === "damaged") writeFileSync(homes.opencode, "This file replaced a database.")
  if (state === "empty") writeFileSync(homes.opencode, "")
  const result = await copy(latest.files.reverse(), false)
  expect(result.imported).toBe(1)
  expect(result.unreadable + result.skipped).toBe(1)
  expect(db.prepare("SELECT text FROM chat_items").pluck().all()).toEqual(["Hello available"])
})

test("import never copies a replacement's turns, even after committing a batch", async () => {
  const { dir, write, preview, copy, db } = fixture()
  const content = (text: string) =>
    Array.from({ length: 1400 }, (_, i) => ({
      uuid: String(i),
      type: "assistant",
      sessionId: "sample",
      timestamp,
      message: { content: text + "x".repeat(1024) },
    }))
  const path = write(join(dir, "projects", "demo", "sample.jsonl"), content("before"))
  const pending = copy((await preview()).files, false)
  const saved = db.prepare("SELECT 1 FROM chat_items LIMIT 1")
  while (!saved.get()) await setImmediate()
  write(path, content("change"))
  const result = await pending
  expect(
    db.prepare("SELECT count(*) FROM chat_items WHERE text LIKE 'change%'").pluck().get(),
  ).toBe(0)
  expect(result).toEqual({ imported: 0, skipped: 1, unreadable: 0 })
})

test("import does not follow symlinks or let inaccessible source folders block other agents", async () => {
  const { dir, homes, claude, preview, write } = fixture()
  claude("valid", "cli")
  const external = join(dir, "other")
  write(join(external, "logs", "transcript.jsonl"), [
    { step_index: 0, type: "USER_INPUT", source: "USER", content: "outside" },
  ])
  const brain = join(dir, "antigravity-cli", "brain")
  const locked = join(brain, "blocked", ".system_generated")
  const linked = join(brain, "child")
  mkdirSync(locked, { recursive: true })
  mkdirSync(linked)
  symlinkSync(external, join(linked, ".system_generated"), "dir")
  homes.opencode = join(locked, "provider.db")
  chmodSync(locked, 0)
  try {
    const result = await preview()
    expect(result.sources).toMatchObject([{ app: "Claude Code", count: 1 }])
    expect(result.unreadable).toBe(2)
  } finally {
    chmodSync(locked, 0o700)
  }
})

test("import recognizes a Codex desktop file URI with a space in the working folder", async () => {
  const { dir, write, preview, copy, db, projectPath } = fixture()
  write(join(dir, "sessions", "2026", "02", "02", "rollout-view.jsonl"), [
    {
      timestamp,
      type: "session_meta",
      payload: {
        id: "view",
        originator: "Codex Desktop",
        source: "vscode",
        cwd: pathToFileURL(join(projectPath, "nested folder")).href,
      },
    },
    { timestamp, type: "event_msg", payload: { type: "user_message", id: "q", message: "Hello" } },
  ])
  await copy((await preview()).files, false)
  expect(db.prepare("SELECT project_id FROM chats").pluck().get()).toBe("project")
})
