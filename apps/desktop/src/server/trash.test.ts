import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, test } from "vitest"
import { moveToTrashFolder, trashPath } from "./trash"

/** The Trash folder of Linux desktops (freedesktop.org Trash specification), in a temp folder. */

let root: string
let trash: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pi-lab-trash-"))
  trash = join(root, "share", "Trash")
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

test("a deleted file goes to the Trash folder with its old path and the time", async () => {
  const file = join(root, "my notes ü.md")
  writeFileSync(file, "text")
  await moveToTrashFolder(file, trash, new Date(2026, 11, 30, 9, 5, 7))
  expect(existsSync(file)).toBe(false)
  expect(readFileSync(join(trash, "files", "my notes ü.md"), "utf8")).toBe("text")
  const encoded = `${root}/my%20notes%20%C3%BC.md`
  expect(readFileSync(join(trash, "info", "my notes ü.md.trashinfo"), "utf8")).toBe(
    `[Trash Info]\nPath=${encoded}\nDeletionDate=2026-12-30T09:05:07\n`,
  )
  expect(statSync(trash).mode & 0o777).toBe(0o700)
})

test("a second file and a folder with the same name do not replace the first", async () => {
  const path = join(root, "results")
  writeFileSync(path, "first")
  await moveToTrashFolder(path, trash, new Date())
  mkdirSync(path)
  writeFileSync(join(path, "run.csv"), "second")
  await moveToTrashFolder(path, trash, new Date())
  expect(readdirSync(join(trash, "files")).sort()).toEqual(["results", "results 2"])
  expect(readFileSync(join(trash, "files", "results"), "utf8")).toBe("first")
  expect(readFileSync(join(trash, "files", "results 2", "run.csv"), "utf8")).toBe("second")
  expect(readdirSync(join(trash, "info")).sort()).toEqual([
    "results 2.trashinfo",
    "results.trashinfo",
  ])
})

test("a path that is not there is an error and leaves nothing in the Trash", async () => {
  await expect(moveToTrashFolder(join(root, "gone"), trash, new Date())).rejects.toThrow(/gone/)
  expect(readdirSync(join(trash, "info"))).toEqual([])
})

describe.skipIf(process.platform !== "darwin")("trashPath", () => {
  it("moves a file to the Trash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pl-trash-"))
    const file = join(dir, `trash-me-${Date.now()}.txt`)
    writeFileSync(file, "x")
    await trashPath(file)
    expect(existsSync(file)).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  it("rejects with a clear error for a missing path", async () => {
    await expect(trashPath("/nonexistent/pl-trash-missing")).rejects.toThrow(/Could not move/)
  })
})
