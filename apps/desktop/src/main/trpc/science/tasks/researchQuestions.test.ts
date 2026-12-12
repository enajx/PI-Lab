import { describe, expect, test } from "vitest"
import { parseResearchQuestions, parseSubquestions } from "./researchQuestions"

describe("parseResearchQuestions", () => {
  test("reads each ### RQn heading and the question text below it", () => {
    const markdown = [
      "# Research",
      "",
      "## Questions",
      "",
      "### RQ1 · Does warmup help?",
      "",
      "Does a longer learning-rate warmup make small models",
      "train more stably?",
      "",
      "More notes that are not the question.",
      "",
      "### RQ2",
      "Is the effect the same for larger models?",
      "### Not a question",
      "Text.",
      "",
    ].join("\n")

    expect(parseResearchQuestions(markdown)).toEqual([
      {
        id: "RQ1",
        title: "Does warmup help?",
        question: "Does a longer learning-rate warmup make small models train more stably?",
      },
      { id: "RQ2", title: "", question: "Is the effect the same for larger models?" },
    ])
  })
})

describe("parseSubquestions", () => {
  test("reads the subquestion rows of the table under # Subquestions", () => {
    const markdown = [
      "# Experiments",
      "",
      "| ID | Status |",
      "| --- | --- |",
      "| E1 | RUNNING |",
      "",
      "# Subquestions",
      "",
      "| Research question | Subquestion ID | Subquestion |",
      "| --- | --- | --- |",
      '| [RQ1 · Does warmup help?](RESEARCH.md#rq1) | <a id="rq1.1"></a>RQ1.1 | Does warmup reduce loss spikes? |',
      '| [RQ1 · Does warmup help?](RESEARCH.md#rq1) | <a id="rq1.2"></a>RQ1.2 | Which warmup length works best? |',
      '| Unclassified | <a id="rq0.1"></a>RQ0.1 | Does the data order matter? |',
      "",
      "# Later",
      "",
      '| [RQ2](RESEARCH.md#rq2) | <a id="rq2.1"></a>RQ2.1 | Not under Subquestions |',
      "",
    ].join("\n")

    expect(parseSubquestions(markdown)).toEqual([
      {
        id: "RQ1.1",
        parentId: "RQ1",
        parentLabel: "RQ1 · Does warmup help?",
        text: "Does warmup reduce loss spikes?",
      },
      {
        id: "RQ1.2",
        parentId: "RQ1",
        parentLabel: "RQ1 · Does warmup help?",
        text: "Which warmup length works best?",
      },
      {
        id: "RQ0.1",
        parentId: "RQ0",
        parentLabel: "Unclassified",
        text: "Does the data order matter?",
      },
    ])
  })

  test("reads a subquestion whose ID cell also keeps its former ID", () => {
    const markdown = [
      "# Subquestions",
      "",
      "| Parent research question | Subquestion ID | Subquestion |",
      "|---|---|---|",
      '| [RQ1 · Warmup](RESEARCH.md#rq1) | <a id="rq1.3"></a>RQ1.3 (was RQ0.2) | Does data order matter? |',
      "",
    ].join("\n")
    expect(parseSubquestions(markdown)).toEqual([
      {
        id: "RQ1.3",
        parentId: "RQ1",
        parentLabel: "RQ1 · Warmup",
        text: "Does data order matter?",
      },
    ])
  })

  test("returns no subquestions when the heading is missing", () => {
    expect(parseSubquestions("# Experiments\n\n| a | b |\n| - | - |\n| 1 | 2 |\n")).toEqual([])
  })
})
