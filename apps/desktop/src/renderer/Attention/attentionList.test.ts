import { DEFAULT_TASK_PRIORITY_FORMAT } from "@pi-lab/local-db/editor-settings"
import fc from "fast-check"
import { describe, expect, test } from "vitest"
import { ATTENTION_KINDS } from "../../shared/attention"
import {
  type AttentionFilter,
  filterItems,
  groupItems,
  type MachineItem,
  sortItems,
} from "./attentionList"

function item(fields: Partial<MachineItem>): MachineItem {
  return {
    key: fields.key ?? "k",
    projectId: "p1",
    projectName: "Alpha",
    kind: "task-review",
    title: "Title",
    detail: null,
    priority: null,
    since: null,
    link: { to: "project" },
    fingerprint: "f",
    triage: null,
    machineId: null,
    machineName: null,
    ...fields,
  }
}

const ALL: AttentionFilter = { projects: [], kind: null, search: "", triaged: false }

describe("filterItems", () => {
  test("keeps the chosen projects across machines, the kind, and the search words", () => {
    const items = [
      item({ key: "a", projectId: "p1", title: "Check ablation" }),
      item({ key: "b", projectId: "p1", machineId: "m2", title: "Check plots" }),
      item({ key: "c", projectId: "p2", kind: "stale", title: "Beta" }),
    ]
    const keys = (filter: Partial<AttentionFilter>) =>
      filterItems(items, { ...ALL, ...filter }).map((kept) => kept.key)

    expect(keys({})).toEqual(["a", "b", "c"])
    expect(keys({ projects: ["m2/p1", "local/p2"] })).toEqual(["b", "c"])
    expect(keys({ kind: "stale" })).toEqual(["c"])
    expect(keys({ search: "CHECK plots" })).toEqual(["b"])
  })

  test("shows triaged items only in the triaged view", () => {
    const items = [
      item({ key: "a" }),
      item({ key: "b", triage: { dismissed: true, snoozedUntil: null } }),
    ]
    expect(filterItems(items, ALL).map((kept) => kept.key)).toEqual(["a"])
    expect(filterItems(items, { ...ALL, triaged: true }).map((kept) => kept.key)).toEqual(["b"])
  })
})

describe("sortItems", () => {
  test("urgent first, then unknown priority last, then longest waiting", () => {
    const sorted = sortItems(
      [
        item({ key: "none-old", since: 1 }),
        item({ key: "low", priority: "low" }),
        item({ key: "p0", priority: "p0", since: 50 }),
        item({ key: "urgent-old", priority: "urgent", since: 10 }),
      ],
      DEFAULT_TASK_PRIORITY_FORMAT,
    )
    expect(sorted.map((kept) => kept.key)).toEqual(["urgent-old", "p0", "low", "none-old"])
  })

  test("is a permutation and stable under re-sorting", () => {
    const arbitraryItem = fc.record({
      key: fc.uuid(),
      priority: fc.constantFrom(null, "urgent", "high", "medium", "low", "odd"),
      since: fc.option(fc.integer({ min: 0, max: 1_000 }), { nil: null }),
      title: fc.string(),
    })
    fc.assert(
      fc.property(fc.array(arbitraryItem), (fields) => {
        const items = fields.map((field) => item(field))
        const once = sortItems(items, DEFAULT_TASK_PRIORITY_FORMAT)
        expect(once.map((kept) => kept.key).sort()).toEqual(items.map((kept) => kept.key).sort())
        expect(sortItems(once, DEFAULT_TASK_PRIORITY_FORMAT)).toEqual(once)
      }),
    )
  })
})

describe("groupItems", () => {
  const items = [
    item({ key: "a", projectId: "p2", projectName: "Beta", kind: "stale" }),
    item({ key: "b", projectId: "p1", projectName: "Alpha", kind: "agent-waiting" }),
    item({ key: "c", projectId: "p1", projectName: "Alpha", machineId: "m2", machineName: "Lab" }),
  ]

  test("by project, sorted by name, with a machine's copy apart", () => {
    const groups = groupItems(items, "project")
    expect(groups.map((group) => [group.key, group.machineName, group.items.length])).toEqual([
      ["local/p1", null, 1],
      ["m2/p1", "Lab", 1],
      ["local/p2", null, 1],
    ])
  })

  test("by kind in the kinds' order, or all in one group", () => {
    expect(groupItems(items, "kind").map((group) => group.key)).toEqual(
      ATTENTION_KINDS.filter((kind) => ["stale", "agent-waiting", "task-review"].includes(kind)),
    )
    expect(groupItems(items, "none").map((group) => group.items.length)).toEqual([3])
    expect(groupItems([], "none")).toEqual([])
  })
})
