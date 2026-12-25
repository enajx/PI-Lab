import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Project } from "@pi-lab/local-db"
import { afterEach, describe, expect, test } from "vitest"
import { taskRevision } from "./markdown"
import {
  addResource,
  addSubTask,
  attachFile,
  createTask,
  deleteTask,
  discoverTaskFile,
  listProjectTasks,
  moveTask,
  setBeforeTaskRevisionCheckForTest,
  updateTask,
} from "./store"

const roots: string[] = []

afterEach(async () => {
  setBeforeTaskRevisionCheckForTest(null)
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(name: string): Promise<{ root: string; project: Project }> {
  const root = await mkdtemp(join(tmpdir(), "pi-lab-tasks-"))
  roots.push(root)
  return {
    root,
    project: {
      id: `project-${name}`,
      name,
      repoPath: root,
      defaultBranch: "main",
      color: null,
      thumbnail: null,
      gradient: null,
      digitalRain: false,
      metadata: null,
      taskRelPath: null,
      mainRelPath: null,
      typeId: "general",
      agentConfig: null,
      sortIndex: 0,
      sortOrder: null,
      archivedAt: null,
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: 1,
    },
  }
}

describe("TODO Markdown discovery and aggregation", () => {
  test("finds case-insensitive root Markdown names and prefers one canonical name", async () => {
    const { root } = await fixture("Alpha")
    await writeFile(join(root, "project-todo-notes.md"), "- [ ] notes\n")
    await writeFile(join(root, "ToDo.MD"), "- [ ] canonical\n")
    await writeFile(join(root, "nested-todo.md.txt"), "ignored\n")

    await expect(discoverTaskFile(root)).resolves.toEqual({
      state: "ready",
      relPath: "ToDo.MD",
      candidates: ["project-todo-notes.md", "ToDo.MD"],
    })
  })

  test("surfaces ambiguous duplicates rather than choosing silently", async () => {
    const { root } = await fixture("Alpha")
    await writeFile(join(root, "TODO.md"), "")
    await writeFile(join(root, "TODOs.md"), "")

    const result = await discoverTaskFile(root)
    expect(result.state).toBe("ambiguous")
    expect(result.relPath).toBeNull()
    expect(result.candidates).toEqual(["TODO.md", "TODOs.md"])
  })

  test("aggregates ready tasks and reports missing sources for all projects", async () => {
    const alpha = await fixture("Alpha")
    const beta = await fixture("Beta")
    await writeFile(join(alpha.root, "TODO.md"), "# Work\n- [ ] Alpha task\n")

    const listing = await listProjectTasks([beta.project, alpha.project])

    expect(listing.sources.map((source) => [source.projectName, source.state])).toEqual([
      ["Alpha", "ready"],
      ["Beta", "missing"],
    ])
    expect(listing.sources[0]?.headings).toEqual([
      { key: "heading:0", label: "Work", path: ["Work"] },
    ])
    expect(listing.sources[0]?.boardHeadings).toEqual([
      { key: "heading:0", label: "Work", path: ["Work"] },
    ])
    expect(listing.sources[1]?.headings).toEqual([])
    expect(listing.sources[1]?.boardHeadings).toEqual([])
    expect(listing.tasks).toHaveLength(1)
    expect(listing.tasks[0]).toMatchObject({
      projectId: alpha.project.id,
      projectName: "Alpha",
      relPath: "TODO.md",
      title: "Alpha task",
      id: null,
    })
  })

  test("reads a selected nested Markdown task file with a different name", async () => {
    const { root, project } = await fixture("Custom")
    await mkdir(join(root, "notes"))
    await writeFile(join(root, "notes", "Work.md"), "# Work\n- [ ] Nested task\n")
    await writeFile(join(root, "TODO.md"), "# Old\n- [ ] Old task\n")

    const listing = await listProjectTasks([{ ...project, taskRelPath: "notes/Work.md" }])

    expect(listing.sources[0]).toMatchObject({ state: "ready", relPath: "notes/Work.md" })
    expect(listing.tasks.map((task) => task.title)).toEqual(["Nested task"])
  })
})

describe("surgical task mutations", () => {
  test("updates a default TODO symlink's external target and preserves the link", async () => {
    const { root, project } = await fixture("Linked")
    const outside = await fixture("Outside")
    const content = "- [ ] Original\n"
    const target = join(outside.root, "Shared.md")
    await writeFile(target, content)
    const link = join(root, "TODO.md")
    await symlink(target, link)
    await updateTask({
      project,
      relPath: "TODO.md",
      expectedRevision: taskRevision(content),
      selector: { sourceStart: 0 },
      patch: { title: "Updated" },
    })
    expect((await lstat(link)).isSymbolicLink()).toBe(true)
    expect(await readFile(target, "utf8")).toContain("Updated")
  })

  test("updates one ordinary task, lazily assigning an id while preserving surrounding bytes", async () => {
    const { root, project } = await fixture("Alpha")
    const original = "Preamble\r\n\r\n- [ ] Human task\r\n  detail\r\n\r\nFooter stays exact\r\n"
    await writeFile(join(root, "TODO.md"), original)
    const revision = taskRevision(original)

    const result = await updateTask({
      project,
      relPath: "TODO.md",
      expectedRevision: revision,
      selector: { sourceStart: original.indexOf("- [ ]") },
      patch: { status: "wip" },
    })
    const next = await readFile(join(root, "TODO.md"), "utf8")

    expect(result.task.id).not.toBeNull()
    expect(result.task.status).toBe("wip")
    expect(next.startsWith("Preamble\r\n\r\n")).toBe(true)
    expect(next.endsWith("\r\n\r\nFooter stays exact\r\n")).toBe(true)
    expect(next).toContain("- [~] Human task")
    expect(next).toContain("  detail\r\n")
  })

  test("rejects a stale expected revision without writing", async () => {
    const { root, project } = await fixture("Alpha")
    const content = "- [ ] First\n"
    const path = join(root, "TODO.md")
    await writeFile(path, content)

    await expect(
      updateTask({
        project,
        relPath: "TODO.md",
        expectedRevision: taskRevision("older"),
        selector: { sourceStart: 0 },
        patch: { title: "Changed" },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(readFile(path, "utf8")).resolves.toBe(content)
  })

  test("creates in a heading, moves the complete block by heading and status, then deletes it", async () => {
    const { root, project } = await fixture("Alpha")
    const initial = "# Planned\n\n# Doing\n\n# Done\n"
    const path = join(root, "TODO.md")
    await writeFile(path, initial)
    const parsedListing = await listProjectTasks([project])
    const source = parsedListing.sources[0]
    if (!source?.revision) throw new Error("source missing")

    // Empty headings are parser-visible even though no task cards exist yet.
    const plannedHeading = "heading:0"
    const created = await createTask({
      project,
      relPath: "TODO.md",
      expectedRevision: source.revision,
      headingKey: plannedHeading,
      fields: {
        title: "Run assay",
        details: "Keep this detail.",
        status: "planned",
        priority: "high",
        labels: ["lab"],
        owner: null,
        rq: null,
        review: null,
        blocks: [],
        blockedBy: [],
        related: [],
        resourceTags: [],
        issue: null,
      },
    })
    expect(created.task.heading?.label).toBe("Planned")
    const createdId = created.task.id
    if (!createdId) throw new Error("created task id missing")
    expect(createdId).toMatch(/^[a-f0-9]{12}$/)

    const afterCreate = await readFile(path, "utf8")
    const doingOffset = afterCreate.indexOf("# Doing")
    const movedHeading = await moveTask({
      project,
      relPath: "TODO.md",
      expectedRevision: created.revision,
      selector: { id: createdId },
      destination: { mode: "heading", headingKey: `heading:${doingOffset}` },
    })
    expect(movedHeading.task.heading?.label).toBe("Doing")
    expect(movedHeading.task.details).toBe("Keep this detail.")
    const movedHeadingId = movedHeading.task.id
    if (!movedHeadingId) throw new Error("moved task id missing")

    const movedStatus = await moveTask({
      project,
      relPath: "TODO.md",
      expectedRevision: movedHeading.revision,
      selector: { id: movedHeadingId },
      destination: { mode: "status", status: "done" },
    })
    expect(movedStatus.task.status).toBe("done")
    expect(await readFile(path, "utf8")).toContain("[x] Run assay")
    const movedStatusId = movedStatus.task.id
    if (!movedStatusId) throw new Error("status-moved task id missing")

    const deleted = await deleteTask({
      project,
      relPath: "TODO.md",
      expectedRevision: movedStatus.revision,
      selector: { id: movedStatusId },
    })
    const final = await readFile(path, "utf8")
    expect(final).not.toContain("Run assay")
    expect(deleted.revision).toBe(taskRevision(final))
    expect(final).toContain("# Planned")
    expect(final).toContain("# Doing")
    expect(final).toContain("# Done")
  })

  test("keeps empty headings in source metadata after their last task moves away", async () => {
    const { root, project } = await fixture("Alpha")
    await writeFile(join(root, "TODO.md"), "# First\n- [ ] Only task\n\n# Second\n")

    const before = await listProjectTasks([project])
    const source = before.sources[0]
    const task = before.tasks[0]
    if (!source?.revision || !task) throw new Error("fixture listing missing")
    const second = source.headings.find((heading) => heading.label === "Second")
    if (!second) throw new Error("empty target heading missing")

    await moveTask({
      project,
      relPath: "TODO.md",
      expectedRevision: source.revision,
      selector: { sourceStart: task.source.start },
      destination: { mode: "heading", headingKey: second.key },
    })
    const after = await listProjectTasks([project])

    expect(after.sources[0]?.headings.map((heading) => heading.label)).toEqual(["First", "Second"])
    expect(after.sources[0]?.boardHeadings.map((heading) => heading.label)).toEqual([
      "First",
      "Second",
    ])
    expect(after.tasks[0]?.heading?.label).toBe("Second")
    expect(after.tasks[0]?.boardHeadingKey).toBe(after.sources[0]?.boardHeadings[1]?.key)
  })

  test("drops into direct heading content before descendants and after direct tasks", async () => {
    const { root, project } = await fixture("Alpha")
    const initial = [
      "# Project",
      "## Planned",
      "- [ ] Existing",
      "### Notes",
      "Human notes.",
      "## Doing",
      "- [~] Move me",
      "",
    ].join("\n")
    const path = join(root, "TODO.md")
    await writeFile(path, initial)
    const before = await listProjectTasks([project])
    const source = before.sources[0]
    const moving = before.tasks.find((task) => task.title === "Move me")
    const planned = source?.boardHeadings.find((heading) => heading.label === "Planned")
    if (!source?.revision || !moving || !planned) throw new Error("fixture listing missing")

    const moved = await moveTask({
      project,
      relPath: "TODO.md",
      expectedRevision: source.revision,
      selector: { sourceStart: moving.source.start },
      destination: { mode: "heading", headingKey: planned.key },
    })
    const next = await readFile(path, "utf8")

    expect(next.indexOf("Existing")).toBeLessThan(next.indexOf("Move me"))
    expect(next.indexOf("Move me")).toBeLessThan(next.indexOf("### Notes"))
    expect(moved.task.heading?.label).toBe("Planned")
    expect(moved.task.boardHeadingKey).toBe(planned.key)

    const created = await createTask({
      project,
      relPath: "TODO.md",
      expectedRevision: moved.revision,
      headingKey: planned.key,
      fields: {
        title: "Create here",
        details: "",
        status: "planned",
        priority: null,
        labels: [],
        owner: null,
        rq: null,
        review: null,
        blocks: [],
        blockedBy: [],
        related: [],
        resourceTags: [],
        issue: null,
      },
    })
    const afterCreate = await readFile(path, "utf8")
    expect(afterCreate.indexOf("Move me")).toBeLessThan(afterCreate.indexOf("Create here"))
    expect(afterCreate.indexOf("Create here")).toBeLessThan(afterCreate.indexOf("### Notes"))
    expect(created.task.heading?.label).toBe("Planned")
    expect(created.task.boardHeadingKey).toBe(planned.key)
  })

  test("creates a missing TODO.md only when the expected revision is null", async () => {
    const { root, project } = await fixture("Alpha")
    const created = await createTask({
      project,
      relPath: "TODO.md",
      expectedRevision: null,
      fields: {
        title: "First task",
        details: "",
        status: "backlog",
        priority: null,
        labels: [],
        owner: null,
        rq: null,
        review: null,
        blocks: [],
        blockedBy: [],
        related: [],
        resourceTags: [],
        issue: null,
      },
    })
    expect(created.task.status).toBe("backlog")
    await expect(readFile(join(root, "TODO.md"), "utf8")).resolves.toContain("#status/backlog")
  })

  test("rejects and preserves an edit made after rendering but before atomic rename", async () => {
    const { root, project } = await fixture("Alpha")
    const path = join(root, "TODO.md")
    const external = "- [ ] Created concurrently by an agent\n"
    setBeforeTaskRevisionCheckForTest(async (target) => {
      expect(target).toBe(join(await realpath(root), "TODO.md"))
      await writeFile(target, external)
    })

    await expect(
      createTask({
        project,
        relPath: "TODO.md",
        expectedRevision: null,
        fields: {
          title: "PI Lab task",
          details: "",
          status: "planned",
          priority: null,
          labels: [],
          owner: null,
          rq: null,
          review: null,
          blocks: [],
          blockedBy: [],
          related: [],
          resourceTags: [],
          issue: null,
        },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" })

    await expect(readFile(path, "utf8")).resolves.toBe(external)
    const names = await readdir(root)
    expect(names.some((name) => name.includes(".pi-lab-") && name.endsWith(".tmp"))).toBe(false)
  })

  test("removes the copied file when an attach's TODO write is refused, so a retry keeps the name", async () => {
    const { root, project } = await fixture("Attach")
    const path = join(root, "TODO.md")
    await writeFile(path, "- [ ] Write report\n")
    const source = join(root, "outside-plot.png")
    await writeFile(source, "png-bytes")
    setBeforeTaskRevisionCheckForTest(async (target) => {
      await writeFile(target, "- [ ] Write report\n- [ ] Added by an agent\n")
    })
    const attach = (expectedRevision: string) =>
      attachFile({
        project,
        relPath: "TODO.md",
        expectedRevision,
        selector: { sourceStart: 0 },
        sourcePath: source,
        folder: "md/attachments",
        style: "list",
      })

    await expect(attach(taskRevision("- [ ] Write report\n"))).rejects.toMatchObject({
      code: "CONFLICT",
    })
    expect(await readdir(join(root, "md", "attachments"))).toEqual([])

    setBeforeTaskRevisionCheckForTest(null)
    const retried = await attach(taskRevision(await readFile(path, "utf8")))
    expect(retried.attachedRelPath).toBe("md/attachments/outside-plot.png")
    expect(await readdir(join(root, "md", "attachments"))).toEqual(["outside-plot.png"])
  })

  test("rejects a concurrent stale mutation without losing the first task", async () => {
    const { root, project } = await fixture("Concurrent")
    const initial = "- [ ] Original\n"
    const path = join(root, "TODO.md")
    await writeFile(path, initial)
    await symlink(path, join(root, "TODO-alias.md"))
    let release: () => void = () => {}
    let checked: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const checking = new Promise<void>((resolve) => {
      checked = resolve
    })
    setBeforeTaskRevisionCheckForTest(async () => {
      checked()
      await gate
    })
    const create = (title: string, relPath: string) =>
      createTask({
        project,
        relPath,
        expectedRevision: taskRevision(initial),
        fields: {
          title,
          details: "",
          status: "planned",
          priority: null,
          labels: [],
          owner: null,
          rq: null,
          review: null,
          blocks: [],
          blockedBy: [],
          related: [],
          resourceTags: [],
          issue: null,
        },
      })
    const first = create("First", "TODO.md")
    await checking
    const second = create("Second", "TODO-alias.md")
    const completion = Promise.allSettled([first, second])
    // Both old writers can reach their final check before either replaces the file.
    await new Promise((resolve) => setTimeout(resolve, 30))
    release()
    const results = await completion
    expect(results[0].status).toBe("fulfilled")
    expect(results[1]).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } })
    expect(await readFile(path, "utf8")).toContain("First")
    expect(await readFile(path, "utf8")).not.toContain("Second")
  })
})

describe("sub-tasks and drag moves", () => {
  const initial = [
    "## A",
    "- [ ] One #id/one #status/planned",
    "  - [ ] One child #id/onec #status/planned",
    "- [ ] Two #id/two #status/planned",
    "  Two detail.",
    "",
    "## B",
    "- [ ] Three #id/three #status/planned",
    "",
  ]

  /** Write the fixture file and run one move from its revision. */
  async function moveIn(
    selector: { id: string },
    destination: Parameters<typeof moveTask>[0]["destination"],
  ): Promise<{ path: string; result: Promise<unknown> }> {
    const { root, project } = await fixture("Alpha")
    const path = join(root, "TODO.md")
    await writeFile(path, initial.join("\n"))
    const listing = await listProjectTasks([project])
    const revision = listing.sources[0]?.revision
    if (!revision) throw new Error("fixture revision missing")
    const result = moveTask({
      project,
      relPath: "TODO.md",
      expectedRevision: revision,
      selector,
      destination,
    })
    return { path, result }
  }

  test("reorders a task after another, carrying its sub-tasks", async () => {
    const { path, result } = await moveIn(
      { id: "one" },
      { mode: "place", anchor: { id: "two" }, position: "after" },
    )
    await result
    expect(await readFile(path, "utf8")).toBe(
      [
        "## A",
        "- [ ] Two #id/two #status/planned",
        "  Two detail.",
        "- [ ] One #id/one #status/planned",
        "  - [ ] One child #id/onec #status/planned",
        "",
        "## B",
        "- [ ] Three #id/three #status/planned",
        "",
      ].join("\n"),
    )
  })

  test("nests a task under another as its last sub-task", async () => {
    const { path, result } = await moveIn(
      { id: "two" },
      { mode: "place", anchor: { id: "one" }, position: "child" },
    )
    const moved = (await result) as { task: { parentKey: string | null } }
    expect(await readFile(path, "utf8")).toBe(
      [
        "## A",
        "- [ ] One #id/one #status/planned",
        "  - [ ] One child #id/onec #status/planned",
        "  - [ ] Two #id/two #status/planned",
        "    Two detail.",
        "",
        "## B",
        "- [ ] Three #id/three #status/planned",
        "",
      ].join("\n"),
    )
    expect(moved.task.parentKey).toContain(":id:one")
  })

  test("un-nests a sub-task by placing it after a top-level task", async () => {
    const { path, result } = await moveIn(
      { id: "onec" },
      { mode: "place", anchor: { id: "one" }, position: "after" },
    )
    await result
    expect(await readFile(path, "utf8")).toBe(
      [
        "## A",
        "- [ ] One #id/one #status/planned",
        "- [ ] One child #id/onec #status/planned",
        "- [ ] Two #id/two #status/planned",
        "  Two detail.",
        "",
        "## B",
        "- [ ] Three #id/three #status/planned",
        "",
      ].join("\n"),
    )
  })

  test("moves a task across headings by placing it before a task there", async () => {
    const { path, result } = await moveIn(
      { id: "three" },
      { mode: "place", anchor: { id: "one" }, position: "before" },
    )
    await result
    expect(await readFile(path, "utf8")).toBe(
      [
        "## A",
        "- [ ] Three #id/three #status/planned",
        "- [ ] One #id/one #status/planned",
        "  - [ ] One child #id/onec #status/planned",
        "- [ ] Two #id/two #status/planned",
        "  Two detail.",
        "",
        "## B",
        "",
      ].join("\n"),
    )
  })

  test("moving a sub-task to a heading makes it a top-level task there", async () => {
    const { root, project } = await fixture("Alpha")
    const path = join(root, "TODO.md")
    await writeFile(path, initial.join("\n"))
    const listing = await listProjectTasks([project])
    const source = listing.sources[0]
    const headingB = source?.headings.find((heading) => heading.label === "B")
    if (!source?.revision || !headingB) throw new Error("fixture listing missing")
    await moveTask({
      project,
      relPath: "TODO.md",
      expectedRevision: source.revision,
      selector: { id: "onec" },
      destination: { mode: "heading", headingKey: headingB.key },
    })
    expect(await readFile(path, "utf8")).toBe(
      [
        "## A",
        "- [ ] One #id/one #status/planned",
        "- [ ] Two #id/two #status/planned",
        "  Two detail.",
        "",
        "## B",
        "- [ ] Three #id/three #status/planned",
        "- [ ] One child #id/onec #status/planned",
        "",
      ].join("\n"),
    )
  })

  test("a move to a heading can set the task's state in the same write", async () => {
    const { root, project } = await fixture("Alpha")
    const path = join(root, "TODO.md")
    await writeFile(path, initial.join("\n"))
    const listing = await listProjectTasks([project])
    const source = listing.sources[0]
    const headingB = source?.headings.find((heading) => heading.label === "B")
    if (!source?.revision || !headingB) throw new Error("fixture listing missing")
    const moved = await moveTask({
      project,
      relPath: "TODO.md",
      expectedRevision: source.revision,
      selector: { id: "two" },
      destination: { mode: "heading", headingKey: headingB.key, status: "done" },
    })
    expect(moved.task.status).toBe("done")
    expect(moved.task.heading?.label).toBe("B")
    const text = await readFile(path, "utf8")
    expect(text.slice(text.indexOf("## B"))).toMatch(/- \[x\] Two #id\/two/)
    expect(text).toContain("  Two detail.")
  })

  test("deleting a task deletes its details and sub-tasks with it", async () => {
    const { root, project } = await fixture("Alpha")
    const path = join(root, "TODO.md")
    await writeFile(
      path,
      [
        "- [ ] Before #id/before #status/planned",
        "- [ ] Parent #id/parent #status/planned",
        "  Parent detail.",
        "  - [ ] Child #id/child #status/planned",
        "    Child detail.",
        "- [ ] After #id/after #status/planned",
        "",
      ].join("\n"),
    )
    const listing = await listProjectTasks([project])
    const revision = listing.sources[0]?.revision
    if (!revision) throw new Error("fixture revision missing")
    await deleteTask({
      project,
      relPath: "TODO.md",
      expectedRevision: revision,
      selector: { id: "parent" },
    })
    expect(await readFile(path, "utf8")).toBe(
      ["- [ ] Before #id/before #status/planned", "- [ ] After #id/after #status/planned", ""].join(
        "\n",
      ),
    )
  })

  test("refuses moves that would make a third level and leaves the file unchanged", async () => {
    const parentUnderTask = await moveIn(
      { id: "one" },
      { mode: "place", anchor: { id: "two" }, position: "child" },
    )
    await expect(parentUnderTask.result).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("two levels"),
    })
    expect(await readFile(parentUnderTask.path, "utf8")).toBe(initial.join("\n"))

    const underSubTask = await moveIn(
      { id: "two" },
      { mode: "place", anchor: { id: "onec" }, position: "child" },
    )
    await expect(underSubTask.result).rejects.toMatchObject({ code: "BAD_REQUEST" })

    const parentBesideSubTask = await moveIn(
      { id: "one" },
      { mode: "place", anchor: { id: "onec" }, position: "after" },
    )
    await expect(parentBesideSubTask.result).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })

  /** Write the fixture file and add one sub-task from its revision. */
  async function addIn(
    selector: { id: string } | { sourceStart: number },
    title: string,
    expectedRevision: string | null,
  ): Promise<{ path: string; result: Promise<unknown> }> {
    const { root, project } = await fixture("Alpha")
    const path = join(root, "TODO.md")
    await writeFile(path, initial.join("\n"))
    const listing = await listProjectTasks([project])
    const revision = listing.sources[0]?.revision
    if (!revision) throw new Error("fixture revision missing")
    const result = addSubTask({
      project,
      relPath: "TODO.md",
      expectedRevision: expectedRevision ?? revision,
      selector,
      title,
    })
    return { path, result }
  }

  test("adds a sub-task as the last indented checkbox under its task", async () => {
    const { path, result } = await addIn({ id: "one" }, "Second child", null)
    const added = (await result) as {
      task: { id: string | null }
      subTask: { title: string; parentKey: string | null; status: string; id: string | null }
    }
    const content = await readFile(path, "utf8")
    expect(content).toMatch(
      /- \[ \] One #id\/one #status\/planned\n {2}- \[ \] One child #id\/onec #status\/planned\n {2}- \[ \] Second child #id\/\w+ #status\/planned\n- \[ \] Two/,
    )
    expect(added.task.id).toBe("one")
    expect(added.subTask).toMatchObject({ title: "Second child", status: "planned" })
    expect(added.subTask.parentKey).toContain(":id:one")

    // A task with details and no sub-tasks gets its first one after the details.
    const second = await addIn({ id: "two" }, "First of two", null)
    await second.result
    expect(await readFile(second.path, "utf8")).toMatch(
      /- \[ \] Two #id\/two #status\/planned\n {2}Two detail\.\n {2}- \[ \] First of two #id\/\w+ #status\/planned\n\n## B/,
    )
  })

  test("refuses a sub-task under a sub-task or from an old revision, leaving the file unchanged", async () => {
    const underSubTask = await addIn({ id: "onec" }, "Too deep", null)
    await expect(underSubTask.result).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("two levels"),
    })
    expect(await readFile(underSubTask.path, "utf8")).toBe(initial.join("\n"))

    const stale = await addIn({ id: "one" }, "Late", taskRevision("older content"))
    await expect(stale.result).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await readFile(stale.path, "utf8")).toBe(initial.join("\n"))
  })
})

describe("task resources", () => {
  test("adds resources as a Resources: list or as #resource/ tags, changing only that task", async () => {
    const { root, project } = await fixture("Alpha")
    const path = join(root, "TODO.md")
    await writeFile(
      path,
      "# Work\n\n- [ ] Write report #id/r1\n  Context first.\n  - [ ] Sub #id/s1\n- [ ] Other #id/o1\n",
    )
    const listed = await listProjectTasks([project])
    const revision = listed.sources[0]?.revision
    if (!revision) throw new Error("fixture listing missing")
    const file = { project, relPath: "TODO.md", selector: { id: "r1" } }

    const first = await addResource({
      ...file,
      expectedRevision: revision,
      resource: { target: "https://example.org/a", label: "Paper A" },
      style: "list",
    })
    const second = await addResource({
      ...file,
      expectedRevision: first.revision,
      resource: { target: "../shared/data file.csv", label: "data file.csv" },
      style: "list",
    })
    const third = await addResource({
      ...file,
      expectedRevision: second.revision,
      resource: { target: "zotero://select/library/items/K1", label: "Smith [2020]" },
      style: "tag",
    })

    expect(await readFile(path, "utf8")).toBe(
      [
        "# Work",
        "",
        "- [ ] Write report #id/r1 #status/planned #resource/zotero://select/library/items/K1",
        "  Context first.",
        "  Resources:",
        "  - [Paper A](https://example.org/a)",
        "  - [data file.csv](<../shared/data file.csv>)",
        "  - [ ] Sub #id/s1",
        "- [ ] Other #id/o1",
        "",
      ].join("\n"),
    )
    expect(third.task.resources).toEqual([
      {
        target: "zotero://select/library/items/K1",
        label: "zotero://select/library/items/K1",
        style: "tag",
      },
      { target: "https://example.org/a", label: "Paper A", style: "list" },
      { target: "../shared/data file.csv", label: "data file.csv", style: "list" },
    ])
    await expect(
      addResource({
        ...file,
        expectedRevision: third.revision,
        resource: { target: "https://example.org/a", label: "Again" },
        style: "tag",
      }),
    ).rejects.toThrow("already a resource")
  })

  test("keeps link tags when another field of the task is edited", async () => {
    const { root, project } = await fixture("Alpha")
    const path = join(root, "TODO.md")
    await writeFile(path, "- [ ] Blocked work #id/b1 #blocked-by/a1 #related/c1\n- [ ] A #id/a1\n")
    const listed = await listProjectTasks([project])
    const revision = listed.sources[0]?.revision
    if (!revision) throw new Error("fixture listing missing")

    await updateTask({
      project,
      relPath: "TODO.md",
      expectedRevision: revision,
      selector: { id: "b1" },
      patch: { status: "wip" },
    })

    expect(await readFile(path, "utf8")).toBe(
      "- [~] Blocked work #id/b1 #status/wip #blocked-by/a1 #related/c1\n- [ ] A #id/a1\n",
    )
  })
})

test("plain dash edits and moves preserve nested Markdown and neighboring bytes", async () => {
  const { root, project } = await fixture("Dash")
  const path = join(root, "TODO.md")
  const prefix = "# Queue\r\n\r\n- - -\r\n~~~\r\n- example\r\n~~~\r\n"
  const child =
    "\tNotes  \n\tResources:\r\n\t- [Paper](paper.pdf)\r\n  - [X]   Child\r\n    - deep\r\n"
  const other = "* [~]  Other #id/o\r\n\r\nFooter"
  const original = `${prefix}-  Draft\r\n${child}${other}`
  await writeFile(path, original)
  const listing = await listProjectTasks([project])
  expect(listing.tasks.map((task) => task.title)).toEqual(["Draft", "Child", "Other"])
  expect(listing.tasks[1]?.parentKey).toBe(listing.tasks[0]?.key)
  const base = { project, relPath: "TODO.md" }
  const updated = await updateTask({
    ...base,
    expectedRevision: taskRevision(original),
    selector: { sourceStart: prefix.length },
    patch: { title: "Final" },
  })
  const id = updated.task.id
  if (!id) throw new Error("Missing id")
  const block = `-  Final #id/${id} #status/planned\r\n${child}`
  expect(await readFile(path, "utf8")).toBe(prefix + block + other)
  const moved = await moveTask({
    ...base,
    expectedRevision: updated.revision,
    selector: { id },
    destination: { mode: "place", anchor: { id: "o" }, position: "after" },
  })
  expect(await readFile(path, "utf8")).toBe(`${prefix}* [~]  Other #id/o\r\n${block}\r\nFooter`)
  await moveTask({
    ...base,
    expectedRevision: moved.revision,
    selector: { id },
    destination: { mode: "place", anchor: { id: "o" }, position: "before" },
  })
  expect(await readFile(path, "utf8")).toBe(prefix + block + other)
})

test("plain dash can move under a checkbox and keep its status at EOF", async () => {
  const { root, project } = await fixture("Dash")
  const path = join(root, "TODO.md")
  const original = "- [X]  First #id/a\n- Last #id/b #status/wip"
  await writeFile(path, original)
  const result = await moveTask({
    project,
    relPath: "TODO.md",
    expectedRevision: taskRevision(original),
    selector: { id: "b" },
    destination: { mode: "place", anchor: { id: "a" }, position: "child" },
  })
  expect(result.task.parentKey).toBeTruthy()
  expect(result.task.status).toBe("wip")
  expect(await readFile(path, "utf8")).toBe(original.replace("- Last", "  - Last"))
})
