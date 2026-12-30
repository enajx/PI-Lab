import { rmSync } from "node:fs"
import { constants, copyFile, mkdtemp, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import Database from "better-sqlite3"
import { type ZoteroFolder, zoteroDatabaseFile, zoteroFolder } from "../../../setup/zotero"

/**
 * Reads the Zotero library from Zotero's own database, for when its local API is turned off
 * or Zotero is closed. Zotero locks the live file, so this opens a private copy and never
 * writes to the Zotero folder. It answers the API paths PI Lab uses with the same JSON, cut
 * down to the parts PI Lab reads. Notes inside files (annotations) and pictures inside notes
 * are left out.
 *
 * The tables are those of userdata.sql in https://github.com/zotero/zotero (Zotero 7 to 11).
 */

export type ZoteroAnswer = { ok: true; data: unknown } | { ok: false; message: string }

const TURN_ON_API =
  "Open Zotero and turn on “Allow other applications on this computer to communicate with Zotero” in Settings → Advanced, then try again."
export const NO_ZOTERO_LIBRARY = `PI Lab found no Zotero library on this computer. ${TURN_ON_API}`
export const UNKNOWN_ZOTERO_LAYOUT = `PI Lab cannot read the library file of this Zotero version. ${TURN_ON_API}`
const ZOTERO_BUSY = "Zotero is saving changes. Try again in a moment."

/** Zotero raises this number when older programs can no longer use its database. */
const NEWEST_COMPATIBILITY = 9
/** Every table and column read below. */
const LAYOUT: Record<string, string[]> = {
  version: ["schema", "version"],
  settings: ["setting", "key", "value"],
  libraries: ["libraryID", "type"],
  groups: ["groupID", "libraryID"],
  items: ["itemID", "itemTypeID", "libraryID", "key", "version", "dateAdded", "dateModified"],
  itemTypesCombined: ["itemTypeID", "typeName"],
  fieldsCombined: ["fieldID", "fieldName"],
  baseFieldMappingsCombined: ["baseFieldID", "fieldID"],
  itemData: ["itemID", "fieldID", "valueID"],
  itemDataValues: ["valueID", "value"],
  itemCreators: ["itemID", "creatorID", "creatorTypeID", "orderIndex"],
  creators: ["creatorID", "firstName", "lastName", "fieldMode"],
  creatorTypes: ["creatorTypeID", "creatorType"],
  itemAttachments: ["itemID", "parentItemID", "linkMode", "contentType", "path"],
  itemNotes: ["itemID", "parentItemID"],
  itemAnnotations: ["itemID"],
  collections: [
    "collectionID",
    "collectionName",
    "parentCollectionID",
    "libraryID",
    "key",
    "version",
  ],
  collectionItems: ["collectionID", "itemID"],
  deletedItems: ["itemID"],
  deletedCollections: ["collectionID"],
}

/** An error whose message is already written for the user. */
class ZoteroReadError extends Error {}

interface Copy {
  source: string
  dir: string
  db: Database.Database
}
let copy: Copy | null = null
let last: Promise<unknown> = Promise.resolve()
let removesAtExit = false

/** Close the private copy and delete it. */
export function removeZoteroCopy(): void {
  if (!copy) return
  copy.db.close()
  rmSync(copy.dir, { recursive: true, force: true })
  copy = null
}

/** Answer one local API path from the database, one request at a time. */
export function readZoteroDatabase(path: string): Promise<ZoteroAnswer> {
  const answer = last.then(async (): Promise<ZoteroAnswer> => {
    try {
      return answerPath(await currentDatabase(), path)
    } catch (error) {
      if (error instanceof ZoteroReadError) return { ok: false, message: error.message }
      const reason = error instanceof Error ? error.message : String(error)
      return { ok: false, message: `PI Lab could not read the Zotero library: ${reason}` }
    }
  })
  last = answer
  return answer
}

function ifMissing(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null
  throw error
}

/** The database with the two files that can hold its newest changes. */
function databaseFiles(folder: ZoteroFolder): string[] {
  const file = zoteroDatabaseFile(folder)
  return [file, `${file}-wal`, `${file}-journal`]
}

/** Changes when any of the database files does. */
async function fingerprint(files: string[]): Promise<string> {
  const info = await Promise.all(files.map((file) => stat(file).catch(ifMissing)))
  if (!info[0]) throw new ZoteroReadError(NO_ZOTERO_LIBRARY)
  return JSON.stringify([files[0], info.map((file) => file && [file.ino, file.size, file.mtimeMs])])
}

/** The open copy, made again when Zotero has changed its files. */
async function currentDatabase(): Promise<Database.Database> {
  const folder = await zoteroFolder()
  if (!folder) throw new ZoteroReadError(NO_ZOTERO_LIBRARY)
  const files = databaseFiles(folder)
  for (let attempt = 0; attempt < 5; attempt++) {
    const source = await fingerprint(files)
    if (copy?.source === source) return copy.db
    removeZoteroCopy()
    const dir = await mkdtemp(join(tmpdir(), "pi-lab-zotero-"))
    let opened = false
    try {
      const names = ["zotero.sqlite", "zotero.sqlite-wal", "zotero.sqlite-journal"]
      for (const [index, file] of files.entries())
        await copyFile(file, join(dir, names[index] ?? ""), constants.COPYFILE_FICLONE).catch(
          ifMissing,
        )
      // Files that changed meanwhile can disagree with each other: copy them again.
      if (source === (await fingerprint(files))) {
        copy = { source, dir, db: openCopy(join(dir, "zotero.sqlite")) }
        opened = true
        if (!removesAtExit) process.once("exit", removeZoteroCopy)
        removesAtExit = true
        return copy.db
      }
    } finally {
      if (!opened) rmSync(dir, { recursive: true, force: true })
    }
    await delay(200)
  }
  throw new ZoteroReadError(ZOTERO_BUSY)
}

/** Open a copy and check that its tables are the ones read here. */
function openCopy(file: string): Database.Database {
  const db = new Database(file)
  try {
    const known = Object.entries(LAYOUT).every(([table, columns]) => {
      const found = db.prepare("SELECT name FROM pragma_table_info(?)").pluck().all(table)
      return columns.every((column) => found.includes(column))
    })
    const compatibility = known
      ? db.prepare("SELECT version FROM version WHERE schema = 'compatibility'").pluck().get()
      : undefined
    if (typeof compatibility !== "number" || compatibility > NEWEST_COMPATIBILITY)
      throw new ZoteroReadError(UNKNOWN_ZOTERO_LAYOUT)
    db.function("contains_text", { deterministic: true }, (value, word) =>
      fold(String(value)).includes(String(word)) ? 1 : 0,
    )
    db.pragma("query_only = ON")
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** Compare text without case and accents. */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
}

const NOT_FOUND: ZoteroAnswer = { ok: false, message: "Not found in the Zotero library." }

function answerPath(db: Database.Database, path: string): ZoteroAnswer {
  const url = new URL(path, "http://localhost")
  const [, kind, id, ...rest] = url.pathname.split("/")
  const library = libraryId(db, kind ?? "", id ?? "")
  if (library === undefined) return NOT_FOUND
  const [area, key, part, top] = rest
  const query = url.searchParams

  if (area === "items") {
    if (!key || key === "top")
      return { ok: true, data: itemList(db, library, "1", [], key === "top", query) }
    const itemID = db
      .prepare("SELECT itemID FROM items WHERE libraryID = ? AND key = ?")
      .pluck()
      .get(library, key)
    if (part === "children") {
      const children = `i.itemID IN (SELECT itemID FROM itemAttachments WHERE parentItemID = ?
        UNION ALL SELECT itemID FROM itemNotes WHERE parentItemID = ?)`
      return {
        ok: true,
        data: itemList(db, library, children, [itemID ?? null, itemID ?? null], false, query),
      }
    }
    if (part === undefined) {
      const [item] = itemID === undefined ? [] : itemRows(db, "i.itemID = ?", [itemID], "")
      return item ? { ok: true, data: item } : NOT_FOUND
    }
  }

  if (area === "collections") {
    if (!key || key === "top") {
      const where = key ? "c.parentCollectionID IS NULL" : "1"
      return { ok: true, data: page(collectionList(db, library, where, []), query) }
    }
    const collectionID = db
      .prepare("SELECT collectionID FROM collections WHERE libraryID = ? AND key = ?")
      .pluck()
      .get(library, key)
    if (collectionID === undefined) return NOT_FOUND
    if (part === undefined)
      return { ok: true, data: collectionRows(db, "c.collectionID = ?", [collectionID])[0] }
    if (part === "collections") {
      const children = collectionList(db, library, "c.parentCollectionID = ?", [collectionID])
      return { ok: true, data: page(children, query) }
    }
    if (part === "items") {
      const direct = "SELECT itemID FROM collectionItems WHERE collectionID = ?"
      const where = `(i.itemID IN (${direct})
        OR i.itemID IN (SELECT itemID FROM itemAttachments WHERE parentItemID IN (${direct}))
        OR i.itemID IN (SELECT itemID FROM itemNotes WHERE parentItemID IN (${direct})))`
      const ids = [collectionID, collectionID, collectionID]
      return { ok: true, data: itemList(db, library, where, ids, top === "top", query) }
    }
  }
  throw new Error(`Unexpected path ${url.pathname}`)
}

/** `/users/0` or the signed-in user's own number is My Library; a group has its own number. */
function libraryId(db: Database.Database, kind: string, id: string): unknown {
  if (kind === "groups")
    return db.prepare("SELECT libraryID FROM groups WHERE groupID = ?").pluck().get(Number(id))
  const user = db
    .prepare("SELECT value FROM settings WHERE setting = 'account' AND key = 'userID'")
    .pluck()
    .get()
  if (id !== "0" && id !== String(user)) return undefined
  return db.prepare("SELECT libraryID FROM libraries WHERE type = 'user'").pluck().get()
}

function page<T>(rows: T[], query: URLSearchParams): T[] {
  const start = Number(query.get("start"))
  const limit = Number(query.get("limit"))
  return rows.slice(start, limit ? start + limit : undefined)
}

/** Items in the trash and their files and notes, annotations, and pictures inside notes. */
const LEFT_OUT = `SELECT itemID FROM deletedItems
  UNION ALL SELECT itemID FROM itemAttachments
    WHERE linkMode = 4 OR parentItemID IN (SELECT itemID FROM deletedItems)
  UNION ALL SELECT itemID FROM itemNotes WHERE parentItemID IN (SELECT itemID FROM deletedItems)
  UNION ALL SELECT itemID FROM itemAnnotations`
const CHILDREN = `SELECT itemID FROM itemAttachments WHERE parentItemID IS NOT NULL
  UNION ALL SELECT itemID FROM itemNotes WHERE parentItemID IS NOT NULL`

/** These fields and the ones that stand for them in some item types, e.g. a case name. */
function fieldIds(names: string[]): string {
  const list = names.map((name) => `'${name}'`).join(", ")
  return `SELECT fieldID FROM fieldsCombined WHERE fieldName IN (${list})
    UNION SELECT m.fieldID FROM baseFieldMappingsCombined m
      JOIN fieldsCombined f ON f.fieldID = m.baseFieldID WHERE f.fieldName IN (${list})`
}

/** One word of Zotero's quick search over title, creator and year. */
const WORD = `(i.key = ? OR i.itemID IN (
  SELECT d.itemID FROM itemData d JOIN itemDataValues v ON v.valueID = d.valueID
    WHERE d.fieldID IN (${fieldIds(["title", "publicationTitle", "shortTitle", "court", "citationKey"])})
      AND contains_text(v.value, ?)
  UNION ALL SELECT d.itemID FROM itemData d JOIN itemDataValues v ON v.valueID = d.valueID
    WHERE d.fieldID IN (${fieldIds(["date"])}) AND contains_text(substr(v.value, 1, 4), ?)
  UNION ALL SELECT ic.itemID FROM itemCreators ic JOIN creators c ON c.creatorID = ic.creatorID
    WHERE contains_text(ifnull(c.firstName, '') || ' ' || ifnull(c.lastName, ''), ?)))`

/** Items under a condition, newest change first, as the API lists them. */
function itemList(
  db: Database.Database,
  library: unknown,
  where: string,
  values: unknown[],
  top: boolean,
  query: URLSearchParams,
) {
  const words = query.get("q")?.match(/"[^"]+"|[^\s"]+/g) ?? []
  const conditions = [
    "i.libraryID = ?",
    where,
    `i.itemID NOT IN (${LEFT_OUT})`,
    ...(top ? [`i.itemID NOT IN (${CHILDREN})`] : []),
    ...words.map(() => WORD),
  ]
  const searched = words.flatMap((quoted) => {
    const word = quoted.replaceAll('"', "")
    return [word, fold(word), fold(word), fold(word)]
  })
  return itemRows(
    db,
    conditions.join(" AND "),
    [library, ...values, ...searched, Number(query.get("limit")) || -1, Number(query.get("start"))],
    "ORDER BY i.dateModified DESC, i.itemID LIMIT ? OFFSET ?",
  )
}

interface ItemRow {
  itemID: number
  key: string
  version: number
  itemType: string
  dateAdded: string
  dateModified: string
  parentItem: string | null
  linkMode: number | null
  contentType: string | null
  path: string | null
}
const LINK_MODES = ["imported_file", "imported_url", "linked_file", "linked_url"]

function itemRows(db: Database.Database, where: string, values: unknown[], order: string) {
  const rows = db
    .prepare<unknown[], ItemRow>(
      `SELECT i.itemID, i.key, i.version, t.typeName AS itemType, i.dateAdded, i.dateModified,
        p.key AS parentItem, a.linkMode, a.contentType, a.path
      FROM items i JOIN itemTypesCombined t ON t.itemTypeID = i.itemTypeID
      LEFT JOIN itemAttachments a ON a.itemID = i.itemID
      LEFT JOIN itemNotes n ON n.itemID = i.itemID
      LEFT JOIN items p ON p.itemID = ifnull(a.parentItemID, n.parentItemID)
      WHERE ${where} ${order}`,
    )
    .all(...values)
  const fields = db.prepare<[number], { name: string; value: unknown }>(
    `SELECT f.fieldName AS name, v.value FROM itemData d
      JOIN fieldsCombined f ON f.fieldID = d.fieldID
      JOIN itemDataValues v ON v.valueID = d.valueID WHERE d.itemID = ?`,
  )
  const creators = db.prepare<
    [number],
    { creatorType: string; firstName: string; lastName: string; fieldMode: number | null }
  >(
    `SELECT t.creatorType, c.firstName, c.lastName, c.fieldMode FROM itemCreators ic
      JOIN creators c ON c.creatorID = ic.creatorID
      JOIN creatorTypes t ON t.creatorTypeID = ic.creatorTypeID
      WHERE ic.itemID = ? ORDER BY ic.orderIndex`,
  )
  const collections = db
    .prepare<[number], string>(
      `SELECT c.key FROM collectionItems ci
        JOIN collections c ON c.collectionID = ci.collectionID WHERE ci.itemID = ?`,
    )
    .pluck()
  return rows.map((row) => ({
    key: row.key,
    version: row.version,
    data: {
      key: row.key,
      version: row.version,
      itemType: row.itemType,
      ...Object.fromEntries(
        fields.all(row.itemID).map(({ name, value }) => [name, fieldText(name, String(value))]),
      ),
      ...(["attachment", "note", "annotation"].includes(row.itemType)
        ? {}
        : {
            creators: creators
              .all(row.itemID)
              .map(({ creatorType, firstName, lastName, fieldMode }) =>
                fieldMode === 1
                  ? { creatorType, name: lastName }
                  : { creatorType, firstName, lastName },
              ),
          }),
      ...(row.linkMode === null ? {} : attachmentFields(row.linkMode, row)),
      ...(row.parentItem
        ? { parentItem: row.parentItem }
        : { collections: collections.all(row.itemID) }),
      dateAdded: isoTime(row.dateAdded),
      dateModified: isoTime(row.dateModified),
    },
  }))
}

function attachmentFields(mode: number, { path, contentType }: ItemRow) {
  const linkMode = LINK_MODES[mode]
  return {
    linkMode,
    contentType: contentType ?? "",
    ...(linkMode === "linked_file" ? { path: path ?? "" } : {}),
    ...(linkMode?.startsWith("imported")
      ? { filename: (path ?? "").replace(/^storage:/, "").replace(/^.*[\\/]/s, "") }
      : {}),
  }
}

/** Zotero stores UTC as `2024-03-01 10:20:30`. */
function isoTime(value: string): string {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(" ", "T")}Z` : value
}

/** Zotero stores a date as `2024-03-00 March 2024`: a sortable date, then the user's own text. */
function fieldText(name: string, value: string): string {
  if (name === "accessDate") return isoTime(value)
  return /date/i.test(name) ? value.replace(/^\d{4}-\d{2}-\d{2} /, "") : value
}

const byName = new Intl.Collator(undefined, { numeric: true })

function collectionList(db: Database.Database, library: unknown, where: string, values: unknown[]) {
  return collectionRows(
    db,
    `c.libraryID = ? AND ${where} AND c.collectionID NOT IN (SELECT collectionID FROM deletedCollections)`,
    [library, ...values],
  ).sort((a, b) => byName.compare(a.data.name, b.data.name))
}

function collectionRows(db: Database.Database, where: string, values: unknown[]) {
  return db
    .prepare<
      unknown[],
      {
        key: string
        version: number
        name: string
        parent: string | null
        items: number
        collections: number
      }
    >(
      `SELECT c.key, c.version, c.collectionName AS name, p.key AS parent,
        (SELECT count(*) FROM collectionItems ci WHERE ci.collectionID = c.collectionID
          AND ci.itemID NOT IN (SELECT itemID FROM deletedItems)) AS items,
        (SELECT count(*) FROM collections s WHERE s.parentCollectionID = c.collectionID
          AND s.collectionID NOT IN (SELECT collectionID FROM deletedCollections)) AS collections
      FROM collections c LEFT JOIN collections p ON p.collectionID = c.parentCollectionID
      WHERE ${where}`,
    )
    .all(...values)
    .map(({ key, version, name, parent, items, collections }) => ({
      key,
      version,
      data: { key, version, name, parentCollection: parent ?? false },
      meta: { numItems: items, numCollections: collections },
    }))
}
