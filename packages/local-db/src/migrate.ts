import { randomUUID } from "node:crypto"
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { type MigrationMeta, readMigrationFiles } from "drizzle-orm/migrator"
import { registerChatSearch } from "./chatSearch"
import * as chatSchema from "./chatTables"
import { resolveDbPath, resolveMigrationsDir } from "./paths"
import * as relations from "./relations"
import * as tables from "./tables"

const schema = { ...tables, ...relations }

export type PiLabDatabase = ReturnType<typeof drizzle<typeof schema>>

export type ChatDatabase = ReturnType<typeof drizzle<typeof chatSchema>>
type Schema = typeof schema | typeof chatSchema
export interface OpenDatabaseResult<S extends Schema = typeof schema> {
  /** Drizzle handle bound to the full schema (tables + relations). */
  db: ReturnType<typeof drizzle<S>>
  /** Underlying better-sqlite3 connection (for pragmas / raw access). */
  sqlite: Database.Database
}

/**
 * Open (creating if needed) the local SQLite database and return a Drizzle
 * handle. Honors `PI_LAB_DATA_DIR` via {@link resolveDbPath}. Foreign keys are
 * enabled and WAL is used for concurrent reader/writer safety.
 */
export function openDatabase(dbPath: string = resolveDbPath()): OpenDatabaseResult {
  return openWithSchema(dbPath, schema)
}

/** Set permissions before SQLite writes any pages or creates a WAL. */
function privateFile(path: string): void {
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || (file.mode & 0o600) !== 0o600) {
      throw new Error("The database must be a file its owner can read and write.")
    }
    fchmodSync(fd, 0o600)
  } finally {
    closeSync(fd)
  }
}

function openWithSchema<S extends Schema>(dbPath: string, schema: S): OpenDatabaseResult<S> {
  mkdirSync(dirname(dbPath), { recursive: true })
  if (schema === chatSchema) privateFile(dbPath)
  const sqlite = new Database(dbPath)
  try {
    // WAL writes the first page. Set up incremental shrinking before that on a new chat file.
    if (schema === chatSchema && sqlite.pragma("page_count", { simple: true }) === 0)
      sqlite.pragma("auto_vacuum = INCREMENTAL")
    sqlite.pragma("journal_mode = WAL")
    sqlite.pragma("synchronous = NORMAL")
    sqlite.pragma("foreign_keys = ON")
    if (schema === chatSchema) registerChatSearch(sqlite)
    const db = drizzle(sqlite, { schema })
    return { db, sqlite }
  } catch (error) {
    sqlite.close()
    throw error
  }
}

/** Drizzle's migration bookkeeping table. */
const JOURNAL_TABLE = "__drizzle_migrations"

interface AppliedMigration {
  hash: string
  created_at: number
}

/** Require the recorded journal to be an exact prefix of the shipped migrations. */
function verifyJournal(sqlite: Database.Database, expected: MigrationMeta[]): number {
  const tables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>
  const hasJournal = tables.some(({ name }) => name === JOURNAL_TABLE)
  const applied = hasJournal
    ? (sqlite
        .prepare(`SELECT hash, created_at FROM ${JOURNAL_TABLE} ORDER BY created_at, rowid`)
        .all() as AppliedMigration[])
    : []
  if (applied.length === 0 && tables.some(({ name }) => name !== JOURNAL_TABLE)) {
    throw new Error(
      "Migration journal is missing or empty for an existing database. Automatic baselining is disabled.",
    )
  }
  for (const [index, entry] of applied.entries()) {
    const migration = expected[index]
    if (
      !migration ||
      entry.hash !== migration.hash ||
      entry.created_at !== migration.folderMillis
    ) {
      throw new Error(
        "Migration journal does not match the shipped migration history. Automatic baselining is disabled.",
      )
    }
  }
  return applied.length
}

/** Read the schema without SQLite internals or migration bookkeeping. */
function schemaSignature(sqlite: Database.Database): string {
  return JSON.stringify(
    sqlite
      .prepare(
        "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name != ? ORDER BY type, name",
      )
      .all(JOURNAL_TABLE),
  )
}

/** Verify schema effects by replaying only the journaled SQL in a disposable database. */
function verifySchema(
  sqlite: Database.Database,
  migrations: MigrationMeta[],
  schema: Schema,
): void {
  const reference = new Database(":memory:")
  try {
    reference.pragma("foreign_keys = ON")
    if (schema === chatSchema) registerChatSearch(reference)
    reference.transaction(() => {
      for (const migration of migrations) {
        for (const statement of migration.sql) reference.exec(statement)
      }
    })()
    if (schemaSignature(sqlite) !== schemaSignature(reference)) {
      throw new Error(
        "Database schema does not match its migration journal. No schema repair was attempted.",
      )
    }
  } finally {
    reference.close()
  }
}

/** A startup failure that preserves the database and reports its safe-copy outcome. */
export class MigrationFailure extends Error {
  readonly dbPath: string
  readonly backupPath: string | null

  constructor(dbPath: string, backupPath: string | null, cause: unknown, backupError: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    const backup = backupPath
      ? `A SQLite-consistent backup is available at ${backupPath}.`
      : `A backup could not be created: ${String(backupError)}. Preserve the database and its -wal and -shm files.`
    super(`Database migration stopped. Original database: ${dbPath}. ${backup}\n${reason}`, {
      cause,
    })
    this.name = "MigrationFailure"
    this.dbPath = dbPath
    this.backupPath = backupPath
  }
}

/** Copy the live SQLite snapshot, including committed WAL pages, without replacing it. */
function preserveFailure(
  sqlite: Database.Database,
  dbPath: string,
  cause: unknown,
): MigrationFailure {
  const destination = `${dbPath}.backup-${Date.now()}-${randomUUID()}`
  let backupPath: string | null = null
  let backupError: unknown = null
  try {
    privateFile(destination)
    sqlite.prepare("VACUUM main INTO ?").run(destination)
    backupPath = destination
  } catch (error) {
    backupError = error
  } finally {
    sqlite.close()
  }
  return new MigrationFailure(dbPath, backupPath, cause, backupError)
}

export interface RunMigrationsResult<S extends Schema = typeof schema>
  extends OpenDatabaseResult<S> {
  /** Kept for the existing status interface; automatic journal recovery is disabled. */
  recovered: boolean
  /** Number of migration tags Drizzle considers applied afterward. */
  appliedCount: number
  /** Applied hashes and timestamps reused by channel compatibility checks. */
  history: Array<{ hash: string; createdAt: number }>
  latestTag: string | null
}

/**
 * Apply generated migrations only from a recognized journal prefix. Unknown
 * states stop with a consistent backup; a failed transaction is never baselined.
 */
export function runMigrations(
  dbPath: string = resolveDbPath(),
  migrationsFolder: string = resolveMigrationsDir(),
): RunMigrationsResult {
  return migrateDatabase(dbPath, migrationsFolder, null, schema)
}

/** How many copies made before migrations are kept (newest first). */
export const PRE_MIGRATION_COPIES_KEPT = 2

/** The copy of `dbPath` made before build `build` applied its migrations. */
export function preMigrationCopyPath(dbPath: string, build: string): string {
  return `${dbPath}.pre-${build}`
}

/**
 * {@link runMigrations} for the server: when the database exists and has
 * migrations pending, first copy it (SQLite-consistent, `VACUUM INTO`) to
 * `<db>.pre-<build>`, so a rollback to the previous version can open it.
 * Keeps the newest {@link PRE_MIGRATION_COPIES_KEPT} copies.
 */
export function runMigrationsWithCopy(
  dbPath: string,
  migrationsFolder: string,
  build: string,
): RunMigrationsResult {
  return migrateDatabase(dbPath, migrationsFolder, build, schema)
}

/** Copy the database before migrations and delete older copies. */
function copyBeforeMigrations(sqlite: Database.Database, dbPath: string, build: string): void {
  const destination = preMigrationCopyPath(dbPath, build)
  rmSync(destination, { force: true })
  privateFile(destination)
  sqlite.prepare("VACUUM main INTO ?").run(destination)
  const dir = dirname(dbPath)
  const prefix = `${basename(dbPath)}.pre-`
  const copies = readdirSync(dir)
    .filter((name) => name.startsWith(prefix))
    .map((name) => join(dir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  for (const old of copies.slice(PRE_MIGRATION_COPIES_KEPT)) rmSync(old, { force: true })
}

/** Apply the chat journal using the same checks and backups as local.db. */
export function runChatMigrations(
  dbPath: string,
  migrationsFolder: string,
  build: string | null,
): RunMigrationsResult<typeof chatSchema> {
  return migrateDatabase(dbPath, migrationsFolder, build, chatSchema)
}

function migrateDatabase<S extends Schema>(
  dbPath: string,
  migrationsFolder: string,
  copyBuild: string | null,
  schema: S,
): RunMigrationsResult<S> {
  let opened: OpenDatabaseResult<S>
  try {
    opened = openWithSchema(dbPath, schema)
  } catch (error) {
    throw new MigrationFailure(
      dbPath,
      null,
      error,
      "the database could not be opened for a consistent copy",
    )
  }
  const { db, sqlite } = opened
  try {
    const migrations = readMigrationFiles({ migrationsFolder })
    const previousCount = verifyJournal(sqlite, migrations)
    verifySchema(sqlite, migrations.slice(0, previousCount), schema)
    let appliedCount = previousCount
    if (previousCount < migrations.length) {
      if (copyBuild !== null && previousCount > 0) copyBeforeMigrations(sqlite, dbPath, copyBuild)
      migrate(db, { migrationsFolder })
      appliedCount = verifyJournal(sqlite, migrations)
      verifySchema(sqlite, migrations, schema)
    }
    // Older chat files need a one-time rebuild to track free pages. Only do this on a
    // verified database, before the server starts recording chats.
    if (schema === chatSchema && sqlite.pragma("auto_vacuum", { simple: true }) !== 2) {
      sqlite.pragma("auto_vacuum = INCREMENTAL")
      if (sqlite.pragma("auto_vacuum", { simple: true }) === 0) {
        sqlite.exec("VACUUM")
        sqlite.pragma("wal_checkpoint(TRUNCATE)")
      }
    }
    const journal = JSON.parse(
      readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
    ) as {
      entries: Array<{ tag: string }>
    }
    return {
      db,
      sqlite,
      recovered: false,
      appliedCount,
      history: migrations
        .slice(0, appliedCount)
        .map(({ hash, folderMillis }) => ({ hash, createdAt: folderMillis })),
      latestTag: journal.entries[appliedCount - 1]?.tag ?? null,
    }
  } catch (error) {
    throw preserveFailure(sqlite, dbPath, error)
  }
}
