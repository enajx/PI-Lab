import { describe, expect, test } from "vitest"
import {
  addListResource,
  listResources,
  parseTaskDocument,
  renderUpdatedTask,
  taskRevision,
} from "./markdown"

const project = { id: "p1", name: "Alpha" }

describe("parseTaskDocument", () => {
  test("parses ordinary and tagged tasks, headings, custom WIP, and indented details", () => {
    const content = [
      "# Queue",
      "",
      "- [ ] plain human task",
      "  Explanation stays with the task.",
      "  - supporting note",
      "",
      "## Active",
      "- [~] Experiment #id/task-7 #status/wip #priority/high #label/lab #label/gpu #owner/ada",
      "  More detail.",
      "- [x] Shipped",
      "",
    ].join("\n")

    const parsed = parseTaskDocument(content, project, "TODO.md")

    expect(parsed.revision).toBe(taskRevision(content))
    expect(parsed.tasks).toHaveLength(3)
    expect(parsed.tasks[0]).toMatchObject({
      id: null,
      title: "plain human task",
      details: "Explanation stays with the task.\n- supporting note",
      status: "planned",
      heading: { label: "Queue", path: ["Queue"] },
      source: { line: 3 },
    })
    expect(parsed.tasks[1]).toMatchObject({
      id: "task-7",
      title: "Experiment",
      details: "More detail.",
      status: "wip",
      priority: "high",
      labels: ["lab", "gpu"],
      owner: "ada",
      heading: { label: "Active", path: ["Queue", "Active"] },
    })
    expect(parsed.tasks[2]?.status).toBe("done")
  })

  test("a checkbox under a task is its sub-task; deeper checkboxes stay its description", () => {
    const content = [
      "# Work",
      "- [ ] Parent",
      "  Parent detail.",
      "  - [ ] Child one",
      "    Child detail.",
      "    - [ ] Deep step",
      "  - [x] Child two",
      "- Plain group",
      "  - [ ] Under a plain bullet",
      "- [ ] Next",
      "",
    ].join("\n")
    const parsed = parseTaskDocument(content, project, "TODO.md")

    expect(parsed.tasks.map((task) => task.title)).toEqual([
      "Parent",
      "Child one",
      "Child two",
      "Plain group",
      "Under a plain bullet",
      "Next",
    ])
    const [parent, one, two, group, plain, next] = parsed.tasks
    expect(parent).toMatchObject({ parentKey: null, details: "Parent detail." })
    expect(one).toMatchObject({
      parentKey: parent?.key,
      status: "planned",
      details: "Child detail.\n- [ ] Deep step",
    })
    expect(two).toMatchObject({ parentKey: parent?.key, status: "done" })
    expect(plain?.parentKey).toBe(group?.key)
    expect(next?.parentKey).toBeNull()
  })

  test("selects one deterministic board depth and maps nested tasks to its section", () => {
    const content = [
      "# Root",
      "## Planned",
      "- [ ] Plan",
      "### Notes",
      "- [ ] Nested note",
      "## Doing",
      "- [~] Work",
      "## Done",
      "- [x] Ship",
      "",
    ].join("\n")
    const parsed = parseTaskDocument(content, project, "TODO.md")

    expect(parsed.boardHeadings.map((heading) => heading.label)).toEqual([
      "Planned",
      "Doing",
      "Done",
    ])
    const labels = new Map(parsed.boardHeadings.map((heading) => [heading.key, heading.label]))
    expect(
      parsed.tasks.map((task) => (task.boardHeadingKey ? labels.get(task.boardHeadingKey) : null)),
    ).toEqual(["Planned", "Planned", "Doing", "Done"])
  })

  test("chooses the most numerous repeated depth", () => {
    const content = ["# One", "## One A", "## One B", "# Two", "## Two A", "## Two B", ""].join(
      "\n",
    )
    const parsed = parseTaskDocument(content, project, "TODO.md")

    expect(parsed.boardHeadings.map((heading) => heading.label)).toEqual([
      "One A",
      "One B",
      "Two A",
      "Two B",
    ])
  })

  test("breaks equal heading-count ties toward the shallower depth", () => {
    const content = ["# One", "## One child", "# Two", "## Two child", ""].join("\n")
    const parsed = parseTaskDocument(content, project, "TODO.md")

    expect(parsed.boardHeadings.map((heading) => heading.label)).toEqual(["One", "Two"])
  })

  test("ignores checkbox-like lines inside fenced code blocks", () => {
    const parsed = parseTaskDocument(
      "```md\n- [ ] not a task\n```\n- [ ] real task\n",
      project,
      "TODO.md",
    )
    expect(parsed.tasks.map((task) => task.title)).toEqual(["real task"])
  })

  test("retains unknown hashtags as human title text", () => {
    const parsed = parseTaskDocument("- [ ] Read #paper #label/review\n", project, "TODO.md")
    expect(parsed.tasks[0]?.title).toBe("Read #paper")
    expect(parsed.tasks[0]?.labels).toEqual(["review"])
  })

  test("assigns a stable id only when a task is rewritten", () => {
    const content = "- [ ] untouched\n  detail\n"
    const parsed = parseTaskDocument(content, project, "TODO.md")
    const task = parsed.tasks[0]
    if (!task) throw new Error("fixture task missing")

    expect(task.id).toBeNull()
    const rewritten = renderUpdatedTask(
      task,
      {
        title: task.title,
        details: task.details,
        status: "wip",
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
      "\n",
    )
    expect(rewritten.block).toContain(`#id/${rewritten.id}`)
    expect(rewritten.block).toContain("#status/wip")
    expect(rewritten.block).toContain("  detail")
  })

  test("reads the review status and the review outcome tag, and writes them back", () => {
    const content = [
      "- [~] Waiting #id/a1 #status/review",
      "- [x] Approved work #id/a2 #status/done #review/approved",
      "- [~] Sent back #id/a3 #status/wip #review/changes",
      "",
    ].join("\n")
    const [waiting, approved, sentBack] = parseTaskDocument(content, project, "TODO.md").tasks
    expect(waiting).toMatchObject({ title: "Waiting", status: "review", review: null })
    expect(approved).toMatchObject({ title: "Approved work", status: "done", review: "approved" })
    expect(sentBack).toMatchObject({ title: "Sent back", status: "wip", review: "changes" })
    if (!waiting) throw new Error("fixture task missing")
    const rewritten = renderUpdatedTask(
      waiting,
      { ...waiting, status: "review", review: "changes" },
      "\n",
    )
    expect(rewritten.block).toBe("- [~] Waiting #id/a1 #status/review #review/changes\n")
  })

  test("reads the research question tag and keeps it out of the title", () => {
    const parsed = parseTaskDocument(
      "- [ ] Sweep learning rates #rq/RQ1.2 #priority/p1\n",
      project,
      "TODO.md",
    )
    expect(parsed.tasks[0]).toMatchObject({
      title: "Sweep learning rates",
      rq: "RQ1.2",
      priority: "p1",
    })
  })

  test("writes the research question tag when a task is rewritten", () => {
    const parsed = parseTaskDocument("- [ ] Sweep learning rates\n", project, "TODO.md")
    const task = parsed.tasks[0]
    if (!task) throw new Error("fixture task missing")
    const rewritten = renderUpdatedTask(
      task,
      {
        title: task.title,
        details: "",
        status: "planned",
        priority: null,
        labels: [],
        owner: null,
        rq: "RQ2",
        review: null,
        blocks: [],
        blockedBy: [],
        related: [],
        resourceTags: [],
        issue: null,
      },
      "\n",
    )
    expect(rewritten.block).toBe(
      `- [ ] Sweep learning rates #id/${rewritten.id} #status/planned #rq/RQ2\n`,
    )
  })

  test("reads link and resource tags, keeps them out of the title and writes them back", () => {
    const content =
      "- [ ] Train model #paper #id/t1 #blocks/t2 #blocked-by/t0 #related/t3 #related/t4 " +
      "#resource/https://example.org/paper#sec-2 #resource/docs/run%20notes.md\n"
    const task = parseTaskDocument(content, project, "TODO.md").tasks[0]
    if (!task) throw new Error("fixture task missing")
    expect(task).toMatchObject({
      title: "Train model #paper",
      blocks: ["t2"],
      blockedBy: ["t0"],
      related: ["t3", "t4"],
      resources: [
        {
          target: "https://example.org/paper#sec-2",
          label: "https://example.org/paper#sec-2",
          style: "tag",
        },
        { target: "docs/run notes.md", label: "docs/run notes.md", style: "tag" },
      ],
    })
    const rewritten = renderUpdatedTask(task, { ...task, status: "wip" }, "\n")
    expect(rewritten.block).toBe(
      "- [~] Train model #paper #id/t1 #status/wip #blocks/t2 #blocked-by/t0 #related/t3 " +
        "#related/t4 #resource/https://example.org/paper#sec-2 #resource/docs/run%20notes.md\n",
    )
  })

  test("reads a Resources: list of Markdown links and paths in the details", () => {
    const content = [
      "- [ ] Write report #id/r1",
      "  Context first.",
      "  Resources:",
      "  - [Attention \\[2017\\]](zotero://select/library/items/ABCD1234)",
      "  - ![plot](md/attachments/plot.png)",
      "  - /Users/someone/data/raw file.csv",
      "  After the list.",
      "  - [Not a resource](https://example.org/later)",
      "",
    ].join("\n")
    const task = parseTaskDocument(content, project, "TODO.md").tasks[0]
    expect(task?.resources).toEqual([
      {
        target: "zotero://select/library/items/ABCD1234",
        label: "Attention [2017]",
        style: "list",
      },
      { target: "md/attachments/plot.png", label: "plot", style: "list" },
      {
        target: "/Users/someone/data/raw file.csv",
        label: "/Users/someone/data/raw file.csv",
        style: "list",
      },
    ])
    expect(task?.blocks).toEqual([])
  })

  test("a plain checkbox has no links and no resources", () => {
    const task = parseTaskDocument("- [ ] plain\n", project, "TODO.md").tasks[0]
    expect(task).toMatchObject({ blocks: [], blockedBy: [], related: [], resources: [] })
  })

  test("reads a Resources: list after a blank line and autolinks, and writes targets with parentheses safely", () => {
    const details = "Resources:\n\n- <https://x.org/a>\n- [b](b.pdf)"
    expect(listResources(details)).toEqual([
      { target: "https://x.org/a", label: "https://x.org/a", style: "list" },
      { target: "b.pdf", label: "b", style: "list" },
    ])
    const doi = "https://doi.org/10.1016/S0140-6736(20)30183-5"
    const written = addListResource(details, { target: doi, label: "Paper", embed: false })
    expect(written).toBe(`Resources:\n\n- <https://x.org/a>\n- [b](b.pdf)\n- [Paper](<${doi}>)`)
    expect(listResources(written).at(-1)).toEqual({ target: doi, label: "Paper", style: "list" })
  })
})

test("a heading in a nested fence stays in the moved task block", () => {
  const block = "- [ ] Parent\n  ~~~md\n  # Sample\n  - example\n  ~~~\n"
  const document = parseTaskDocument(`${block}  # Next\n- [ ] Other\n`, project, "TODO.md")
  expect(document.tasks[0]?.subtreeEnd).toBe(block.length)
})
