import {
  DEFAULT_TASK_PRIORITY_FORMAT,
  type TaskPriorityFormat,
} from "@pi-lab/local-db/editor-settings"
import { describe, expect, test } from "vitest"
import {
  findArtifacts,
  libraryItemTarget,
  type ResearchQuestionIndex,
  resolveResearchBranch,
  taskPriorityLevel,
} from "./taskMeta"

describe("taskPriorityLevel", () => {
  test("maps clear free-text values to the four levels, ignoring case", () => {
    const level = (value: string | null) => taskPriorityLevel(value, DEFAULT_TASK_PRIORITY_FORMAT)
    expect(level("P0")).toBe("urgent")
    expect(level("critical")).toBe("urgent")
    expect(level("Urgent")).toBe("urgent")
    expect(level("p1")).toBe("high")
    expect(level("HIGH")).toBe("high")
    expect(level("p2")).toBe("medium")
    expect(level("normal")).toBe("medium")
    expect(level("p3")).toBe("low")
    expect(level("low")).toBe("low")
    expect(level("someday")).toBeNull()
    expect(level(null)).toBeNull()
  })

  test("uses a custom mapping, including the values PI Lab writes", () => {
    const format: TaskPriorityFormat = {
      write: { urgent: "P0", high: "P1", medium: "P2", low: "P3" },
      read: { urgent: ["now"], high: [], medium: ["someday"], low: [] },
    }
    expect(taskPriorityLevel("now", format)).toBe("urgent")
    expect(taskPriorityLevel("p1", format)).toBe("high")
    expect(taskPriorityLevel("someday", format)).toBe("medium")
    // Values that are only in the default mapping are no longer read.
    expect(taskPriorityLevel("critical", format)).toBeNull()
  })
})

const index: ResearchQuestionIndex = {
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
      { id: "RQ0.1", parentId: "RQ0", parentLabel: "Unclassified", text: "Data order?" },
    ],
  },
}

describe("resolveResearchBranch", () => {
  test("resolves a subquestion and its research question", () => {
    expect(resolveResearchBranch("rq1.1", index)).toEqual({
      question: { id: "RQ1", status: "found", title: "Warmup", text: "Does warmup help?" },
      subquestion: { id: "RQ1.1", status: "found", text: "Fewer spikes?" },
    })
  })

  test("resolves a research question tag alone", () => {
    expect(resolveResearchBranch("RQ1", index)).toEqual({
      question: { id: "RQ1", status: "found", title: "Warmup", text: "Does warmup help?" },
      subquestion: null,
    })
  })

  test("shows RQ0 as unclassified and unknown ids as missing", () => {
    expect(resolveResearchBranch("RQ0.1", index)?.question.status).toBe("unclassified")
    expect(resolveResearchBranch("RQ0.1", index)?.subquestion?.status).toBe("found")
    expect(resolveResearchBranch("RQ7.3", index)).toEqual({
      question: { id: "RQ7", status: "missing", title: "", text: "" },
      subquestion: { id: "RQ7.3", status: "missing", text: "" },
    })
  })

  test("says when the files are missing", () => {
    const empty: ResearchQuestionIndex = {
      research: { relPath: "RESEARCH.md", found: false, questions: [] },
      experiments: { relPath: "EXPERIMENTS.md", found: false, subquestions: [] },
    }
    expect(resolveResearchBranch("RQ1.1", empty)).toEqual({
      question: { id: "RQ1", status: "no-file", title: "", text: "" },
      subquestion: { id: "RQ1.1", status: "no-file", text: "" },
    })
  })

  test("returns null for a tag that is not a research question id", () => {
    expect(resolveResearchBranch("warmup", index)).toBeNull()
  })
})

describe("findArtifacts", () => {
  test("finds links, images and file paths in the details", () => {
    const details = [
      "See https://example.org/paper and [the spec](docs/spec.md).",
      "![loss curve](md/attachments/loss.png)",
      "Data in `data/train.csv` and results/summary.pdf.",
      "[notes](<md/attachments/my notes.txt>)",
      "Again https://example.org/paper",
    ].join("\n")

    expect(findArtifacts(details, "TODO.md")).toEqual([
      {
        kind: "link",
        label: "https://example.org/paper",
        target: "https://example.org/paper",
        projectPath: null,
      },
      { kind: "document", label: "the spec", target: "docs/spec.md", projectPath: "docs/spec.md" },
      {
        kind: "image",
        label: "loss curve",
        target: "md/attachments/loss.png",
        projectPath: "md/attachments/loss.png",
      },
      {
        kind: "file",
        label: "data/train.csv",
        target: "data/train.csv",
        projectPath: "data/train.csv",
      },
      {
        kind: "document",
        label: "results/summary.pdf",
        target: "results/summary.pdf",
        projectPath: "results/summary.pdf",
      },
      {
        kind: "document",
        label: "notes",
        target: "md/attachments/my notes.txt",
        projectPath: "md/attachments/my notes.txt",
      },
    ])
  })

  test("resolves relative paths from the TODO file's folder", () => {
    expect(findArtifacts("![a](../img/a.png)", "notes/TODO.md")[0]?.projectPath).toBe("img/a.png")
    expect(findArtifacts("![a](../../a.png)", "notes/TODO.md")[0]?.projectPath).toBeNull()
  })
})

describe("libraryItemTarget", () => {
  test("links a Zotero item of the user or a group library, or a folder library's file", () => {
    expect(libraryItemTarget({ connected: true, kind: "zotero", libraryType: "user" }, "K1")).toBe(
      "zotero://select/library/items/K1",
    )
    expect(
      libraryItemTarget(
        { connected: true, kind: "zotero", libraryType: "group", libraryId: "42" },
        "K2",
      ),
    ).toBe("zotero://select/groups/42/items/K2")
    expect(
      libraryItemTarget({ connected: true, kind: "folder", folderPath: "/papers/" }, "ml/a.pdf"),
    ).toBe("/papers/ml/a.pdf")
  })
})
