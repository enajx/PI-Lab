import { createHash } from "node:crypto"
import {
  chmodSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  MigrationFailure,
  preMigrationCopyPath,
  runChatMigrations,
  runMigrations,
  runMigrationsWithCopy,
} from "./migrate"
import { resolveChatMigrationsDir, resolveMigrationsDir } from "./paths"
import { getSettingsOrDefaults } from "./settings"
import { DEFAULT_CAFFEINE_SETTINGS, DEFAULT_NOTIFICATION_SETTINGS, settings } from "./tables"

// Apply the *real* generated migrations to a throwaway file-backed SQLite DB
// (file, not :memory:, because the runner opens its own connection — AGENTS.md
// Each test gets a fresh temp data dir.

let dataDir: string
let dbPath: string

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "pi-lab-localdb-"))
  dbPath = join(dataDir, "local.db")
})

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

function tableNames(dbFile: string): Set<string> {
  const sqlite = new Database(dbFile)
  try {
    const rows = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
    return new Set(rows.map((r) => r.name))
  } finally {
    sqlite.close()
  }
}

function columnNames(dbFile: string, table: string): Set<string> {
  const sqlite = new Database(dbFile)
  try {
    const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string
    }>
    return new Set(rows.map((r) => r.name))
  } finally {
    sqlite.close()
  }
}

describe("runMigrations", () => {
  it("returns the applied compatibility history and latest tag on unchanged reopen", () => {
    const folder = resolveMigrationsDir()
    const journal = JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as {
      entries: Array<{ tag: string; when: number }>
    }
    runMigrations(dbPath).sqlite.close()
    const result = runMigrations(dbPath)
    result.sqlite.close()
    expect(result.history).toEqual(
      journal.entries.map(({ tag, when }) => ({
        hash: createHash("sha256")
          .update(readFileSync(join(folder, `${tag}.sql`)))
          .digest("hex"),
        createdAt: when,
      })),
    )
    expect(result.latestTag).toBe(journal.entries.at(-1)?.tag)
  })

  it("creates every kept table", () => {
    const { sqlite } = runMigrations(dbPath)
    sqlite.close()

    const tables = tableNames(dbPath)
    const kept = [
      "projects",
      "worktrees",
      "workspaces",
      "workspace_sections",
      "settings",
      "agent_settings",
      "agent_credentials",
      "service_credentials",
      "browser_history",
      "machines",
      "automations",
      "automation_runs",
      "agent_sessions",
      "automation_prompt_versions",
    ]
    for (const t of kept) {
      expect(tables, `expected table "${t}"`).toContain(t)
    }
  })

  it("does not create any dropped cloud/identity table", () => {
    const { sqlite } = runMigrations(dbPath)
    sqlite.close()

    const tables = tableNames(dbPath)
    const dropped = [
      "users",
      "organizations",
      "organization_members",
      "tasks",
      "coffee_machine_focus_notes",
      "coffee_machine_sessions",
      "v1_migration_state",
    ]
    for (const t of dropped) {
      expect(tables, `dropped concept "${t}" must be absent`).not.toContain(t)
    }
  })

  it("has the expected columns on core tables", () => {
    const { sqlite } = runMigrations(dbPath)
    sqlite.close()

    const projectCols = columnNames(dbPath, "projects")
    for (const c of [
      "id",
      "repo_path",
      "name",
      "default_branch",
      "color",
      "sort_index",
      "archived_at",
      "last_opened_at",
      "agent_config",
    ]) {
      expect(projectCols, `projects.${c}`).toContain(c)
    }

    const workspaceCols = columnNames(dbPath, "workspaces")
    for (const c of [
      "id",
      "project_id",
      "worktree_id",
      "section_id",
      "kind",
      "name",
      "branch",
      "port_base",
      "python_environment_path",
      "last_active_at",
    ]) {
      expect(workspaceCols, `workspaces.${c}`).toContain(c)
    }

    const settingsCols = columnNames(dbPath, "settings")
    for (const c of [
      "id",
      "theme",
      "agent_presets",
      "confirm_on_quit",
      "known_teams",
      "worktree_per_agent",
      "notifications",
      "caffeine",
    ]) {
      expect(settingsCols, `settings.${c}`).toContain(c)
    }

    const agentSettingsCols = columnNames(dbPath, "agent_settings")
    for (const c of [
      "id",
      "project_config_storage",
      "executable_overrides",
      "setup_completed",
      "updated_at",
    ]) {
      expect(agentSettingsCols, `agent_settings.${c}`).toContain(c)
    }

    const automationCols = columnNames(dbPath, "automations")
    expect(automationCols).toContain("execution_mode")

    // No cloud-identity columns leaked onto kept tables.
    expect(projectCols).not.toContain("neon_project_id")
    expect(settingsCols).not.toContain("active_organization_id")
    expect(settingsCols).not.toContain("expose_host_service_via_relay")

    const automationRunCols = columnNames(dbPath, "automation_runs")
    expect(automationRunCols).toContain("session_id")
    expect(automationRunCols).toContain("completed_at")

    const agentSessionCols = columnNames(dbPath, "agent_sessions")
    for (const c of [
      "id",
      "session_id",
      "project_id",
      "workspace_id",
      "agent_id",
      "workflow_run_id",
      "origin",
      "state",
      "waiting_reason",
      "waiting_since",
      "exited_at",
    ]) {
      expect(agentSessionCols, `agent_sessions.${c}`).toContain(c)
    }
  })

  it("creates the partial unique index for branch workspaces", () => {
    const { sqlite } = runMigrations(dbPath)
    try {
      const idx = sqlite
        .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get("ux_one_branch_workspace_per_project") as { name: string; sql: string } | undefined
      expect(idx).toBeDefined()
      expect(idx?.sql.toLowerCase()).toContain("where")
      expect(idx?.sql.toLowerCase()).toContain("kind")
    } finally {
      sqlite.close()
    }
  })

  it("is idempotent — running twice is a no-op, not an error", () => {
    const first = runMigrations(dbPath)
    const firstCount = first.appliedCount
    expect(first.sqlite.pragma("synchronous", { simple: true })).toBe(1)
    first.sqlite.close()
    expect(firstCount).toBeGreaterThan(0)
    expect(first.recovered).toBe(false)

    const second = runMigrations(dbPath)
    try {
      expect(second.sqlite.pragma("synchronous", { simple: true })).toBe(1)
      expect(second.appliedCount).toBe(firstCount)
      expect(second.recovered).toBe(false)
    } finally {
      second.sqlite.close()
    }
  })

  it("upgrades a persisted pre-notifications settings row without losing it", () => {
    const legacyMigrations = join(dataDir, "legacy-migrations")
    cpSync(resolveMigrationsDir(), legacyMigrations, { recursive: true })
    rmSync(join(legacyMigrations, "0008_faulty_kingpin.sql"))
    rmSync(join(legacyMigrations, "meta", "0008_snapshot.json"))
    const journalPath = join(legacyMigrations, "meta", "_journal.json")
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{ idx: number }>
    }
    journal.entries = journal.entries.filter(({ idx }) => idx < 8)
    writeFileSync(journalPath, JSON.stringify(journal, null, 2))

    const legacy = runMigrations(dbPath, legacyMigrations)
    legacy.sqlite
      .prepare("INSERT INTO settings (id, theme, updated_at) VALUES (1, 'dark', 1234)")
      .run()
    legacy.sqlite.close()

    const upgraded = runMigrations(dbPath)
    try {
      const stored = getSettingsOrDefaults(upgraded.db)
      expect(stored.theme).toBe("dark")
      expect(stored.notifications).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
    } finally {
      upgraded.sqlite.close()
    }
  })

  it("upgrades a persisted pre-caffeine settings row without losing it", () => {
    const legacyMigrations = join(dataDir, "legacy-migrations")
    cpSync(resolveMigrationsDir(), legacyMigrations, { recursive: true })
    const journalPath = join(legacyMigrations, "meta", "_journal.json")
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{ idx: number; tag: string }>
    }
    journal.entries = journal.entries.filter(({ idx }) => idx < 9)
    writeFileSync(journalPath, JSON.stringify(journal, null, 2))

    const legacy = runMigrations(dbPath, legacyMigrations)
    legacy.sqlite
      .prepare(
        "INSERT INTO settings (id, theme, notifications, updated_at) VALUES (1, 'light', ?, 5678)",
      )
      .run(JSON.stringify({ ...DEFAULT_NOTIFICATION_SETTINGS, muted: true }))
    legacy.sqlite.close()

    const upgraded = runMigrations(dbPath)
    try {
      const stored = upgraded.db.select().from(settings).get()
      expect(stored?.theme).toBe("light")
      expect(stored?.notifications.muted).toBe(true)
      expect(stored?.caffeine).toEqual(DEFAULT_CAFFEINE_SETTINGS)
    } finally {
      upgraded.sqlite.close()
    }
  })

  it.each(["current", "older"])("stops safely with a missing journal on a %s schema", (version) => {
    const migrations = join(dataDir, "fixture-migrations")
    cpSync(resolveMigrationsDir(), migrations, { recursive: true })
    if (version === "older") {
      const path = join(migrations, "meta", "_journal.json")
      const journal = JSON.parse(readFileSync(path, "utf8"))
      journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 22)
      writeFileSync(path, JSON.stringify(journal))
    }
    const first = runMigrations(dbPath, migrations)
    first.sqlite.exec("DROP TABLE __drizzle_migrations")
    first.sqlite
      .prepare("INSERT INTO settings (id, theme, updated_at) VALUES (1, 'dark', 1234)")
      .run()
    // Keep the writer open with WAL data not checkpointed: a raw file copy loses it.
    let failure: unknown
    try {
      runMigrations(dbPath)
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).toContain("backup")
    const backupName = readdirSync(dataDir).find((name) => name.startsWith("local.db.backup-"))
    expect(backupName).toBeDefined()
    const backup = new Database(join(dataDir, backupName as string))
    expect(backup.prepare("SELECT theme FROM settings").get()).toEqual({ theme: "dark" })
    expect(backup.pragma("integrity_check", { simple: true })).toBe("ok")
    backup.close()
    expect(
      first.sqlite
        .prepare("SELECT name FROM sqlite_master WHERE name='__drizzle_migrations'")
        .get(),
    ).toBeUndefined()
    first.sqlite.close()
    expect(columnNames(dbPath, "settings").has("public_update_channel")).toBe(version === "current")
  })

  it("rejects an unrecognized journal watermark without trusting it", () => {
    const first = runMigrations(dbPath)
    first.sqlite
      .prepare(
        "UPDATE __drizzle_migrations SET hash = 'baseline-recovery' WHERE rowid = (SELECT MAX(rowid) FROM __drizzle_migrations)",
      )
      .run()
    first.sqlite.close()
    expect(() => runMigrations(dbPath)).toThrow(/journal/i)
  })

  it("rejects missing schema effects even when the complete journal is present", () => {
    const first = runMigrations(dbPath)
    first.sqlite.exec("ALTER TABLE projects DROP COLUMN digital_rain")
    first.sqlite.close()
    expect(() => runMigrations(dbPath)).toThrow(/schema/i)
    expect(columnNames(dbPath, "projects")).not.toContain("digital_rain")
  })

  it("reports an unreadable database without replacing its bytes", () => {
    const original = "not a SQLite database".repeat(100)
    writeFileSync(dbPath, original)
    expect(() => runMigrations(dbPath)).toThrow(MigrationFailure)
    expect(readFileSync(dbPath, "utf8")).toBe(original)
  })

  it("reports backup creation failure and preserves the original database", () => {
    const first = runMigrations(dbPath)
    first.sqlite.exec("DROP TABLE __drizzle_migrations")
    chmodSync(dataDir, 0o500)
    try {
      expect(() => runMigrations(dbPath)).toThrow(/backup could not be created/)
      expect(
        first.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='projects'").get(),
      ).toEqual({ name: "projects" })
    } finally {
      chmodSync(dataDir, 0o700)
      first.sqlite.close()
    }
  })

  it("does not advance the journal after a migration transaction rolls back", () => {
    const migrations = join(dataDir, "failing-migrations")
    cpSync(resolveMigrationsDir(), migrations, { recursive: true })
    const journalPath = join(migrations, "meta", "_journal.json")
    const journal = JSON.parse(readFileSync(journalPath, "utf8"))
    const last = journal.entries.at(-1)
    const tag = `${String(last.idx + 1).padStart(4, "0")}_failure`
    journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag })
    writeFileSync(journalPath, JSON.stringify(journal))
    writeFileSync(
      join(migrations, `${tag}.sql`),
      "CREATE TABLE rollback_probe (id INTEGER);--> statement-breakpoint\nCREATE TABLE projects (id TEXT);",
    )
    const first = runMigrations(dbPath)
    const count = first.appliedCount
    first.sqlite.close()
    expect(() => runMigrations(dbPath, migrations)).toThrow(/backup/i)
    const raw = new Database(dbPath)
    expect(raw.prepare("SELECT COUNT(*) AS n FROM __drizzle_migrations").get()).toEqual({
      n: count,
    })
    expect(
      raw.prepare("SELECT name FROM sqlite_master WHERE name='rollback_probe'").get(),
    ).toBeUndefined()
    raw.close()
  })

  it("copies the database before pending migrations and keeps the last two copies", () => {
    /** A copy of the shipped migrations plus `count` fake ones creating probe tables. */
    const withExtra = (name: string, count: number): string => {
      const folder = join(dataDir, name)
      cpSync(resolveMigrationsDir(), folder, { recursive: true })
      const journalPath = join(folder, "meta", "_journal.json")
      const journal = JSON.parse(readFileSync(journalPath, "utf8"))
      for (let index = 0; index < count; index++) {
        const last = journal.entries.at(-1)
        const tag = `${String(last.idx + 1).padStart(4, "0")}_probe_${index}`
        journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag })
        writeFileSync(join(folder, `${tag}.sql`), `CREATE TABLE probe_${index} (id INTEGER);`)
      }
      writeFileSync(journalPath, JSON.stringify(journal))
      return folder
    }
    // A fresh database has nothing to copy.
    runMigrationsWithCopy(dbPath, resolveMigrationsDir(), "build-a").sqlite.close()
    expect(readdirSync(dataDir).filter((name) => name.includes(".pre-"))).toEqual([])
    const raw = new Database(dbPath)
    raw.exec(
      "INSERT INTO projects (id, repo_path, name, created_at, updated_at, last_opened_at) VALUES ('p1', '/tmp/kept', 'Kept', 0, 0, 0)",
    )
    raw.close()

    // No pending migration: no copy.
    runMigrationsWithCopy(dbPath, resolveMigrationsDir(), "build-a").sqlite.close()
    expect(readdirSync(dataDir).filter((name) => name.includes(".pre-"))).toEqual([])

    // A pending migration: the copy holds the database as it was before it.
    runMigrationsWithCopy(dbPath, withExtra("one", 1), "build-b").sqlite.close()
    const copy = new Database(preMigrationCopyPath(dbPath, "build-b"), { readonly: true })
    expect(copy.prepare("SELECT name FROM projects").all()).toEqual([{ name: "Kept" }])
    expect(
      copy.prepare("SELECT name FROM sqlite_master WHERE name = 'probe_0'").get(),
    ).toBeUndefined()
    copy.close()
    // The copy opens with the migrations it was made under.
    runMigrations(preMigrationCopyPath(dbPath, "build-b"), resolveMigrationsDir()).sqlite.close()

    runMigrationsWithCopy(dbPath, withExtra("two", 2), "build-c").sqlite.close()
    runMigrationsWithCopy(dbPath, withExtra("three", 3), "build-d").sqlite.close()
    expect(
      readdirSync(dataDir)
        .filter((name) => name.includes(".pre-"))
        .sort(),
    ).toEqual(["local.db.pre-build-c", "local.db.pre-build-d"])
  })

  it("stops on an inconsistent partial schema and leaves its rows available", () => {
    const raw = new Database(dbPath)
    raw.exec(
      "CREATE TABLE projects (id TEXT); CREATE TABLE workspaces (id TEXT); INSERT INTO projects VALUES ('keep-me');",
    )
    raw.close()
    expect(() => runMigrations(dbPath)).toThrow(/backup/i)
    const check = new Database(dbPath)
    expect(check.prepare("SELECT * FROM projects").all()).toEqual([{ id: "keep-me" }])
    expect(
      check.prepare("SELECT name FROM sqlite_master WHERE name='__drizzle_migrations'").get(),
    ).toBeUndefined()
    check.close()
  })
})

it("renames saved paper projects without changing their names or metadata", () => {
  const legacyMigrations = join(dataDir, "before-manuscript")
  cpSync(resolveMigrationsDir(), legacyMigrations, { recursive: true })
  const journalPath = join(legacyMigrations, "meta", "_journal.json")
  const journal = JSON.parse(readFileSync(journalPath, "utf8"))
  journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 24)
  writeFileSync(journalPath, JSON.stringify(journal))
  const legacy = runMigrations(dbPath, legacyMigrations)
  legacy.sqlite
    .prepare(
      "INSERT INTO projects (id, repo_path, name, type_id, metadata, created_at, updated_at, last_opened_at) VALUES ('paper-id', '/paper', 'Custom name', 'paper', ?, 1, 1, 1)",
    )
    .run(JSON.stringify({ venue: "Journal" }))
  legacy.sqlite.close()
  const upgraded = runMigrations(dbPath)
  try {
    expect(
      upgraded.sqlite
        .prepare("SELECT name, type_id, metadata FROM projects WHERE id = 'paper-id'")
        .get(),
    ).toEqual({
      name: "Custom name",
      type_id: "manuscript",
      metadata: JSON.stringify({ venue: "Journal" }),
    })
  } finally {
    upgraded.sqlite.close()
  }
})

it("keeps every settings value and agent session through the 0029 settings rebuild", () => {
  const before = join(dataDir, "before-agent-origin")
  cpSync(resolveMigrationsDir(), before, { recursive: true })
  const journalPath = join(before, "meta", "_journal.json")
  const journal = JSON.parse(readFileSync(journalPath, "utf8"))
  journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 29)
  writeFileSync(journalPath, JSON.stringify(journal))
  const legacy = runMigrations(dbPath, before)
  legacy.sqlite
    .prepare(
      `INSERT INTO settings (id, theme, editor_font_family, editor_font_size, terminal_font_family,
        terminal_font_size, agent_presets, confirm_on_quit, keep_running_after_close,
        public_update_channel, worktree_per_agent, editor, notifications, caffeine,
        project_template, known_teams, zotero, updated_at)
       VALUES (1, 'dark', 'Mono A', 15, 'Mono B', 13, '[{"id":"x"}]', 0, 0, 'beta', 1,
        '{"vim":true}', '{"muted":true}', '{"mode":"on"}', '{"projectTypes":[]}',
        '["team"]', '{"userId":"7"}', 4321)`,
    )
    .run()
  legacy.sqlite
    .prepare(
      "INSERT INTO projects (id, repo_path, name, created_at, updated_at, last_opened_at) VALUES ('p', '/p', 'P', 1, 1, 1)",
    )
    .run()
  legacy.sqlite
    .prepare(
      "INSERT INTO agent_sessions (id, session_id, project_id, agent_id, state, updated_at, created_at) VALUES ('a', 's', 'p', 'codex', 'working', 1, 1)",
    )
    .run()
  const stored = legacy.sqlite.prepare("SELECT * FROM settings").all()
  legacy.sqlite.close()

  const upgraded = runMigrations(dbPath)
  try {
    // Later migrations only add columns with their defaults (0032: quit_choice).
    expect(upgraded.sqlite.prepare("SELECT * FROM settings").all()).toEqual(
      stored.map((row) => ({ ...(row as object), quit_choice: "ask" })),
    )
    expect(upgraded.sqlite.prepare("SELECT session_id, origin FROM agent_sessions").all()).toEqual([
      { session_id: "s", origin: "project" },
    ])
  } finally {
    upgraded.sqlite.close()
  }
})

it("the project order migration keeps every project and saves the most recently opened first", () => {
  const before = join(dataDir, "before-project-order")
  cpSync(resolveMigrationsDir(), before, { recursive: true })
  const journalPath = join(before, "meta", "_journal.json")
  const journal = JSON.parse(readFileSync(journalPath, "utf8"))
  journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 33)
  writeFileSync(journalPath, JSON.stringify(journal))
  const legacy = runMigrations(dbPath, before)
  const insert = legacy.sqlite.prepare(
    "INSERT INTO projects (id, repo_path, name, created_at, updated_at, last_opened_at) VALUES (?, ?, ?, 1, 1, ?)",
  )
  insert.run("old", "/old", "Old", 10)
  insert.run("newest", "/newest", "Newest", 30)
  insert.run("middle", "/middle", "Middle", 20)
  legacy.sqlite.close()

  const upgraded = runMigrations(dbPath)
  try {
    expect(
      upgraded.sqlite.prepare("SELECT id, sort_order FROM projects ORDER BY sort_order").all(),
    ).toEqual([
      { id: "newest", sort_order: 0 },
      { id: "middle", sort_order: 1 },
      { id: "old", sort_order: 2 },
    ])
  } finally {
    upgraded.sqlite.close()
  }
})

describe("0036 settings editor default", () => {
  it("keeps stored settings rows and gives new rows the full editor default", () => {
    const before = join(dataDir, "before-editor-default")
    cpSync(resolveMigrationsDir(), before, { recursive: true })
    const journalPath = join(before, "meta", "_journal.json")
    const journal = JSON.parse(readFileSync(journalPath, "utf8"))
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 36)
    writeFileSync(journalPath, JSON.stringify(journal))
    const legacy = runMigrations(dbPath, before)
    legacy.sqlite
      .prepare(
        `INSERT INTO settings (id, theme, editor_font_size, agent_presets, editor, zotero, updated_at)
         VALUES (1, 'dark', 15, '[{"id":"x"}]', '{"vim":true,"papersFolder":"~/P"}', '{"userId":"7"}', 4321)`,
      )
      .run()
    const stored = legacy.sqlite.prepare("SELECT * FROM settings").all()
    legacy.sqlite.close()

    const upgraded = runMigrations(dbPath)
    try {
      expect(upgraded.sqlite.prepare("SELECT * FROM settings").all()).toEqual(stored)
      upgraded.sqlite.prepare("DELETE FROM settings").run()
      upgraded.sqlite.prepare("INSERT INTO settings (id, updated_at) VALUES (1, 1)").run()
      const row = upgraded.sqlite.prepare("SELECT editor FROM settings").get() as {
        editor: string
      }
      expect(Object.keys(JSON.parse(row.editor))).toEqual(
        expect.arrayContaining(["papersFolder", "reportSkill", "autoResearchSkill"]),
      )
    } finally {
      upgraded.sqlite.close()
    }
  })
})

it("backfills chat search for older messages and compressed commands without indexing results", () => {
  const path = join(dataDir, "chats.db")
  const folder = resolveChatMigrationsDir()
  const previous = join(dataDir, "previous")
  cpSync(folder, previous, { recursive: true })
  const journalPath = join(previous, "meta", "_journal.json")
  const journal = JSON.parse(readFileSync(journalPath, "utf8"))
  journal.entries = journal.entries.slice(0, 2)
  writeFileSync(journalPath, JSON.stringify(journal))
  const old = runChatMigrations(path, previous, null)
  old.sqlite.exec(`INSERT INTO chats(id,agent_id,conversation_id,project_path,source,title,created_at,last_activity)
    VALUES('chat','codex','session','/demo','pi-lab','An older conversation',1,3);
    INSERT INTO chat_items(chat_id,id,position,kind,at,text) VALUES
    ('chat','user:one',0,'user',1,'messageprobe'),
    ('chat','thinking:two',1,'thinking',2,'privateprobe')`)
  old.sqlite
    .prepare(`INSERT INTO chat_items(chat_id,id,position,kind,at,tool_input,tool_result)
    VALUES('chat','tool-call:three',2,'tool-call',3,?,?)`)
    .run(gzipSync('{"cmd":"echo commandprobe"}'), gzipSync("resultprobe"))
  old.sqlite.close()
  const upgraded = runChatMigrations(path, folder, "search")
  const { sqlite } = upgraded
  try {
    const found = sqlite
      .prepare("SELECT count(*) FROM chat_search WHERE chat_search MATCH ?")
      .pluck()
    expect(found.get("messageprobe")).toBe(1)
    expect(found.get("commandprobe")).toBe(1)
    expect(found.get("privateprobe OR resultprobe")).toBe(0)
    expect(statSync(preMigrationCopyPath(path, "search")).mode & 0o777).toBe(0o600)
    sqlite.exec("DELETE FROM chats WHERE id='chat'")
    expect(found.get("messageprobe OR commandprobe")).toBe(0)
  } finally {
    sqlite.close()
  }
})

it("lets an existing chat database shrink without losing messages or their search hits", () => {
  const path = join(dataDir, "chats.db")
  const folder = resolveChatMigrationsDir()
  const old = runChatMigrations(path, folder, null).sqlite
  old.exec(`PRAGMA auto_vacuum=NONE; VACUUM;
    INSERT INTO chats(id,agent_id,conversation_id,project_path,source,title,created_at,last_activity)
    VALUES('chat','codex','session','/demo','pi-lab','Older conversation',1,3);
    INSERT INTO chat_items(rowid,chat_id,id,position,kind,at,text) VALUES
    (7,'chat','question',0,'user',1,'messageprobe'),
    (19,'chat','reply',1,'assistant',2,'answerprobe')`)
  old.close()

  const { sqlite } = runChatMigrations(path, folder, "cleanup")
  try {
    expect(sqlite.pragma("auto_vacuum", { simple: true })).toBe(2)
    expect(readdirSync(dataDir).filter((name) => name.startsWith("chats.db."))).toEqual([])
    expect(
      sqlite
        .prepare(`SELECT i.id, i.text FROM chat_search s JOIN chat_items i ON i.rowid=s.rowid
        WHERE chat_search MATCH 'messageprobe OR answerprobe' ORDER BY i.position`)
        .all(),
    ).toEqual([
      { id: "question", text: "messageprobe" },
      { id: "reply", text: "answerprobe" },
    ])
    sqlite.exec("INSERT INTO chat_search(chat_search,rank) VALUES('integrity-check',1)")
  } finally {
    sqlite.close()
  }
})

it("keeps chat data private, independent of local.db and protected by its own journal", () => {
  const path = join(dataDir, "chats.db")
  const folder = resolveChatMigrationsDir()
  const first = runChatMigrations(path, folder, "test")
  first.sqlite.close()
  expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(tableNames(path)).toEqual(
    new Set([
      "chats",
      "chat_items",
      "chat_sessions",
      "deleted_chats",
      "chat_meta",
      "chat_tasks",
      "chat_experiments",
      "chat_handoffs",
      "chat_changes",
      "structured_boundaries",
      "structured_sessions",
      "structured_receipts",
      "chat_search",
      "chat_search_config",
      "chat_search_data",
      "chat_search_idx",
      "chat_search_docsize",
      "__drizzle_migrations",
    ]),
  )
  chmodSync(path, 0o644)
  const next = runChatMigrations(path, folder, "test")
  expect(next.history).toEqual(first.history)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  next.sqlite.exec(
    "PRAGMA auto_vacuum=NONE; VACUUM; UPDATE __drizzle_migrations SET hash='unknown'",
  )
  next.sqlite.close()
  expect(() => runChatMigrations(path, folder, "test")).toThrow(/journal/)
  const rejected = new Database(path, { readonly: true })
  expect(rejected.pragma("auto_vacuum", { simple: true })).toBe(0)
  rejected.close()
  const backup = readdirSync(dataDir).find((name) => name.startsWith("chats.db.backup-"))
  expect(statSync(join(dataDir, backup ?? "")).mode & 0o777).toBe(0o600)
})

it("refuses to override unreadable or unwritable chat data", () => {
  const path = join(dataDir, "chats.db")
  const folder = resolveChatMigrationsDir()
  runChatMigrations(path, folder, null).sqlite.close()
  for (const mode of [0o200, 0o400]) {
    chmodSync(path, mode)
    expect(() => runChatMigrations(path, folder, null)).toThrow(MigrationFailure)
    expect(statSync(path).mode & 0o777).toBe(mode)
  }
})

it("preserves linked chats, source labels and per-chat settings independently of the project", () => {
  const path = join(dataDir, "chats.db")
  const { sqlite } = runChatMigrations(path, resolveChatMigrationsDir(), null)
  try {
    sqlite.exec(`INSERT INTO chats(id,agent_id,conversation_id,project_path,source,source_app,title,created_at,last_activity,working_dir)
 VALUES('a','codex','same','/example','import','Desktop','Example',1,2,'/example/sub');
 INSERT INTO chats(id,agent_id,conversation_id,project_path,source,title,created_at,last_activity,continued_from,tool_limit_bytes)
 VALUES('b','claude-code','same','/example','pi-lab','Next',3,4,'a',65536);
 INSERT INTO chat_tasks(chat_id,task_rel_path,task_id) VALUES('a','tasks.md','one'),('a','other.md','one');
 INSERT INTO chat_experiments(chat_id,experiment_id,source,removed) VALUES('a','run','found',1);
 INSERT INTO chat_handoffs(session_id,source_chat_id,context_path) VALUES('terminal','a','/private/example.txt');`)
    expect(
      sqlite
        .prepare(
          "SELECT project_id,source_app,working_dir,tool_limit_bytes FROM chats WHERE id='a'",
        )
        .get(),
    ).toEqual({
      project_id: null,
      source_app: "Desktop",
      working_dir: "/example/sub",
      tool_limit_bytes: null,
    })
    expect(sqlite.prepare("SELECT count(*) FROM chat_tasks").pluck().get()).toBe(2)
    sqlite.exec("DELETE FROM chats WHERE id='a'")
    expect(sqlite.prepare("SELECT continued_from,tool_limit_bytes FROM chats").get()).toEqual({
      continued_from: null,
      tool_limit_bytes: 65536,
    })
    expect(sqlite.prepare("SELECT count(*) FROM chat_tasks").pluck().get()).toBe(0)
    expect(sqlite.prepare("SELECT count(*) FROM chat_experiments").pluck().get()).toBe(0)
    expect(sqlite.prepare("SELECT context_path FROM chat_handoffs").pluck().get()).toBe(
      "/private/example.txt",
    )
  } finally {
    sqlite.close()
  }
})

it("keeps the original project of legacy routine runs when the workspace or session survives", () => {
  const before = join(dataDir, "before-run-project")
  cpSync(resolveMigrationsDir(), before, { recursive: true })
  const journalPath = join(before, "meta", "_journal.json")
  const journal = JSON.parse(readFileSync(journalPath, "utf8"))
  journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 45)
  writeFileSync(journalPath, JSON.stringify(journal))
  const legacy = runMigrations(dbPath, before)
  legacy.sqlite.exec(`
    INSERT INTO projects(id, repo_path, name, created_at, updated_at, last_opened_at)
      VALUES ('a','/a','A',1,1,1),('b','/b','B',1,1,1);
    INSERT INTO workspaces(id, project_id, name, branch, kind, created_at, updated_at, last_active_at)
      VALUES ('ws','a','main','main','branch',1,1,1);
    INSERT INTO automations(id, project_id, name, agent_id, recurrence_rule, start_at, timezone, created_at, updated_at)
      VALUES ('routine','b','Routine','test','FREQ=DAILY',1,'UTC',1,1);
    INSERT INTO automation_runs(id, automation_id, scheduled_for, workspace_id, created_at)
      VALUES ('first','routine',1,'ws',1),('second','routine',2,NULL,2),('third','routine',3,NULL,3);
    INSERT INTO agent_sessions(id, session_id, project_id, agent_id, workflow_run_id, created_at, updated_at)
      VALUES ('s','s','a','test','second',2,2);
  `)
  legacy.sqlite.close()
  const upgraded = runMigrations(dbPath)
  try {
    expect(
      upgraded.sqlite
        .prepare("SELECT project_id FROM automation_runs ORDER BY scheduled_for")
        .pluck()
        .all(),
    ).toEqual(["a", "a", "b"])
  } finally {
    upgraded.sqlite.close()
  }
})
