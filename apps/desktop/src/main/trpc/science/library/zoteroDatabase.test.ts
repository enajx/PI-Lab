// Tests of the local Zotero library without its local API, through the science.library
// router: a synthetic database in Zotero's layout on disk, and only Zotero's HTTP replaced.
import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { readlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ZoteroSource } from "@pi-lab/local-db"
import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { HttpFetch } from "../../context"
import { createHarness, FAKE_AGENT, type Harness } from "../../testHarness"
import { zoteroGet } from "./library"
import { parseZoteroCollections, parseZoteroItems } from "./parse"
import { parseZoteroAttachments } from "./zoteroAttachments"
import { removeZoteroCopy } from "./zoteroDatabase"
import { addZoteroItem, writeZoteroLibrary, writeZoteroSettings } from "./zoteroTestLibrary"

const TURN_ON = /turn on “Allow other applications .*” in Settings → Advanced, then try again/

/** Zotero is open, with its local API turned off, as after a normal install. */
const apiOff: HttpFetch = async (input) =>
  String(input).endsWith("/connector/ping")
    ? new Response("Zotero is running")
    : new Response("Local API is not enabled", { status: 403 })
const closed: HttpFetch = async () => {
  throw new TypeError("fetch failed")
}

let h: Harness
let home: string
let httpFetch: HttpFetch
/** Zotero's own connection to its database. */
let zotero: Database.Database | null

beforeEach(async () => {
  httpFetch = apiOff
  zotero = null
  h = await createHarness([FAKE_AGENT], {
    git: false,
    daemon: "lazy",
    httpFetch: (input, init) => httpFetch(input, init),
  })
  home = join(h.dataDir, "home")
  mkdirSync(home)
  vi.stubEnv("PI_LAB_TEST_ZOTERO_HOME", home)
})

afterEach(async () => {
  zotero?.close()
  removeZoteroCopy()
  vi.unstubAllEnvs()
  await h.dispose()
})

const copies = (): string[] => readdirSync(tmpdir()).filter((n) => n.startsWith("pi-lab-zotero-"))
const local: ZoteroSource = { kind: "zotero", mode: "local", libraryType: "user", libraryId: "0" }
const get = async (path: string, source: ZoteroSource): Promise<unknown> => {
  const answer = await zoteroGet(httpFetch, source, path)
  if (!answer.ok) throw Error(answer.message)
  return answer.data
}
const keys = (rows: unknown): string[] => (rows as { key: string }[]).map((row) => row.key)

describe.each([
  ["open with its API off", apiOff, true],
  ["closed", closed, false],
])("Zotero %s", (_name, fetcher, running) => {
  beforeEach(() => {
    httpFetch = fetcher
    zotero = writeZoteroLibrary(join(home, "Zotero"))
  })

  test("the card says ready, and connect, browse and search work", async () => {
    const api = h.caller.science.library
    expect(await api.detectLocal()).toEqual({ reachable: true, running, installed: true })
    expect(await api.connect({ kind: "zotero", mode: "local" })).toMatchObject({ connected: true })

    const all = await api.listItems({})
    if (!all.ok) throw Error(all.message)
    // Newest change first, without children, trash, or the group library.
    expect(all.items.map((item) => item.id)).toEqual(["PAPER222", "PAPER333", "CASE2222"])
    expect(all.items[0]).toEqual({
      id: "PAPER222",
      title: "Coastal survey",
      authors: ["Avery Moss", "Tide Group"],
      year: 2024,
      itemType: "journalArticle",
      doi: "10.1234/coast",
      url: "https://example.org/coast",
      abstract: "Tides and dunes.",
    })
    const second = await api.listItems({ limit: 1, start: 1 })
    expect(second.ok && second.items.map((item) => item.id)).toEqual(["PAPER333"])

    const found = async (query: string) => {
      const result = await api.listItems({ query })
      return result.ok ? result.items.map((item) => item.id) : result.message
    }
    expect(await found("COASTAL moss 2024")).toEqual(["PAPER222"])
    expect(await found("emigre")).toEqual(["PAPER333"])
    expect(await found('"harbour v."')).toEqual(["CASE2222"])
    expect(await found("1987")).toEqual(["CASE2222"])
    expect(await found("shoreline")).toEqual(["PAPER222"])
    expect(await found("coastal birds")).toEqual([])
    expect(await found("100%")).toEqual([])

    expect(await api.listCollections()).toEqual({
      ok: true,
      collections: [
        { key: "FIELDS22", name: "Field studies", itemCount: 1, subcollectionCount: 1 },
        { key: "STUDY333", name: "Study 2", itemCount: 0, subcollectionCount: 0 },
        { key: "STUDY222", name: "Study 10", itemCount: 0, subcollectionCount: 0 },
      ],
    })
    expect(await api.listCollections({ parentKey: "FIELDS22" })).toMatchObject({
      collections: [{ key: "BIRDS222", name: "Birds" }],
    })
    const tree = await api.listCollections({ all: true })
    expect(tree.ok && tree.collections.map(({ key, parentKey }) => [key, parentKey])).toEqual([
      ["BIRDS222", "FIELDS22"],
      ["FIELDS22", undefined],
      ["STUDY333", undefined],
      ["STUDY222", undefined],
    ])
    expect(await api.getCollection({ key: "BIRDS222" })).toMatchObject({ name: "Birds" })
    const scoped = await api.listItems({ collectionKey: "FIELDS22" })
    expect(scoped.ok && scoped.items.map((item) => item.id)).toEqual(["PAPER222"])
  })

  test("a project connects a collection with its stored and linked files", async () => {
    const reports = join(home, "Papers", "reports")
    mkdirSync(reports, { recursive: true })
    const linked = join(reports, "linked.pdf")
    writeFileSync(linked, "linked")
    writeZoteroSettings(home, { baseAttachmentPath: join(home, "Papers") })
    const api = h.caller.science.library
    await api.connect({ kind: "zotero", mode: "local" })
    const projectId = (await h.caller.projects.open({ path: h.repoDir })).id
    const { files, missing } = await api.saveProjectZotero({ projectId, keys: ["FIELDS22"] })
    expect(missing).toBe(0)
    expect(files.map(({ filename, title }) => [filename, title]).sort()).toEqual([
      ["linked.pdf", "Coastal survey"],
      ["survey.pdf", "Coastal survey"],
    ])
    const stored = join(home, "Zotero", "storage", "PDFSTOR2", "survey.pdf")
    const targets = await Promise.all(files.map((file) => readlink(file.path)))
    expect(targets.sort()).toEqual([linked, stored].sort())

    // Without a stored copy the item's best file is the linked one.
    expect(await api.resolveFile({ itemId: "PAPER222" })).toMatchObject({ path: stored })
    renameSync(stored, `${stored}.moved`)
    expect(await api.resolveFile({ itemId: "PAPER222" })).toMatchObject({ reason: "no-local-file" })
    expect(await api.refreshProjectZotero({ projectId })).toMatchObject({ missing: 1 })
  })
})

describe("the copy of the database", () => {
  test("gives the same JSON as the local API for every path in use", async () => {
    zotero = writeZoteroLibrary(join(home, "Zotero"))
    /** What Zotero's local API answers for this library, as written by toResponseJSON() in Zotero. */
    const library = { type: "user", id: 770077, name: "My Library", links: {} }
    const base = { library, links: { self: {} } }
    const times = { dateAdded: "2024-01-02T03:04:05Z", dateModified: "2024-05-01T10:00:00Z" }
    const paper = {
      ...base,
      key: "PAPER222",
      version: 7,
      meta: { creatorSummary: "Moss and Tide Group", parsedDate: "2024-03", numChildren: 4 },
      data: {
        ...times,
        key: "PAPER222",
        version: 7,
        itemType: "journalArticle",
        title: "Coastal survey",
        abstractNote: "Tides and dunes.",
        date: "March 2024",
        publicationTitle: "Shoreline Letters",
        DOI: "10.1234/coast",
        url: "https://example.org/coast",
        accessDate: "2024-04-01T08:09:10Z",
        creators: [
          { firstName: "Avery", lastName: "Moss", creatorType: "author" },
          { name: "Tide Group", creatorType: "author" },
        ],
        tags: [],
        collections: ["FIELDS22"],
        relations: {},
        dateModified: "2024-05-03T10:00:00Z",
      },
    }
    const child = { version: 7, parentItem: "PAPER222", tags: [], relations: {}, ...times }
    const attachment = (key: string, fields: Record<string, unknown>) => ({
      ...base,
      key,
      version: 7,
      meta: { numChildren: 0 },
      data: { ...child, key, itemType: "attachment", charset: "", ...fields },
    })
    const children = [
      attachment("PDFSTOR2", {
        title: "Full text",
        linkMode: "imported_file",
        contentType: "application/pdf",
        filename: "survey.pdf",
        md5: null,
        mtime: null,
      }),
      attachment("PDFLINK2", {
        title: "Report",
        linkMode: "linked_file",
        contentType: "application/pdf",
        path: "attachments:reports/linked.pdf",
      }),
      attachment("WEBLINK2", { linkMode: "linked_url", contentType: "text/html" }),
      {
        ...base,
        key: "NOTE2222",
        version: 7,
        meta: { numChildren: 0 },
        data: { ...child, key: "NOTE2222", itemType: "note", note: "<p>Tides</p>" },
      },
    ]
    const collection = {
      ...base,
      key: "BIRDS222",
      version: 0,
      meta: { numCollections: 0, numItems: 1 },
      data: {
        key: "BIRDS222",
        version: 0,
        name: "Birds",
        parentCollection: "FIELDS22",
        relations: {},
      },
    }
    const responses: Record<string, unknown> = {
      "/users/0/items?limit=1": [paper],
      "/users/0/items/top?limit=1&start=0&sort=dateModified": [paper],
      "/users/0/items/top?limit=50&start=0&sort=dateModified&q=coastal": [paper],
      "/users/0/items/PAPER222": paper,
      "/users/0/items/PAPER222/children": children,
      "/users/0/collections/FIELDS22/items?limit=100&start=0": [paper, ...children],
      "/users/0/collections/FIELDS22/items/top?limit=100&start=0": [paper],
      "/users/0/collections/FIELDS22/collections?limit=100&sort=title&start=0": [collection],
      "/users/0/collections/BIRDS222": collection,
    }
    for (const [path, api] of Object.entries(responses)) {
      const direct = await get(path, local)
      // Each value read from the database is the one the API gives.
      expect(api, path).toMatchObject(direct as object)
      const list = (data: unknown) => (Array.isArray(data) ? data : [data])
      for (const parse of [parseZoteroItems, parseZoteroAttachments, parseZoteroCollections])
        expect(parse(list(direct)), path).toEqual(parse(list(api)))
    }
    expect(keys(await get("/users/0/collections/top?limit=100&sort=title", local))).toEqual([
      "FIELDS22",
      "STUDY333",
      "STUDY222",
    ])
    expect(keys(await get("/users/0/collections?limit=2&start=3", local))).toEqual(["STUDY222"])
    // The signed-in user's number is the same library, a group is another one.
    expect(keys(await get("/users/770077/items/top", local))).toHaveLength(3)
    expect(keys(await get("/groups/42/items/top", local))).toEqual(["GROUP222"])
    await expect(get("/groups/7/items/top", local)).rejects.toThrow("Not found")
    await expect(get("/users/0/items/NOTTHERE", local)).rejects.toThrow("Not found")
    await expect(get("/users/0/collections/NOTTHERE/items", local)).rejects.toThrow("Not found")
  })

  test("reads a library that Zotero has locked, with its newest changes, and never writes to it", async () => {
    const dir = join(home, "Zotero")
    const library = writeZoteroLibrary(dir)
    zotero = library
    // Zotero 7 keeps the file locked. Newer versions also keep recent changes in a -wal file.
    library.pragma("locking_mode = EXCLUSIVE")
    library.pragma("journal_mode = WAL")
    addZoteroItem(library, {
      key: "NEWEST22",
      modified: "2024-06-01 10:00:00",
      fields: { title: "Just added" },
    })
    const reader = new Database(join(dir, "zotero.sqlite"), { timeout: 0 })
    expect(() => reader.prepare("SELECT * FROM items").all()).toThrow(/locked/)
    reader.close()
    const state = () =>
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map(({ parentPath, name }) => [
          name,
          createHash("sha256")
            .update(readFileSync(join(parentPath, name)))
            .digest("hex"),
        ])
    const before = state()
    expect(keys(await get("/users/0/items/top", local))[0]).toBe("NEWEST22")
    expect(state()).toEqual(before)
  })

  test("is used again until Zotero saves a change, and is removed afterwards", async () => {
    zotero = writeZoteroLibrary(join(home, "Zotero"))
    const others = new Set(copies())
    const mine = () => copies().filter((name) => !others.has(name))
    await Promise.all([get("/users/0/items/top", local), get("/users/0/collections/top", local)])
    const [first] = mine()
    expect(mine()).toHaveLength(1)
    await get("/users/0/items/PAPER222", local)
    expect(mine()).toEqual([first])
    addZoteroItem(zotero, { key: "NEWEST22", modified: "2024-06-01 10:00:00" })
    expect(keys(await get("/users/0/items/top", local))[0]).toBe("NEWEST22")
    expect(mine()).toHaveLength(1)
    expect(mine()).not.toEqual([first])
    removeZoteroCopy()
    expect(mine()).toEqual([])
  })

  test("is not made while the local API answers", async () => {
    zotero = writeZoteroLibrary(join(home, "Zotero"))
    httpFetch = async () => Response.json([])
    const before = copies()
    expect(await h.caller.science.library.detectLocal()).toMatchObject({ reachable: true })
    expect(await get("/users/0/items/top", local)).toEqual([])
    expect(copies()).toEqual(before)
  })

  test("comes from the folder set in Zotero when the library was moved", async () => {
    const moved = join(home, 'Moved "data" é')
    zotero = writeZoteroLibrary(moved)
    writeZoteroSettings(home, { useDataDir: true, dataDir: moved })
    const api = h.caller.science.library
    await api.connect({ kind: "zotero", mode: "local" })
    expect(await api.resolveFile({ itemId: "PAPER222" })).toMatchObject({
      path: join(moved, "storage", "PDFSTOR2", "survey.pdf"),
    })
    expect(await api.resolveFile({ itemId: "PDFSTOR2" })).toMatchObject({ ok: true })
  })
})

describe("no readable library", () => {
  test.each([
    ["open", apiOff, true],
    ["not there", closed, false],
  ])("Zotero %s: says that none was found and what to do", async (_name, fetcher, running) => {
    httpFetch = fetcher
    const api = h.caller.science.library
    const state = await api.detectLocal()
    expect(state).toMatchObject({ reachable: false, running })
    expect(state.help).toMatch(/found no Zotero library on this computer/)
    expect(state.help).toMatch(TURN_ON)
    await expect(api.connect({ kind: "zotero", mode: "local" })).rejects.toThrow(state.help)
    expect((await api.getStatus()).connected).toBe(false)
  })

  test.each([
    "UPDATE version SET version = 10 WHERE schema = 'compatibility'",
    "ALTER TABLE collections RENAME COLUMN collectionName TO label",
  ])("a layout PI Lab does not know is refused: %s", async (change) => {
    const library = writeZoteroLibrary(join(home, "Zotero"))
    zotero = library
    library.exec(change)
    const before = copies()
    const { help } = await h.caller.science.library.detectLocal()
    expect(help).toMatch(/cannot read the library file of this Zotero version/)
    expect(help).toMatch(TURN_ON)
    expect(copies()).toEqual(before)
  })

  test("a damaged file says so", async () => {
    mkdirSync(join(home, "Zotero"))
    writeFileSync(join(home, "Zotero", "zotero.sqlite"), "not a database".repeat(400))
    await expect(get("/users/0/items/top", local)).rejects.toThrow(
      /could not read the Zotero library: file is not a database/,
    )
  })

  test("attaching a file needs Zotero to be open", async () => {
    zotero = writeZoteroLibrary(join(home, "Zotero"))
    httpFetch = closed
    const api = h.caller.science.library
    await api.connect({ kind: "zotero", mode: "local", bridgeToken: "token" })
    expect(await api.attachFile({ itemKey: "PAPER222", filePath: "/tmp/x.md" })).toEqual({
      ok: false,
      reason: "error",
      message: "Zotero needs to be open for this to work. Open Zotero and try again.",
    })
  })
})
