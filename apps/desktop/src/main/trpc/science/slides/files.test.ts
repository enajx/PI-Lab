import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness
let projectId: string
// Stand-in template, so router tests need no build or network.
vi.mock("../../../slides/template", () => ({ bundledTemplate: () => join(h.dataDir, "template") }))

beforeEach(async () => {
  h = await createHarness([], { daemon: "lazy" })
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
})

afterEach(async () => {
  await h.dispose()
})

test("Slides lists nested decks and PDFs, keeps its own folder after project edits and resets it", async () => {
  const slides = h.caller.science.slides
  expect(await slides.listFiles({ projectId })).toMatchObject({
    exists: false,
    slidesFolder: "slides",
    overridden: false,
    files: [],
  })
  const dir = join(h.repoDir, "talks")
  const nested = join(dir, "season", "Lecture")
  await mkdir(nested, { recursive: true })
  await writeFile(join(nested, "slides.qmd"), "# First")
  await writeFile(join(nested, "draft.qmd"), "# Notes")
  await writeFile(join(dir, "handout.PDF"), "%PDF-")
  await symlink(h.dataDir, join(dir, "outside"))
  await writeFile(join(h.dataDir, "private.pdf"), "%PDF-")
  await slides.setSlidesFolder({ projectId, dir })
  await h.caller.projects.setMetadata({ id: projectId, metadata: { venue: "Theatre" } })
  expect(await slides.listFiles({ projectId })).toMatchObject({
    exists: true,
    slidesFolder: "talks",
    overridden: true,
    files: [
      { name: "handout.PDF", relPath: "talks/handout.PDF", kind: "pdf" },
      { name: "Lecture", relPath: "talks/season/Lecture/slides.qmd", kind: "deck" },
    ],
  })
  await slides.setSlidesFolder({ projectId, dir: null })
  expect(await slides.listFiles({ projectId })).toMatchObject({
    slidesFolder: "slides",
    overridden: false,
    files: [],
  })
})

test("Slides refuses folders that escape the project and cannot write through a replaced folder", async () => {
  const slides = h.caller.science.slides
  const dir = join(h.repoDir, "slides")
  await symlink(h.dataDir, dir)
  await expect(slides.setSlidesFolder({ projectId, dir })).rejects.toMatchObject({
    code: "FORBIDDEN",
  })
  await expect(slides.setSlidesFolder({ projectId, dir: h.repoDir })).rejects.toMatchObject({
    code: "FORBIDDEN",
  })
  await expect(slides.listFiles({ projectId })).rejects.toMatchObject({ code: "FORBIDDEN" })
  await expect(slides.createDeck({ projectId, name: "Talk" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  })
})

test("Slides creates a named deck from the template without overwriting an existing deck", async () => {
  const slides = h.caller.science.slides
  const template = join(h.dataDir, "template")
  await mkdir(join(template, ".slides-reveal"), { recursive: true })
  await mkdir(join(template, "figures"))
  await writeFile(join(template, "slides.qmd"), "# Title")
  await writeFile(join(template, ".slides-reveal", "test"), "theme")
  const { relPath } = await slides.createDeck({ projectId, name: "My talk" })
  expect(relPath).toBe("slides/My talk/slides.qmd")
  const source = join(h.repoDir, relPath)
  expect(await readFile(source, "utf8")).toBe("# Title")
  expect(await readFile(join(h.repoDir, "slides/My talk/.slides-reveal/test"), "utf8")).toBe(
    "theme",
  )
  await writeFile(source, "# Edited")
  await expect(slides.createDeck({ projectId, name: "My talk" })).rejects.toThrow()
  expect(await readFile(source, "utf8")).toBe("# Edited")
  await expect(slides.createDeck({ projectId, name: "../other" })).rejects.toThrow()
  await expect(slides.createDeck({ projectId, name: "env" })).rejects.toThrow()
})
