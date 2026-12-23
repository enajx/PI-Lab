/** The data formats the running app has used and a candidate release can read. */
export interface DataCompatibility {
  formatVersion: number
  migrations: History
  /** Absent on releases that never open chats.db. */
  chatMigrations?: History
}

/** Validate public feed metadata before it can authorize replacement of this app. */
function readCompatibility(value: unknown): DataCompatibility | null {
  if (!value || typeof value !== "object") return null
  const candidate = value as Record<string, unknown>
  if (!Number.isSafeInteger(candidate.formatVersion) || Number(candidate.formatVersion) < 1) {
    return null
  }
  const migrations = readHistory(candidate.migrations)
  if (!migrations) return null
  const result: DataCompatibility = { formatVersion: Number(candidate.formatVersion), migrations }
  if ("chatMigrations" in candidate) {
    const chats = readHistory(candidate.chatMigrations)
    if (!chats) return null
    result.chatMigrations = chats
  }
  return result
}

type History = Array<{ hash: string; createdAt: number }>

function readHistory(value: unknown): History | null {
  if (!Array.isArray(value)) return null
  const migrations: History = []
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null
    const migration = entry as Record<string, unknown>
    if (
      typeof migration.hash !== "string" ||
      migration.hash.length === 0 ||
      !Number.isSafeInteger(migration.createdAt) ||
      Number(migration.createdAt) < 1
    ) {
      return null
    }
    migrations.push({ hash: migration.hash, createdAt: Number(migration.createdAt) })
  }
  return migrations
}

function includesHistory(release: History, current: History): boolean {
  return current.every((migration, index) => {
    const expected = release[index]
    return migration.hash === expected?.hash && migration.createdAt === expected.createdAt
  })
}

/** Return a reason to wait, or null when the candidate can read current data. */
export function assessReleaseCompatibility(
  current: DataCompatibility,
  candidate: unknown,
): string | null {
  const release = readCompatibility(candidate)
  if (!release) return "The update is missing valid data compatibility metadata."
  if (release.formatVersion < current.formatVersion) {
    return "The update cannot read this PI Lab data format yet."
  }
  if (
    !includesHistory(release.migrations, current.migrations) ||
    (release.chatMigrations &&
      current.chatMigrations &&
      !includesHistory(release.chatMigrations, current.chatMigrations))
  ) {
    return "The update does not include this PI Lab database migration history yet."
  }
  return null
}
