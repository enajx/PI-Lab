import { createRequire } from "node:module"
import { join, resolve } from "node:path"

const Database = createRequire(resolve("apps/desktop/package.json"))("better-sqlite3")

/** Inspect a temporary server's saved chat independently of its live chat view. */
export function savedItems(
  dataDir: string,
): Array<{ kind: string; text: string | null; tool_result: Buffer | null }> {
  const db = new Database(join(dataDir, "chats.db"), { readonly: true })
  try {
    return db.prepare("SELECT kind,text,tool_result FROM chat_items ORDER BY position").all()
  } finally {
    db.close()
  }
}
