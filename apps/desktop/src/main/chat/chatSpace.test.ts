import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveChatMigrationsDir, runChatMigrations } from "@pi-lab/local-db"
import Database from "better-sqlite3"
import { expect, onTestFinished, test } from "vitest"
import { diskSize, reclaimSpace } from "./chatSpace"

/** Put a large old chat before a smaller one so shrinking has to move live pages. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pi-lab-chat-space-"))
  const path = join(dir, "chats.db")
  const { sqlite: db } = runChatMigrations(path, resolveChatMigrationsDir(), null)
  onTestFinished(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.exec(`INSERT INTO chats(id,agent_id,conversation_id,project_path,source,title,created_at,last_activity)
    VALUES('old','codex','one','/demo','pi-lab','Old',1,1),
          ('keep','codex','two','/demo','pi-lab','Keep',2,2);
    INSERT INTO chat_items(chat_id,id,position,kind,at,tool_result)
      VALUES('old','x',0,'tool-call',1,zeroblob(8388608));
    INSERT INTO chat_items(chat_id,id,position,kind,at,text)
      VALUES('keep','y',0,'user',2,'retainedprobe')`)
  db.pragma("wal_checkpoint(TRUNCATE)")
  return db
}

test("clean up returns space to disk while letting the server save other chats", async () => {
  const db = fixture()
  const before = diskSize(db)
  db.exec("DELETE FROM chats WHERE id='old'")
  const bytes = ["", "-wal", "-shm"].map((suffix) => statSync(db.name + suffix).size)
  expect(diskSize(db)).toBe(bytes.reduce((a, b) => a + b))
  const order: string[] = []
  const save = new Promise<void>((resolve) =>
    setImmediate(() => {
      db.exec(
        "INSERT INTO chat_items(chat_id,id,position,kind,at,text) VALUES('keep','z',1,'assistant',3,'liveprobe')",
      )
      order.push("saved")
      resolve()
    }),
  )
  await reclaimSpace(db)
  order.push("finished")
  await save
  expect(order).toEqual(["saved", "finished"])
  expect(diskSize(db)).toBeLessThan(before - 7 * 1024 * 1024)
  expect(statSync(`${db.name}-wal`).size).toBe(0)
  expect(
    db
      .prepare(
        "SELECT body FROM chat_search WHERE chat_search MATCH 'liveprobe OR retainedprobe' ORDER BY rowid",
      )
      .pluck()
      .all(),
  ).toEqual(["retainedprobe", "liveprobe"])
})

test("clean up reports a held reader and can return the space once the reader finishes", async () => {
  const db = fixture()
  const reader = new Database(db.name, { readonly: true })
  const before = diskSize(db)
  db.pragma("busy_timeout=37")
  try {
    reader.exec("BEGIN; SELECT * FROM chats")
    db.exec("DELETE FROM chats WHERE id='old'")
    await expect(reclaimSpace(db)).rejects.toThrow(/chats.*removed.*space/i)
    expect(db.pragma("busy_timeout", { simple: true })).toBe(37)
    expect(db.prepare("SELECT id FROM chats").pluck().all()).toEqual(["keep"])
  } finally {
    reader.close()
  }
  await reclaimSpace(db)
  expect(diskSize(db)).toBeLessThan(before - 7 * 1024 * 1024)
  expect(db.pragma("busy_timeout", { simple: true })).toBe(37)
})
