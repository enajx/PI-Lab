import type Database from "better-sqlite3"

/** Clean up cannot judge a chat's last activity until the importer has read its last batch. */
export const chatOperations: WeakMap<Database.Database, "copy" | "cleanUp"> = new WeakMap()
