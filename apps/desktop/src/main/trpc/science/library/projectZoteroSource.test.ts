import { mkdir, readFile, readlink, rename, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { createHarness, FAKE_AGENT, type Harness } from "../../testHarness"
import { loadProjectZotero } from "./projectZoteroSource"

let h: Harness
let routes: Map<string, Response>
let requests: string[]

/** Use real settings and a temporary Zotero storage directory with mocked HTTP. */
beforeEach(async () => {
  routes = new Map([
    ["/items?limit=1", Response.json([])],
    ["/collections/ROOT", Response.json({ key: "ROOT", data: { name: "Methods" } })],
  ])
  requests = []
  h = await createHarness([FAKE_AGENT], {
    git: false,
    daemon: "lazy",
    httpFetch: async (input) => {
      const url = new URL(String(input))
      requests.push(url.href)
      const route = url.pathname.replace(/^\/(api\/users\/0|groups\/42)/, "") + url.search
      return routes.get(route)?.clone() ?? new Response(null, { status: 404 })
    },
  })
  vi.stubEnv("PI_LAB_TEST_ZOTERO_HOME", h.dataDir)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await h.dispose()
})

/** A Zotero attachment row as returned in a collection's item list. */
function attachment(key: string, linkMode: string, fields: Record<string, string>) {
  return { key, data: { itemType: "attachment", linkMode, ...fields } }
}

test("project Zotero reads only selected collections and joins every attachment to its parent across pages", async () => {
  await h.caller.science.library.connect({ kind: "zotero", mode: "local" })
  const linked = join(h.repoDir, "standalone.txt")
  const table = join(h.repoDir, "data set.csv")
  const paper = join(h.dataDir, "Zotero", "storage", "PDF", "main.pdf")
  await mkdir(join(h.dataDir, "Zotero", "storage", "PDF"), { recursive: true })
  for (const path of [linked, table, paper]) await writeFile(path, "fixture")
  routes.set(
    "/collections/ROOT",
    Response.json({ key: "ROOT", data: { name: "Methods" }, meta: { numCollections: 1 } }),
  )
  routes.set("/collections/CHILD", Response.json({ key: "CHILD", data: { name: "Measurements" } }))
  routes.set(
    "/collections/ROOT/items?limit=100&start=0",
    Response.json([
      attachment("TXT", "linked_file", { path: linked, title: "Notes" }),
      { key: "OTHER", data: { itemType: "journalArticle", collections: ["CHILD"] } },
      attachment("NESTED", "linked_file", { path: table, parentItem: "OTHER" }),
      attachment("URL", "linked_url", { url: "https://example.com" }),
      attachment("DIR", "linked_file", { path: h.repoDir }),
      attachment("ABSENT", "imported_file", { filename: "absent.pdf" }),
    ]),
  )
  routes.set(
    "/collections/CHILD/items?limit=100&start=0",
    Response.json([
      attachment("PDF", "imported_file", { filename: "main.pdf", parentItem: "P" }),
      attachment("TABLE", "linked_file", { path: "attachments:data set.csv", parentItem: "P" }),
      ...Array.from({ length: 98 }, (_, i) => ({ key: `N${i}`, data: { itemType: "note" } })),
    ]),
  )
  routes.set(
    "/collections/CHILD/items?limit=100&start=100",
    Response.json([
      {
        key: "P",
        data: {
          itemType: "journalArticle",
          title: "Study",
          date: "March 2020",
          creators: [{ name: "Research Group" }],
        },
      },
    ]),
  )
  routes.set("/items/TABLE/file/view/url", new Response(pathToFileURL(table).href))
  const root = await loadProjectZotero(h.context, ["ROOT"])
  expect(root.files.map((file) => file.key)).toEqual(["TXT"])
  expect(requests.some((url) => url.includes("/ROOT/collections"))).toBe(false)
  const metadata = {
    title: "Study",
    year: 2020,
    authors: ["Research Group"],
    collection: "Measurements",
    collectionKey: "CHILD",
  }
  expect(await loadProjectZotero(h.context, ["ROOT", "CHILD"])).toEqual({
    collections: [
      { key: "ROOT", name: "Methods" },
      { key: "CHILD", name: "Measurements" },
    ],
    files: [
      {
        key: "TXT",
        filename: "standalone.txt",
        title: "Notes",
        authors: [],
        path: linked,
        collection: "Methods",
        collectionKey: "ROOT",
      },
      { key: "PDF", filename: "main.pdf", path: paper, ...metadata },
      { key: "TABLE", filename: "data set.csv", path: table, ...metadata },
    ],
    missing: 2,
  })
})

test("project Zotero uses only safe files in local storage for web metadata", async () => {
  await h.caller.science.library.connect({
    kind: "zotero",
    mode: "web",
    apiKey: "fixture",
    libraryType: "group",
    libraryId: "42",
  })
  const storage = join(h.dataDir, "Zotero", "storage")
  const local = join(storage, "PDF", "paper.pdf")
  const outside = join(h.repoDir, "elsewhere.txt")
  await mkdir(join(storage, "PDF"), { recursive: true })
  await writeFile(local, "paper")
  await writeFile(outside, "fixture")
  await symlink(h.repoDir, join(storage, "ESCAPE"))
  routes.set(
    "/collections/ROOT/items?limit=100&start=0",
    Response.json([
      attachment("PDF", "imported_url", { filename: "paper.pdf" }),
      attachment("LINK", "linked_file", { path: outside }),
      attachment("BAD", "imported_file", { filename: "../PDF/paper.pdf" }),
      attachment("../storage/PDF", "imported_file", { filename: "paper.pdf" }),
      attachment("ESCAPE", "imported_file", { filename: "elsewhere.txt" }),
    ]),
  )
  const { files, missing } = await loadProjectZotero(h.context, ["ROOT"])
  expect(files.map((file) => file.path)).toEqual([local])
  expect(missing).toBe(4)
  expect(
    requests.every(
      (url) => url.startsWith("https://api.zotero.org/groups/42/") && !url.includes("/file"),
    ),
  ).toBe(true)
})

test("project Zotero rejects traversal and remote file URLs from desktop metadata", async () => {
  await h.caller.science.library.connect({ kind: "zotero", mode: "local" })
  const elsewhere = join(h.dataDir, "elsewhere.txt")
  await writeFile(elsewhere, "fixture")
  routes.set(
    "/collections/ROOT/items?limit=100&start=0",
    Response.json([
      attachment("TRAVERSAL", "linked_file", { path: `${h.repoDir}/../elsewhere.txt` }),
      attachment("REMOTE", "linked_file", {}),
      attachment("RELATIVE", "linked_file", {}),
    ]),
  )
  routes.set("/items/REMOTE/file/view/url", new Response("https://example.org/remote"))
  routes.set(
    "/items/RELATIVE/file/view/url",
    new Response(`${pathToFileURL(h.repoDir).href}/%2e%2e/elsewhere.txt`),
  )
  const { files, missing } = await loadProjectZotero(h.context, ["ROOT"])
  expect(files).toEqual([])
  expect(missing).toBe(3)
  await expect(loadProjectZotero(h.context, ["../ROOT"])).rejects.toThrow(/key/)
})

test("project Zotero keeps links and index on incomplete successful responses", async () => {
  const api = h.caller.science.library
  await api.connect({ kind: "zotero", mode: "local" })
  const projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  const path = join(h.dataDir, "paper.pdf")
  await writeFile(path, "fixture")
  const items = "/collections/ROOT/items?limit=100&start=0"
  routes.set(items, Response.json([attachment("PDF", "linked_file", { path })]))
  const before = await api.saveProjectZotero({ projectId, keys: ["ROOT"] })
  const link = before.files[0]?.path
  if (!link || !before.indexPath) throw Error("Expected a project link and index.")
  for (const data of [
    { itemType: "attachment", path },
    {},
    { itemType: "attachment", linkMode: "  " },
  ]) {
    routes.set(items, Response.json([{ key: "PDF", data }]))
    await expect(api.refreshProjectZotero({ projectId })).rejects.toThrow(/Zotero/)
  }
  routes.set(items, Response.json([]))
  routes.set("/collections/ROOT", Response.json({ key: "ROOT" }))
  await expect(api.refreshProjectZotero({ projectId })).rejects.toThrow(/Zotero/)
  expect(await api.projectZotero({ projectId })).toEqual(before)
  expect(await readlink(link)).toBe(path)
  expect(JSON.parse(await readFile(before.indexPath, "utf8"))).toEqual(before.files)
})

test("project Zotero stops when the API repeats a page of collection items", async () => {
  await h.caller.science.library.connect({ kind: "zotero", mode: "local" })
  const page = Response.json(
    Array.from({ length: 100 }, (_, i) => ({ key: `N${i}`, data: { itemType: "note" } })),
  )
  routes.set("/collections/ROOT/items?limit=100&start=0", page)
  routes.set("/collections/ROOT/items?limit=100&start=100", page)
  await expect(loadProjectZotero(h.context, ["ROOT"])).rejects.toThrow(/repeated/i)
  expect(requests.some((url) => url.includes("start=200"))).toBe(false)
})

test("a project viewer rechecks a web attachment if its storage file becomes a symlink", async () => {
  const api = h.caller.science.library
  await api.connect({
    kind: "zotero",
    mode: "web",
    apiKey: "fixture",
    libraryType: "group",
    libraryId: "42",
  })
  const projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  const folder = join(h.dataDir, "Zotero", "storage", "NOTE")
  const original = join(folder, "note.md")
  const outside = join(h.repoDir, "elsewhere.md")
  await mkdir(folder, { recursive: true })
  await writeFile(original, "note")
  await writeFile(outside, "outside")
  routes.set(
    "/collections/ROOT/items?limit=100&start=0",
    Response.json([attachment("NOTE", "imported_file", { filename: "note.md" })]),
  )
  await api.saveProjectZotero({ projectId, keys: ["ROOT"] })
  await rename(original, join(folder, "old.md"))
  await symlink(outside, original)
  const itemId = `project:${projectId}:ROOT:NOTE`
  await expect(api.resolveFile({ itemId })).resolves.toMatchObject({ ok: false })
})
