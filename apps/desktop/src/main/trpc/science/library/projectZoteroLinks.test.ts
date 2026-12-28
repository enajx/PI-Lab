import { existsSync } from "node:fs"
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { runGit } from "../../../git"
import { createHarness, FAKE_AGENT, type Harness } from "../../testHarness"

let h: Harness
let projectId: string
let offline: boolean
let items: unknown[]
let pdf: string
beforeEach(async () => {
  offline = false
  h = await createHarness([FAKE_AGENT], {
    daemon: "lazy",
    httpFetch: async (input) => {
      const url = new URL(String(input))
      if (offline) return new Response("offline", { status: 503 })
      if (url.pathname.endsWith("/collections/top")) {
        const start = Number(url.searchParams.get("start"))
        return Response.json(
          Array.from({ length: start ? 1 : 100 }, (_, i) => ({
            key: `C${start + i}`,
            data: { name: `Study ${start + i}` },
          })),
        )
      }
      if (url.pathname.endsWith("/collections/C100/items")) return Response.json(items)
      if (url.pathname.endsWith("/collections/C100"))
        return Response.json({ key: "C100", data: { name: "../Experiments" } })
      return Response.json([])
    },
  })
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  pdf = join(h.dataDir, "a paper.pdf")
  await writeFile(pdf, "original")
  items = [
    {
      key: "ABC",
      data: { itemType: "attachment", linkMode: "linked_file", path: pdf, title: "Example" },
    },
  ]
  await h.caller.science.library.connect({ kind: "zotero", mode: "local" })
})
afterEach(async () => {
  await h.dispose()
})
test("project links use paginated Zotero collections and keep original files and user replacements", async () => {
  const api = h.caller.science.library
  const choices = await api.listCollections()
  expect(choices.ok && choices.collections.at(-1)?.key).toBe("C100")
  expect((await api.projectZotero({ projectId })).files).toEqual([])
  const connected = await api.saveProjectZotero({ projectId, keys: ["C100"] })
  const link = connected.files[0]?.path
  if (!link || !connected.indexPath) throw Error("Expected Zotero attachment and index")
  expect(link.startsWith(`${join(h.repoDir, "zotero")}/`)).toBe(true)
  expect(await readlink(link)).toBe(pdf)
  expect(JSON.parse(await readFile(connected.indexPath, "utf8"))).toEqual(connected.files)
  expect((await runGit(h.repoDir, ["status", "--porcelain"], {})).stdout).not.toContain("zotero/")
  offline = true
  await expect(api.refreshProjectZotero({ projectId })).rejects.toThrow(/offline/)
  expect(await api.projectZotero({ projectId })).toEqual(connected)
  offline = false
  items = []
  expect((await api.refreshProjectZotero({ projectId })).files).toEqual([])
  expect(existsSync(link)).toBe(false)
  items = [
    {
      key: "ABC",
      data: { itemType: "attachment", linkMode: "linked_file", path: pdf, title: "Example" },
    },
  ]
  expect(await api.refreshProjectZotero({ projectId })).toEqual(connected)
  await unlink(link)
  await writeFile(link, "mine")
  offline = true
  await api.saveProjectZotero({ projectId, keys: [] })
  expect(await readFile(link, "utf8")).toBe("mine")
  expect(await readFile(pdf, "utf8")).toBe("original")
  expect(existsSync(connected.indexPath)).toBe(false)
  expect((await api.projectZotero({ projectId })).collections).toEqual([])
})
test("project links reject symlinked folders and preserve unrelated indexes", async () => {
  const api = h.caller.science.library
  const dir = join(h.repoDir, "zotero")
  const outside = join(h.dataDir, "outside")
  await mkdir(outside)
  await symlink(outside, dir)
  await expect(api.saveProjectZotero({ projectId, keys: ["C100"] })).rejects.toThrow(
    /directory|folder/,
  )
  expect(await readdir(outside)).toEqual([])
  await unlink(dir)
  await mkdir(dir)
  await writeFile(join(dir, "index.json"), "unrelated")
  await expect(api.saveProjectZotero({ projectId, keys: ["C100"] })).rejects.toThrow(/index.json/)
  expect(await readdir(dir)).toEqual(["index.json"])
})

test("project links protect preexisting folders, and recover ownership after re-adding the project", async () => {
  const root = join(h.repoDir, "zotero")
  await mkdir(root)
  const api = h.caller.science.library
  const first = await api.saveProjectZotero({ projectId, keys: ["C100"] })
  await h.caller.projects.remove({ id: projectId })
  const id = (await h.caller.projects.open({ path: h.repoDir })).id
  expect(await api.saveProjectZotero({ projectId: id, keys: ["C100"] })).toEqual(first)
  await api.saveProjectZotero({ projectId: id, keys: [] })
  expect(await readdir(root)).toEqual([])
})
test("project links survive an unwritable index and a filename case change", async () => {
  const api = h.caller.science.library
  const root = join(h.repoDir, "zotero")
  const connected = await api.saveProjectZotero({ projectId, keys: ["C100"] })
  const path = connected.files[0]?.path
  if (!path) throw Error("Expected a link")
  const changed = join(h.dataDir, "A PAPER.pdf")
  await rename(pdf, changed)
  items = [
    {
      key: "ABC",
      data: { itemType: "attachment", linkMode: "linked_file", path: changed, title: "Example" },
    },
  ]
  const updated = await api.refreshProjectZotero({ projectId })
  expect(await readlink(updated.files[0]?.path ?? "")).toBe(changed)
  if (process.getuid?.() === 0) return
  items.push({
    key: "TWO",
    data: { itemType: "attachment", linkMode: "linked_file", path: changed, title: "Other" },
  })
  await chmod(root, 0o555)
  await expect(api.refreshProjectZotero({ projectId })).rejects.toThrow()
  await chmod(root, 0o755)
  expect((await api.refreshProjectZotero({ projectId })).files).toHaveLength(2)
  await api.saveProjectZotero({ projectId, keys: [] })
  expect(existsSync(root)).toBe(false)
})
test("project links with a replaced index are not sent on launch", async () => {
  const api = h.caller.science.library
  const { indexPath } = await api.saveProjectZotero({ projectId, keys: ["C100"] })
  if (!indexPath) throw Error("Expected the project index")
  await writeFile(indexPath, "mine")
  expect(await projectZoteroIndex(h.context, projectId)).toBeNull()
  await api.saveProjectZotero({ projectId, keys: [] })
  expect(await readFile(indexPath, "utf8")).toBe("mine")
})

import { projectZoteroIndex } from "./projectZoteroLinks"

test("the viewer opens the exact project attachment offline and rejects replaced links", async () => {
  const api = h.caller.science.library
  const second = join(h.dataDir, "notes.md")
  await writeFile(second, "selected")
  items.push({
    key: "SECOND",
    data: { itemType: "attachment", linkMode: "linked_file", path: second, title: "Example" },
  })
  const { files } = await api.saveProjectZotero({ projectId, keys: ["C100"] })
  const file = files[1]
  if (!file) throw Error("Missing second attachment")
  offline = true
  const itemId = `project:${projectId}:C100:SECOND`
  await expect(api.resolveFile({ itemId })).resolves.toMatchObject({
    ok: true,
    kind: "markdown",
    path: second,
  })
  await expect(api.readText({ path: second, allowLarge: false })).resolves.toBe("selected")
  await expect(api.openZoteroItemTarget({ itemKey: itemId })).resolves.toEqual({
    ok: true,
    path: second,
  })
  await expect(
    api.resolveFile({ itemId: `project:${projectId}:C100:UNKNOWN` }),
  ).resolves.toMatchObject({ ok: false })
  await unlink(file.path)
  await symlink(pdf, file.path)
  await expect(api.resolveFile({ itemId })).resolves.toMatchObject({ ok: false })
  await expect(api.openZoteroItemTarget({ itemKey: itemId })).resolves.toMatchObject({ ok: false })
})
