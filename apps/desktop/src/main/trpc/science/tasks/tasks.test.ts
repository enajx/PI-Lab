import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness

beforeEach(async () => {
  h = await createHarness()
})

afterEach(async () => {
  await h.dispose()
})

describe("science.tasks router", () => {
  test("remembers a clear root TODO discovered after the project was added", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    expect(project.taskRelPath).toBeNull()
    await writeFile(join(h.repoDir, "Work-TODO.md"), "# Work\n- [ ] New task\n")

    const listing = await h.caller.science.tasks.list()

    expect(listing.sources.find((source) => source.projectId === project.id)?.relPath).toBe(
      "Work-TODO.md",
    )
    expect((await h.caller.projects.get({ id: project.id })).taskRelPath).toBe("Work-TODO.md")
    // The file is not tracked by git, so blame gives no time.
    expect(listing.tasks.map((task) => task.updatedAt)).toEqual([null])
  })

  test("creates tasks in a selected nested Markdown file with a different name", async () => {
    await mkdir(join(h.repoDir, "notes"))
    await writeFile(join(h.repoDir, "notes", "Work.md"), "# Work\n- [ ] Existing nested\n")
    await writeFile(join(h.repoDir, "TODO.md"), "# Old\n- [ ] Old task\n")
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.projects.setDocumentPath({
      id: project.id,
      kind: "tasks",
      relPath: "notes/Work.md",
    })

    const listing = await h.caller.science.tasks.list()
    const source = listing.sources.find((candidate) => candidate.projectId === project.id)
    if (!source?.revision) throw new Error("selected source missing")
    expect(source.relPath).toBe("notes/Work.md")
    expect(listing.tasks.map((task) => task.title)).toEqual(["Existing nested"])

    await h.caller.science.tasks.create({
      projectId: project.id,
      relPath: "notes/Work.md",
      expectedRevision: source.revision,
      title: "Added nested",
      details: "",
      status: "planned",
      priority: null,
      labels: [],
      owner: null,
      rq: null,
    })
    expect(await readFile(join(h.repoDir, "notes", "Work.md"), "utf8")).toContain("Added nested")
    expect(await readFile(join(h.repoDir, "TODO.md"), "utf8")).toBe("# Old\n- [ ] Old task\n")
  })

  test("lists Markdown tasks and carries revisions through create and update", async () => {
    await writeFile(join(h.repoDir, "TODO.md"), "# Work\n- [ ] Existing\n")
    const project = await h.caller.projects.open({ path: h.repoDir })

    const first = await h.caller.science.tasks.list()
    const source = first.sources.find((candidate) => candidate.projectId === project.id)
    if (!source?.revision) throw new Error("ready source missing")
    expect(source.headings).toEqual([{ key: "heading:0", label: "Work", path: ["Work"] }])
    expect(source.boardHeadings).toEqual([{ key: "heading:0", label: "Work", path: ["Work"] }])
    expect(first.tasks.map((task) => task.title)).toEqual(["Existing"])

    const created = await h.caller.science.tasks.create({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: source.revision,
      title: "Created through tRPC",
      details: "Router integration detail.",
      status: "backlog",
      priority: null,
      labels: ["integration"],
      owner: null,
      rq: null,
    })
    const createdId = created.task.id
    if (!createdId) throw new Error("created id missing")

    const updated = await h.caller.science.tasks.update({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: created.revision,
      selector: { id: createdId },
      status: "wip",
    })
    expect(updated.task.status).toBe("wip")
    const sourceText = await readFile(join(h.repoDir, "TODO.md"), "utf8")
    expect(sourceText).toContain("[~] Created through tRPC")
    expect(sourceText).toContain("#label/integration")
  })

  test("returns a tRPC conflict for an out-of-band edit", async () => {
    const path = join(h.repoDir, "TODO.md")
    await writeFile(path, "- [ ] Initial\n")
    const project = await h.caller.projects.open({ path: h.repoDir })
    const listed = await h.caller.science.tasks.list()
    const source = listed.sources.find((candidate) => candidate.projectId === project.id)
    const task = listed.tasks.find((candidate) => candidate.projectId === project.id)
    if (!source?.revision || !task) throw new Error("fixture listing missing")

    await writeFile(path, "- [ ] Edited by an agent\n")
    await expect(
      h.caller.science.tasks.update({
        projectId: project.id,
        relPath: "TODO.md",
        expectedRevision: source.revision,
        selector: { sourceStart: task.source.start },
        title: "PI Lab edit",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(readFile(path, "utf8")).resolves.toBe("- [ ] Edited by an agent\n")
  })

  test("reads and writes the whole TODO Markdown with the same revision check as task edits", async () => {
    const path = join(h.repoDir, "TODO.md")
    await writeFile(path, "# Work\n- [ ] Initial\n")
    const project = await h.caller.projects.open({ path: h.repoDir })
    const listed = await h.caller.science.tasks.list()
    const source = listed.sources.find((candidate) => candidate.projectId === project.id)
    const task = listed.tasks.find((candidate) => candidate.projectId === project.id)
    if (!source?.revision || !task) throw new Error("fixture listing missing")

    const read = await h.caller.science.tasks.readMarkdown({
      projectId: project.id,
      relPath: "TODO.md",
    })
    expect(read).toEqual({ content: "# Work\n- [ ] Initial\n", revision: source.revision })

    const written = await h.caller.science.tasks.writeMarkdown({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: read.revision,
      content: "# Work\n- [ ] Initial\n- [ ] Typed in Markdown\n",
    })
    expect(await readFile(path, "utf8")).toBe("# Work\n- [ ] Initial\n- [ ] Typed in Markdown\n")
    const relisted = await h.caller.science.tasks.list()
    expect(relisted.sources.find((candidate) => candidate.projectId === project.id)?.revision).toBe(
      written.revision,
    )
    expect(relisted.tasks.map((candidate) => candidate.title)).toEqual([
      "Initial",
      "Typed in Markdown",
    ])

    // The task side still holds the revision from before the Markdown write: refused.
    await expect(
      h.caller.science.tasks.update({
        projectId: project.id,
        relPath: "TODO.md",
        expectedRevision: source.revision,
        selector: { sourceStart: task.source.start },
        title: "Stale task edit",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
  })

  test("refuses a Markdown write made from a revision the file no longer has", async () => {
    const path = join(h.repoDir, "TODO.md")
    await writeFile(path, "- [ ] Initial\n")
    const project = await h.caller.projects.open({ path: h.repoDir })
    const read = await h.caller.science.tasks.readMarkdown({
      projectId: project.id,
      relPath: "TODO.md",
    })

    await writeFile(path, "- [ ] Edited by an agent\n")
    await expect(
      h.caller.science.tasks.writeMarkdown({
        projectId: project.id,
        relPath: "TODO.md",
        expectedRevision: read.revision,
        content: "- [ ] Unsaved Markdown edit\n",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(readFile(path, "utf8")).resolves.toBe("- [ ] Edited by an agent\n")
  })

  test("writes Markdown only to the project's task file", async () => {
    await writeFile(join(h.repoDir, "TODO.md"), "- [ ] Initial\n")
    await writeFile(join(h.repoDir, "README.md"), "# Readme\n")
    const project = await h.caller.projects.open({ path: h.repoDir })
    await h.caller.science.tasks.list()

    await expect(
      h.caller.science.tasks.writeMarkdown({
        projectId: project.id,
        relPath: "README.md",
        expectedRevision: "x",
        content: "# Changed\n",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(readFile(join(h.repoDir, "README.md"), "utf8")).resolves.toBe("# Readme\n")
  })

  test("gives the full path of the TODO file and writes the research question tag", async () => {
    await writeFile(join(h.repoDir, "TODO.md"), "# Work\n- [ ] Sweep\n")
    const project = await h.caller.projects.open({ path: h.repoDir })
    const listed = await h.caller.science.tasks.list()
    const source = listed.sources.find((candidate) => candidate.projectId === project.id)
    const task = listed.tasks.find((candidate) => candidate.projectId === project.id)
    if (!source?.revision || !task) throw new Error("fixture listing missing")
    expect(source.path).toBe(join(h.repoDir, "TODO.md"))

    const updated = await h.caller.science.tasks.update({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: source.revision,
      selector: { sourceStart: task.source.start },
      rq: "RQ1.1",
    })
    expect(updated.task.rq).toBe("RQ1.1")
    expect(await readFile(join(h.repoDir, "TODO.md"), "utf8")).toMatch(
      /- \[ \] Sweep #id\/\w+ #status\/planned #rq\/RQ1\.1\n/,
    )
  })

  test("reads research questions and subquestions, and says which files are missing", async () => {
    const project = await h.caller.projects.open({ path: h.repoDir })
    expect(await h.caller.science.tasks.researchQuestions({ projectId: project.id })).toEqual({
      research: { relPath: "RESEARCH.md", found: false, questions: [] },
      experiments: { relPath: "EXPERIMENTS.md", found: false, subquestions: [] },
    })

    await writeFile(join(h.repoDir, "RESEARCH.md"), "### RQ1 · Warmup\n\nDoes warmup help?\n")
    await writeFile(
      join(h.repoDir, "EXPERIMENTS.md"),
      '# Subquestions\n\n| RQ | ID | Subquestion |\n|---|---|---|\n| [RQ1 · Warmup](RESEARCH.md#rq1) | <a id="rq1.1"></a>RQ1.1 | Fewer spikes? |\n',
    )
    expect(await h.caller.science.tasks.researchQuestions({ projectId: project.id })).toEqual({
      research: {
        relPath: "RESEARCH.md",
        found: true,
        questions: [{ id: "RQ1", title: "Warmup", question: "Does warmup help?" }],
      },
      experiments: {
        relPath: "EXPERIMENTS.md",
        found: true,
        subquestions: [
          { id: "RQ1.1", parentId: "RQ1", parentLabel: "RQ1 · Warmup", text: "Fewer spikes?" },
        ],
      },
    })
  })

  test("copies an attached file into the attachments folder and adds it to the task's resources", async () => {
    await writeFile(join(h.repoDir, "TODO.md"), "- [ ] Write report\n  Draft first.\n")
    const outside = join(h.dataDir, "outside")
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, "plot.png"), "png-bytes")
    await writeFile(join(outside, "notes.pdf"), "pdf-bytes")
    const project = await h.caller.projects.open({ path: h.repoDir })
    const listed = await h.caller.science.tasks.list()
    const source = listed.sources.find((candidate) => candidate.projectId === project.id)
    const task = listed.tasks.find((candidate) => candidate.projectId === project.id)
    if (!source?.revision || !task) throw new Error("fixture listing missing")

    const image = await h.caller.science.tasks.attachFile({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: source.revision,
      selector: { sourceStart: task.source.start },
      sourcePath: join(outside, "plot.png"),
    })
    expect(image.attachedRelPath).toBe("md/attachments/plot.png")
    expect(await readFile(join(h.repoDir, "md", "attachments", "plot.png"), "utf8")).toBe(
      "png-bytes",
    )
    expect(image.task.details).toBe(
      "Draft first.\nResources:\n- ![plot.png](md/attachments/plot.png)",
    )

    // A second file with a taken name gets a number; other files are linked, not embedded.
    await writeFile(join(h.repoDir, "md", "attachments", "notes.pdf"), "older")
    await h.caller.settings.updateEditor({ taskAttachmentsFolder: "md/attachments" })
    const doc = await h.caller.science.tasks.attachFile({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: image.revision,
      selector: { id: image.task.id ?? "" },
      sourcePath: join(outside, "notes.pdf"),
    })
    expect(doc.attachedRelPath).toBe("md/attachments/notes-1.pdf")
    expect(doc.task.details).toBe(
      "Draft first.\nResources:\n- ![plot.png](md/attachments/plot.png)\n- [notes.pdf](md/attachments/notes-1.pdf)",
    )
    expect(await readFile(join(h.repoDir, "md", "attachments", "notes.pdf"), "utf8")).toBe("older")
  })

  test("uses the attachments folder from Settings", async () => {
    await writeFile(join(h.repoDir, "TODO.md"), "- [ ] Write report\n")
    await writeFile(join(h.dataDir, "data.csv"), "a,b\n")
    await h.caller.settings.updateEditor({ taskAttachmentsFolder: "docs/files" })
    await expect(
      h.caller.settings.updateEditor({ taskAttachmentsFolder: "../outside" }),
    ).rejects.toThrow()
    const project = await h.caller.projects.open({ path: h.repoDir })
    const listed = await h.caller.science.tasks.list()
    const source = listed.sources.find((candidate) => candidate.projectId === project.id)
    const task = listed.tasks.find((candidate) => candidate.projectId === project.id)
    if (!source?.revision || !task) throw new Error("fixture listing missing")

    const result = await h.caller.science.tasks.attachFile({
      projectId: project.id,
      relPath: "TODO.md",
      expectedRevision: source.revision,
      selector: { sourceStart: task.source.start },
      sourcePath: join(h.dataDir, "data.csv"),
    })
    expect(result.task.details).toBe("Resources:\n- [data.csv](docs/files/data.csv)")
    expect(await readFile(join(h.repoDir, "docs", "files", "data.csv"), "utf8")).toBe("a,b\n")
  })

  test("adds a resource in the style chosen in Settings > Tasks", async () => {
    await writeFile(join(h.repoDir, "TODO.md"), "- [ ] Read papers #id/p1\n  Start here.\n")
    const project = await h.caller.projects.open({ path: h.repoDir })
    const listed = await h.caller.science.tasks.list()
    const source = listed.sources.find((candidate) => candidate.projectId === project.id)
    if (!source?.revision) throw new Error("fixture listing missing")
    const file = { projectId: project.id, relPath: "TODO.md", selector: { id: "p1" } }

    const listItem = await h.caller.science.tasks.addResource({
      ...file,
      expectedRevision: source.revision,
      target: "https://example.org/paper",
      label: "Paper",
    })
    await h.caller.settings.updateEditor({ taskResourceStyle: "tag" })
    const tag = await h.caller.science.tasks.addResource({
      ...file,
      expectedRevision: listItem.revision,
      target: "/data/shared/raw data.csv",
      label: "raw data.csv",
    })

    expect(tag.task.resources.map((resource) => resource.style)).toEqual(["tag", "list"])
    expect(await readFile(join(h.repoDir, "TODO.md"), "utf8")).toBe(
      "- [ ] Read papers #id/p1 #status/planned #resource//data/shared/raw%20data.csv\n" +
        "  Start here.\n  Resources:\n  - [Paper](https://example.org/paper)\n",
    )
  })

  test("returns an image inside the project as a data URL, and null for a missing one", async () => {
    await mkdir(join(h.repoDir, "md", "attachments"), { recursive: true })
    await writeFile(join(h.repoDir, "md", "attachments", "dot.png"), Buffer.from([1, 2, 3]))
    const project = await h.caller.projects.open({ path: h.repoDir })
    expect(
      await h.caller.science.tasks.image({
        projectId: project.id,
        relPath: "md/attachments/dot.png",
      }),
    ).toBe("data:image/png;base64,AQID")
    expect(
      await h.caller.science.tasks.image({ projectId: project.id, relPath: "md/none.png" }),
    ).toBeNull()
    await expect(
      h.caller.science.tasks.image({ projectId: project.id, relPath: "../escape.png" }),
    ).rejects.toThrow()
  })
})
