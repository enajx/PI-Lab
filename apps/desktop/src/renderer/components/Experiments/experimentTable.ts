import { isActiveStatus } from "../../../shared/experimentView"
import type { RouterOutputs } from "../../trpc/types"

export type Row = RouterOutputs["science"]["experiments"]["overview"]["rows"][number]
export type ColumnId = "id" | "project" | "status" | "machine" | "runs" | "latest"
export type Sort = { column: ColumnId; descending: boolean } | null

/** The columns a filter can test, and how each is compared. */
export const FILTER_FIELDS = {
  status: { label: "Status", kind: "choice" },
  machine: { label: "Machine", kind: "choice" },
  id: { label: "Name", kind: "text" },
  runs: { label: "Runs", kind: "number" },
  latest: { label: "Latest data", kind: "date" },
} as const
export type FilterField = keyof typeof FILTER_FIELDS

export const FILTER_OPS = {
  choice: ["is", "is not"],
  text: ["contains", "does not contain", "is", "is not"],
  number: ["=", "≠", ">", "≥", "<", "≤"],
  date: ["after", "before"],
} as const
export type FilterOp = (typeof FILTER_OPS)[keyof typeof FILTER_OPS][number]

/** One condition. `values` holds the chosen values of a choice, else at most one typed value. */
export interface Filter {
  field: FilterField
  op: FilterOp
  values: string[]
}

export const newFilter = (field: FilterField): Filter => ({
  field,
  op: FILTER_OPS[FILTER_FIELDS[field].kind][0],
  values: [],
})

/** A condition without a value does not filter yet. */
export const isSet = (filter: Filter): boolean => filter.values.some((value) => value.trim() !== "")

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })

/** The first moment of a local calendar day written as YYYY-MM-DD. */
const dayStart = (day: string): number => new Date(`${day}T00:00`).getTime()

/** Test one row against one condition. */
export function matches(row: Row, { field, op, values }: Filter): boolean {
  const typed = values[0]?.trim() ?? ""
  if (field === "runs") {
    const [runs, wanted] = [row.runs, Number(typed)]
    if (op === "=") return runs === wanted
    if (op === "≠") return runs !== wanted
    if (op === ">") return runs > wanted
    if (op === "≥") return runs >= wanted
    return op === "<" ? runs < wanted : runs <= wanted
  }
  if (field === "latest") {
    if (row.latest === null) return false
    // "After" a day starts with the next one.
    if (op === "before") return row.latest < dayStart(typed)
    const next = new Date(dayStart(typed))
    next.setDate(next.getDate() + 1)
    return row.latest >= next.getTime()
  }
  const value = row[field]
  if (field !== "id") return values.includes(value) === (op === "is")
  const [text, wanted] = [value.toLocaleLowerCase(), typed.toLocaleLowerCase()]
  if (op === "contains") return text.includes(wanted)
  if (op === "does not contain") return !text.includes(wanted)
  return (text === wanted) === (op === "is")
}

/** Compare one column. Rows without a value come last in both directions. */
function compareColumn(a: Row, b: Row, { column, descending }: NonNullable<Sort>): number {
  const [x, y] = [a[column], b[column]]
  const empty = (value: string | number | null) => value === null || value === ""
  if (empty(x) || empty(y)) return Number(empty(x)) - Number(empty(y))
  const order =
    typeof x === "number" && typeof y === "number" ? x - y : byName.compare(String(x), String(y))
  return descending ? -order : order
}

/** Without a chosen column: running first when asked, then the newest data. Ties keep a stable order. */
export function compareRows(a: Row, b: Row, sort: Sort, runningFirst: boolean): number {
  const rank = (row: Row) => (row.status === "RUNNING" ? 0 : isActiveStatus(row.status) ? 1 : 2)
  return (
    (sort
      ? compareColumn(a, b, sort)
      : (runningFirst ? rank(a) - rank(b) : 0) || (b.latest ?? 0) - (a.latest ?? 0)) ||
    byName.compare(a.id, b.id) ||
    byName.compare(a.project, b.project)
  )
}

/** A header click sorts ascending, then descending, then not at all, as in Analysis tables. */
export function nextSort(sort: Sort, column: ColumnId): Sort {
  if (sort?.column !== column) return { column, descending: false }
  return sort.descending ? null : { column, descending: true }
}

/** The chosen project, filters and sort, kept while the app runs. */
export interface TableView {
  project: string
  filters: Filter[]
  sort: Sort
}

export function readTableView(key: string): TableView {
  const raw = window.sessionStorage.getItem(key)
  return raw === null ? { project: "", filters: [], sort: null } : (JSON.parse(raw) as TableView)
}

export function saveTableView(key: string, view: TableView): void {
  window.sessionStorage.setItem(key, JSON.stringify(view))
}

export const COLUMN_WIDTHS: Record<ColumnId | "actions", number> = {
  id: 260,
  project: 140,
  status: 120,
  machine: 130,
  runs: 70,
  latest: 150,
  actions: 90,
}
export type Widths = Partial<Record<ColumnId, number>>
const WIDTHS_KEY = "pi-lab.experiments.columnWidths"

/** The widths the user set, kept between app starts. */
export function readWidths(): Widths {
  return JSON.parse(window.localStorage.getItem(WIDTHS_KEY) ?? "{}") as Widths
}

export function saveWidths(widths: Widths): void {
  window.localStorage.setItem(WIDTHS_KEY, JSON.stringify(widths))
}
