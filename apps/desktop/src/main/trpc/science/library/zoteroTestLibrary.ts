import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import Database from "better-sqlite3"

/**
 * A made-up Zotero library in Zotero's own database layout, for tests of reading it directly.
 * Tables, columns and values follow userdata.sql of Zotero 7.0 (schema 123); tables that hold
 * nothing PI Lab reads are left out.
 */

const TABLES = `
CREATE TABLE version (schema TEXT PRIMARY KEY, version INT NOT NULL);
CREATE TABLE settings (setting TEXT, key TEXT, value, PRIMARY KEY (setting, key));
CREATE TABLE libraries (libraryID INTEGER PRIMARY KEY, type TEXT NOT NULL, editable INT NOT NULL,
  filesEditable INT NOT NULL, version INT NOT NULL DEFAULT 0);
CREATE TABLE groups (groupID INTEGER PRIMARY KEY, libraryID INT NOT NULL UNIQUE,
  name TEXT NOT NULL, description TEXT NOT NULL, version INT NOT NULL);
CREATE TABLE itemTypesCombined (itemTypeID INT NOT NULL PRIMARY KEY, typeName TEXT NOT NULL,
  display INT DEFAULT 1 NOT NULL, custom INT NOT NULL);
CREATE TABLE fieldsCombined (fieldID INT NOT NULL PRIMARY KEY, fieldName TEXT NOT NULL,
  label TEXT, fieldFormatID INT, custom INT NOT NULL);
CREATE TABLE baseFieldMappingsCombined (itemTypeID INT, baseFieldID INT, fieldID INT,
  PRIMARY KEY (itemTypeID, baseFieldID, fieldID));
CREATE TABLE creatorTypes (creatorTypeID INTEGER PRIMARY KEY, creatorType TEXT);
CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INT NOT NULL,
  dateAdded TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  dateModified TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  clientDateModified TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  libraryID INT NOT NULL, key TEXT NOT NULL, version INT NOT NULL DEFAULT 0,
  synced INT NOT NULL DEFAULT 0, UNIQUE (libraryID, key));
CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value UNIQUE);
CREATE TABLE itemData (itemID INT, fieldID INT, valueID, PRIMARY KEY (itemID, fieldID));
CREATE TABLE itemNotes (itemID INTEGER PRIMARY KEY, parentItemID INT, note TEXT, title TEXT);
CREATE TABLE itemAttachments (itemID INTEGER PRIMARY KEY, parentItemID INT, linkMode INT,
  contentType TEXT, charsetID INT, path TEXT);
CREATE TABLE itemAnnotations (itemID INTEGER PRIMARY KEY, parentItemID INT NOT NULL,
  type INTEGER NOT NULL, text TEXT);
CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT,
  fieldMode INT, UNIQUE (lastName, firstName, fieldMode));
CREATE TABLE itemCreators (itemID INT NOT NULL, creatorID INT NOT NULL,
  creatorTypeID INT NOT NULL DEFAULT 1, orderIndex INT NOT NULL DEFAULT 0,
  PRIMARY KEY (itemID, creatorID, creatorTypeID, orderIndex), UNIQUE (itemID, orderIndex));
CREATE TABLE collections (collectionID INTEGER PRIMARY KEY, collectionName TEXT NOT NULL,
  parentCollectionID INT DEFAULT NULL, libraryID INT NOT NULL, key TEXT NOT NULL,
  version INT NOT NULL DEFAULT 0, UNIQUE (libraryID, key));
CREATE TABLE collectionItems (collectionID INT NOT NULL, itemID INT NOT NULL,
  orderIndex INT NOT NULL DEFAULT 0, PRIMARY KEY (collectionID, itemID));
CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY,
  dateDeleted DEFAULT CURRENT_TIMESTAMP NOT NULL);
CREATE TABLE deletedCollections (collectionID INTEGER PRIMARY KEY,
  dateDeleted DEFAULT CURRENT_TIMESTAMP NOT NULL);
INSERT INTO version VALUES ('userdata', 123), ('compatibility', 7);
INSERT INTO settings VALUES ('account', 'userID', 770077);
INSERT INTO libraries (libraryID, type, editable, filesEditable) VALUES
  (1, 'user', 1, 1), (2, 'group', 1, 1);
INSERT INTO groups VALUES (42, 2, 'Reading group', '', 1);
INSERT INTO itemTypesCombined VALUES (1, 'annotation', 1, 0), (3, 'attachment', 1, 0),
  (8, 'case', 1, 0), (22, 'journalArticle', 1, 0), (28, 'note', 1, 0);
INSERT INTO fieldsCombined (fieldID, fieldName, custom) VALUES (1, 'title', 0),
  (2, 'abstractNote', 0), (6, 'date', 0), (13, 'url', 0), (14, 'accessDate', 0),
  (38, 'publicationTitle', 0), (58, 'caseName', 0), (59, 'DOI', 0), (69, 'dateDecided', 0);
INSERT INTO baseFieldMappingsCombined VALUES (8, 1, 58), (8, 6, 69);
INSERT INTO creatorTypes VALUES (8, 'author'), (10, 'editor');
`

export interface ZoteroItem {
  library: "user" | "group"
  key: string
  type: "journalArticle" | "case" | "attachment" | "note" | "annotation"
  modified: string
  fields: Record<string, string>
  creators: { first: string; last: string }[]
  parent: string | null
  file: { linkMode: number; contentType: string; path: string } | null
  collections: string[]
}

const PLAIN: ZoteroItem = {
  library: "user",
  key: "",
  type: "journalArticle",
  modified: "2024-05-01 10:00:00",
  fields: {},
  creators: [],
  parent: null,
  file: null,
  collections: [],
}

/** Add one item the way Zotero stores it. Only the given parts differ from an empty article. */
export function addZoteroItem(db: Database.Database, given: Partial<ZoteroItem>): void {
  const item = { ...PLAIN, ...given }
  const idOf = (table: string, id: string, key: string) =>
    db.prepare(`SELECT ${id} FROM ${table} WHERE key = ?`).pluck().get(key)
  const { lastInsertRowid: itemID } = db
    .prepare(
      `INSERT INTO items (itemTypeID, dateAdded, dateModified, libraryID, key, version)
        SELECT itemTypeID, '2024-01-02 03:04:05', ?, ?, ?, 7 FROM itemTypesCombined
        WHERE typeName = ?`,
    )
    .run(item.modified, item.library === "user" ? 1 : 2, item.key, item.type)
  for (const [name, value] of Object.entries(item.fields)) {
    db.prepare("INSERT OR IGNORE INTO itemDataValues (value) VALUES (?)").run(value)
    db.prepare(
      `INSERT INTO itemData SELECT ?, fieldID, valueID FROM fieldsCombined, itemDataValues
        WHERE fieldName = ? AND value = ?`,
    ).run(itemID, name, value)
  }
  for (const [index, { first, last }] of item.creators.entries()) {
    // Zotero marks a one-part name, such as an organisation, with fieldMode 1.
    const { lastInsertRowid } = db
      .prepare("INSERT INTO creators (firstName, lastName, fieldMode) VALUES (?, ?, ?)")
      .run(first, last, first ? 0 : 1)
    db.prepare("INSERT INTO itemCreators VALUES (?, ?, 8, ?)").run(itemID, lastInsertRowid, index)
  }
  const parent = item.parent && idOf("items", "itemID", item.parent)
  if (item.file)
    db.prepare(
      "INSERT INTO itemAttachments (itemID, parentItemID, linkMode, contentType, path) VALUES (?, ?, ?, ?, ?)",
    ).run(itemID, parent, item.file.linkMode, item.file.contentType, item.file.path)
  if (item.type === "note")
    db.prepare("INSERT INTO itemNotes VALUES (?, ?, '<p>Tides</p>', 'Tides')").run(itemID, parent)
  if (item.type === "annotation")
    db.prepare("INSERT INTO itemAnnotations VALUES (?, ?, 1, 'Marked')").run(itemID, parent)
  for (const key of item.collections)
    db.prepare("INSERT INTO collectionItems VALUES (?, ?, 0)").run(
      idOf("collections", "collectionID", key),
      itemID,
    )
}

const pdf = "application/pdf"

/**
 * Make `<dataDir>/zotero.sqlite`: papers with stored, linked and web attachments, notes,
 * subcollections, a group library, and trashed items and collections. Returns it open, as Zotero
 * holds it.
 */
export function writeZoteroLibrary(dataDir: string): Database.Database {
  mkdirSync(join(dataDir, "storage", "PDFSTOR2"), { recursive: true })
  writeFileSync(join(dataDir, "storage", "PDFSTOR2", "survey.pdf"), "%PDF-1.4 survey")
  const db = new Database(join(dataDir, "zotero.sqlite"))
  db.exec(TABLES)
  db.exec(`INSERT INTO collections (collectionID, collectionName, parentCollectionID, libraryID, key)
    VALUES (1, 'Field studies', NULL, 1, 'FIELDS22'), (2, 'Birds', 1, 1, 'BIRDS222'),
      (3, 'Study 10', NULL, 1, 'STUDY222'), (4, 'Study 2', NULL, 1, 'STUDY333'),
      (5, 'Old', NULL, 1, 'TRASHED2'), (6, 'Shared', NULL, 2, 'SHARED22');
    INSERT INTO deletedCollections (collectionID) VALUES (5);`)
  addZoteroItem(db, {
    key: "PAPER222",
    modified: "2024-05-03 10:00:00",
    fields: {
      title: "Coastal survey",
      abstractNote: "Tides and dunes.",
      date: "2024-03-00 March 2024",
      publicationTitle: "Shoreline Letters",
      DOI: "10.1234/coast",
      url: "https://example.org/coast",
      accessDate: "2024-04-01 08:09:10",
    },
    creators: [
      { first: "Avery", last: "Moss" },
      { first: "", last: "Tide Group" },
    ],
    collections: ["FIELDS22"],
  })
  const child = { type: "attachment", parent: "PAPER222" } as const
  addZoteroItem(db, {
    ...child,
    key: "PDFSTOR2",
    fields: { title: "Full text" },
    file: { linkMode: 0, contentType: pdf, path: "storage:survey.pdf" },
  })
  addZoteroItem(db, {
    ...child,
    key: "PDFLINK2",
    fields: { title: "Report" },
    file: { linkMode: 2, contentType: pdf, path: "attachments:reports/linked.pdf" },
  })
  addZoteroItem(db, {
    ...child,
    key: "WEBLINK2",
    file: { linkMode: 3, contentType: "text/html", path: "" },
  })
  addZoteroItem(db, { key: "NOTE2222", type: "note", parent: "PAPER222" })
  addZoteroItem(db, {
    key: "PICTURE2",
    type: "attachment",
    parent: "NOTE2222",
    file: { linkMode: 4, contentType: "image/png", path: "storage:image.png" },
  })
  addZoteroItem(db, { key: "MARKED22", type: "annotation", parent: "PDFSTOR2" })
  addZoteroItem(db, {
    key: "PAPER333",
    modified: "2024-05-02 10:00:00",
    fields: { title: "Émigré birds", date: "2019-00-00 2019" },
    creators: [{ first: "Jo", last: "Fenn" }],
    collections: ["BIRDS222"],
  })
  addZoteroItem(db, {
    key: "CASE2222",
    type: "case",
    fields: { caseName: "Harbour v. Dunes", dateDecided: "1987-02-01 1 Feb 1987" },
  })
  addZoteroItem(db, {
    key: "TRASHED2",
    fields: { title: "Coastal draft" },
    collections: ["FIELDS22"],
  })
  addZoteroItem(db, {
    key: "TRASHPDF",
    type: "attachment",
    parent: "TRASHED2",
    file: { linkMode: 0, contentType: pdf, path: "storage:draft.pdf" },
  })
  db.exec("INSERT INTO deletedItems (itemID) SELECT itemID FROM items WHERE key = 'TRASHED2'")
  addZoteroItem(db, {
    library: "group",
    key: "GROUP222",
    fields: { title: "Group paper" },
    collections: ["SHARED22"],
  })
  return db
}

/** Write Zotero's settings in the default profile under `home`, next to an older profile. */
export function writeZoteroSettings(
  home: string,
  settings: Record<string, string | boolean>,
): void {
  const root =
    process.platform === "darwin"
      ? join(home, "Library", "Application Support", "Zotero")
      : process.platform === "win32"
        ? join(home, "AppData", "Roaming", "Zotero", "Zotero")
        : join(home, ".zotero", "zotero")
  mkdirSync(join(root, "Profiles", "used.default"), { recursive: true })
  writeFileSync(
    join(root, "profiles.ini"),
    "[General]\nStartWithLastProfile=1\n\n[Profile0]\nName=default\nIsRelative=1\nPath=Profiles/used.default\nDefault=1\n\n[Profile1]\nName=older\nIsRelative=1\nPath=Profiles/older\n",
  )
  writeFileSync(
    join(root, "Profiles", "used.default", "prefs.js"),
    `// Mozilla User Preferences\nuser_pref("extensions.zotero.httpServer.localAPI.enabled", false);\n${Object.entries(
      settings,
    )
      .map(([name, value]) => `user_pref("extensions.zotero.${name}", ${JSON.stringify(value)});\n`)
      .join("")}`,
  )
}
