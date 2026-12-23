import { statSync } from "node:fs"
import { setImmediate, setTimeout } from "node:timers/promises"
import type Database from "better-sqlite3"

/** Include SQLite's live write log and its shared memory file in the size shown in Settings. */
export function diskSize(db: Database.Database): number {
  return ["", "-wal", "-shm"].reduce(
    (sum, suffix) => sum + (statSync(db.name + suffix, { throwIfNoEntry: false })?.size ?? 0),
    0,
  )
}

/** Wait for other connections asynchronously. Restore the recorder's timeout before yielding. */
async function tryStep(db: Database.Database, step: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const timeout = db.pragma("busy_timeout", { simple: true })
    db.pragma("busy_timeout=0")
    try {
      if (step()) return
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "SQLITE_BUSY")) throw error
    } finally {
      db.pragma(`busy_timeout=${timeout}`)
    }
    await setTimeout(50)
  }
  throw new Error(
    "Chats were removed, but the database is busy. Try Clean up again to free the space.",
  )
}

/**
 * Interleaved chats can leave every page half full and no whole pages to return.
 * Pack the remaining rows together until enough pages are empty. REPLACE preserves their
 * (chat_id, id) and position. Recursive triggers let FTS retire the old rowids.
 * Bound batches by rows and bytes. A result larger than a batch moves on its own.
 */
async function packSharedPages(db: Database.Database, deletedBytes: number): Promise<void> {
  const pageSize = Number(db.pragma("page_size", { simple: true }))
  const target = Math.ceil(deletedBytes / pageSize)
  const free = () => Number(db.pragma("freelist_count", { simple: true }))
  if (deletedBytes < pageSize || free() >= target) return
  const last = db.prepare("SELECT max(rowid) FROM chat_items").pluck().get() as number | null
  if (!last) return
  const batchBytes = 1024 * 1024
  const next = db.prepare<[number, number], { id: number; size: number }>(
    "SELECT rowid AS id, size FROM chat_items WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 256",
  )
  const move = db.prepare(
    "INSERT OR REPLACE INTO chat_items SELECT * FROM chat_items WHERE rowid>? AND rowid<=? ORDER BY rowid",
  )
  let start = 0
  while (start < last && free() < target) {
    let end = start
    let bytes = 0
    for (const row of next.iterate(start, last)) {
      if (end > start && bytes + row.size > batchBytes) break
      bytes += row.size
      end = row.id
    }
    if (end === start) return
    await tryStep(db, () => {
      const recursive = db.pragma("recursive_triggers", { simple: true })
      db.pragma("recursive_triggers=ON")
      try {
        move.run(start, end)
      } finally {
        db.pragma(`recursive_triggers=${recursive}`)
      }
      return true
    })
    start = end
    await setImmediate()
  }
}

/** Bytes deleted since the last successful pass, including individual Delete actions. */
export function pendingBytes(db: Database.Database): number {
  return Number(
    db.prepare("SELECT value FROM chat_meta WHERE key='cleanup-pending-bytes'").pluck().get() ?? 0,
  )
}

/** Return pages freed by deleted chats to the filesystem, yielding between 2 MiB batches. */
export async function reclaimSpace(db: Database.Database): Promise<void> {
  const checkpoint = () => db.pragma("wal_checkpoint(TRUNCATE)", { simple: true }) === 0
  // A reader holding an old snapshot would keep every moved page in the write log.
  await tryStep(db, checkpoint)
  const target = pendingBytes(db)
  await packSharedPages(db, target)
  const pages = Number(db.pragma("freelist_count", { simple: true }))
  for (let remaining = pages; remaining > 0; remaining -= 512) {
    await tryStep(db, () => {
      db.pragma("incremental_vacuum(512)")
      return true
    })
    await setImmediate()
  }
  if (pages > 0 || target > 0) await tryStep(db, checkpoint)
  // Leave any bytes deleted by another window during this pass for the next one.
  if (target > 0) {
    db.prepare("UPDATE chat_meta SET value=value-? WHERE key='cleanup-pending-bytes'").run(target)
    await tryStep(db, checkpoint)
  }
}
