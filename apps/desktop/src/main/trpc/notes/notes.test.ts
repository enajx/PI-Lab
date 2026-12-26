import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { createHarness, type Harness } from "../testHarness"
import { noteFields } from "./notes"

let h: Harness
let vault: string

beforeEach(async () => {
  h = await createHarness([], { git: false, daemon: "lazy" })
  vault = await mkdtemp(join(tmpdir(), "pi-lab-notes-"))
})

afterEach(async () => {
  await h.dispose()
  await rm(vault, { recursive: true, force: true })
})

describe("notes.tree", () => {
  test("lists folders and Markdown files, without hidden or other files", async () => {
    await mkdir(join(vault, "Ideas"))
    await mkdir(join(vault, ".obsidian"))
    await writeFile(join(vault, "Reading list.md"), "# Papers\n")
    await writeFile(join(vault, "data.csv"), "a,b\n")
    await writeFile(join(vault, ".hidden.md"), "x\n")

    const tree = await h.caller.notes.tree({ dir: vault })

    expect(tree.exists).toBe(true)
    expect(tree.entries.map((entry) => [entry.name, entry.kind])).toEqual([
      ["Ideas", "dir"],
      ["Reading list.md", "file"],
    ])
  })

  test("a missing folder is empty, not an error", async () => {
    const tree = await h.caller.notes.tree({ dir: join(vault, "not-yet") })
    expect(tree).toMatchObject({ exists: false, entries: [] })
  })

  test("refuses a relative path", async () => {
    await expect(h.caller.notes.tree({ dir: "notes" })).rejects.toThrow(/not a full path/)
  })
})

describe("notes.list", () => {
  test("lists notes in subfolders with title, author and created date from front matter", async () => {
    await mkdir(join(vault, "team"))
    await writeFile(
      join(vault, "team", "Findings.md"),
      "---\ntitle: Weekly findings\nauthor: 'claude (lab manager)'\ncreated: 2026-12-01\n---\nText\n",
    )
    await writeFile(join(vault, "Mine.md"), "My own note\n")

    const listed = await h.caller.notes.list({ dir: vault })

    const byPath = Object.fromEntries(listed.notes.map((note) => [note.relPath, note]))
    expect(Object.keys(byPath).sort()).toEqual(["Mine.md", "team/Findings.md"])
    expect(byPath["team/Findings.md"]).toMatchObject({
      title: "Weekly findings",
      author: "claude (lab manager)",
      createdMs: new Date(2026, 11, 1).getTime(),
    })
    expect(byPath["Mine.md"]).toMatchObject({ title: "Mine", author: null })
    expect(listed.truncated).toBe(false)
  })

  test("leaves out a folder it cannot read instead of failing", async () => {
    await writeFile(join(vault, "Readable.md"), "x\n")
    await mkdir(join(vault, "locked"))
    await writeFile(join(vault, "locked", "Secret.md"), "x\n")
    await chmod(join(vault, "locked"), 0o000)
    try {
      const listed = await h.caller.notes.list({ dir: vault })
      expect(listed.notes.map((note) => note.relPath)).toEqual(["Readable.md"])
      expect(listed.skipped).toBe(1)
    } finally {
      await chmod(join(vault, "locked"), 0o755)
    }
  })
})

describe("notes.write", () => {
  test("creates a new note and its folders, and refuses to replace an existing file", async () => {
    const path = join(vault, "new", "Idea.md")

    const saved = await h.caller.notes.write({ path, content: "First\n", expected: null })
    expect(saved.status).toBe("saved")
    expect(await readFile(path, "utf8")).toBe("First\n")

    const again = await h.caller.notes.write({ path, content: "Second\n", expected: null })
    expect(again.status).toBe("conflict")
    expect(await readFile(path, "utf8")).toBe("First\n")
  })

  test("saves over the opened version, and reports a conflict when the file changed on disk", async () => {
    const path = join(vault, "Log.md")
    await writeFile(path, "one\n")
    const opened = await h.caller.notes.read({ path })
    if (opened.status !== "text") throw new Error("expected text")

    const saved = await h.caller.notes.write({ path, content: "two\n", expected: opened.baseline })
    expect(saved.status).toBe("saved")

    await writeFile(path, "changed by an agent\n")
    const stale = await h.caller.notes.write({
      path,
      content: "three\n",
      expected: opened.baseline,
    })
    expect(stale.status).toBe("conflict")
    expect(await readFile(path, "utf8")).toBe("changed by an agent\n")
  })

  test("refuses a file that is not Markdown", async () => {
    await expect(
      h.caller.notes.write({ path: join(vault, "x.txt"), content: "x", expected: null }),
    ).rejects.toThrow(/not a Markdown file/)
  })
})

describe("notes.defaultFolder", () => {
  test("follows the notes folder setting, with ~ expanded", async () => {
    await h.caller.settings.updateEditor({ notesFolder: vault })
    expect(await h.caller.notes.defaultFolder()).toEqual({ path: vault, setting: vault })
    await h.caller.settings.updateEditor({ notesFolder: "~/Notes" })
    expect((await h.caller.notes.defaultFolder()).path).toBe(join(homedir(), "Notes"))
  })

  test("the setting refuses a folder that is not a full path", async () => {
    await expect(h.caller.settings.updateEditor({ notesFolder: "Notes" })).rejects.toThrow(
      /full path/,
    )
  })
})

describe("noteFields", () => {
  test("reads date: when there is no created:, and ignores a field that is not a date", () => {
    // A date with no time is that day in local time.
    expect(noteFields("---\ndate: 2026-01-02\n---\n").createdMs).toBe(
      new Date(2026, 0, 2).getTime(),
    )
    expect(noteFields("---\ncreated: soon\n---\n").createdMs).toBeNull()
    expect(noteFields("no front matter")).toEqual({ title: null, author: null, createdMs: null })
  })
})

test("Notes Watch checks the current file without sending its contents", async () => {
  const path = join(vault, "Watch.md")
  await writeFile(path, "Notes")
  const opened = await h.caller.notes.read({ path })
  if (opened.status !== "text") throw Error("Expected Markdown")
  expect(await h.caller.notes.stat({ path })).toEqual(opened.baseline)
  await writeFile(path, "Updated")
  expect((await h.caller.notes.stat({ path })).size).toBe(7)
  await expect(h.caller.notes.stat({ path: join(vault, "data.xlsx") })).rejects.toThrow(
    /not a Markdown file/,
  )
})
