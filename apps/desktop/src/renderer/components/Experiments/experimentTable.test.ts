import { expect, test } from "vitest"
import { compareRows, type Filter, matches, nextSort, type Row } from "./experimentTable"

const row: Row = {
  projectId: "p",
  project: "Weather",
  id: "Rain-Model",
  title: "Rain",
  description: "",
  status: "COMPLETED",
  machine: "worker-1",
  command: "",
  folder: null,
  runs: 3,
  started: new Date("2026-02-01T12:00").getTime(),
  latest: new Date("2026-03-02T12:00").getTime(),
  reports: [],
  flag: null,
  archived: false,
}

test.each<[Filter, boolean]>([
  [{ field: "status", op: "is", values: ["FAILED", "COMPLETED"] }, true],
  [{ field: "status", op: "is not", values: ["COMPLETED"] }, false],
  [{ field: "machine", op: "is not", values: ["worker-2"] }, true],
  [{ field: "id", op: "contains", values: ["rain"] }, true],
  [{ field: "id", op: "does not contain", values: ["rain"] }, false],
  [{ field: "id", op: "is", values: ["rain"] }, false],
  [{ field: "runs", op: "≥", values: ["3"] }, true],
  [{ field: "runs", op: "<", values: ["3"] }, false],
  [{ field: "latest", op: "before", values: ["2026-03-02"] }, false],
  [{ field: "latest", op: "after", values: ["2026-03-02"] }, false],
  [{ field: "latest", op: "after", values: ["2026-03-01"] }, true],
  [{ field: "flag", op: "is not", values: ["star"] }, true],
  [{ field: "started", op: "after", values: ["2026-03-01"] }, false],
])("filter %j gives %j", (filter, expected) => {
  expect(matches(row, filter)).toBe(expected)
})

test("rows without a value come last in both directions, and a third click clears the sort", () => {
  const rows = [
    { ...row, id: "none", machine: "" },
    { ...row, id: "ten", machine: "worker-10" },
    { ...row, id: "two", machine: "worker-2" },
  ]
  const up = nextSort(null, "machine")
  const down = nextSort(up, "machine")
  const order = (sort: typeof up) =>
    [...rows].sort((a, b) => compareRows(a, b, sort, false)).map((r) => r.id)
  expect(order(up)).toEqual(["two", "ten", "none"])
  expect(order(down)).toEqual(["ten", "two", "none"])
  expect(nextSort(down, "machine")).toBeNull()
  expect(nextSort(down, "runs")).toEqual({ column: "runs", descending: false })
})

test("without a chosen column, running experiments come first in the tab", () => {
  const old = { ...row, id: "old", status: "RUNNING", latest: 1 }
  expect(compareRows(old, row, null, true)).toBeLessThan(0)
  expect(compareRows(old, row, null, false)).toBeGreaterThan(0)
})
