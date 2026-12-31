import { Button } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  type LucideIcon,
  Play,
  Search,
} from "lucide-react"
import { type ReactNode, useRef, useState } from "react"
import { isActiveStatus } from "../../../shared/experimentView"
import { useTranslate } from "../../i18n/language"
import { menuHandlers } from "../../routes/_shell/components/PaperMenu"
import { useTRPC } from "../../trpc/react"
import { EdgeResizeHandle } from "../EdgeResizeHandle"
import { ExperimentDetail } from "./Experiments"
import {
  COLUMN_WIDTHS,
  type ColumnId,
  compareRows,
  isSet,
  matches,
  nextSort,
  type Row,
  readTableView,
  readWidths,
  saveTableView,
  saveWidths,
  type TableView,
} from "./experimentTable"
import { FilterButton } from "./FilterButton"
import { usePanelInput } from "./panelInput"
import { ResultWarnings } from "./ResultWarnings"
import { useExperimentActions } from "./useExperimentActions"

interface PanelActions {
  projectId: string
  onOpen: (id: string) => void
  onClose: () => void
}

const field =
  "h-8 min-w-0 rounded-md border border-border bg-background px-2 text-xs text-foreground focus-visible:ring-1 focus-visible:ring-ring"
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
const NO_WARNINGS: string[] = []

const COLUMNS: { id: ColumnId; label: string }[] = [
  { id: "id", label: "Experiment" },
  { id: "project", label: "Project" },
  { id: "status", label: "Status" },
  { id: "machine", label: "Machine" },
  { id: "runs", label: "Runs" },
  { id: "latest", label: "Latest data" },
]

/** One icon button in the Actions column. */
function RowAction({
  label,
  name,
  icon: Icon,
  disabled,
  onClick,
}: {
  label: string
  name: string
  icon: LucideIcon
  disabled: boolean
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="px-2"
      title={label}
      aria-label={`${label} ${name}`}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon className="size-3.5" aria-hidden />
    </Button>
  )
}

/** The table's rows and headers. A header click sorts, and its right edge sets the column width. */
function ExperimentTable({
  sort,
  onSort,
  children,
}: {
  sort: TableView["sort"]
  onSort: (sort: TableView["sort"]) => void
  children: ReactNode
}) {
  const t = useTranslate()
  const [widths, setWidths] = useState(readWidths)
  const name = useRef<HTMLTableCellElement>(null)
  const [nameWidth, setNameWidth] = useState<number>(COLUMN_WIDTHS.id)
  /** The name column fills the free space until a width is set. Then it keeps the width it had. */
  const resized = (column: ColumnId, width: number) => ({
    ...widths,
    id: widths.id ?? nameWidth,
    [column]: Math.round(width),
  })
  const widthOf = (column: ColumnId) => widths[column] ?? COLUMN_WIDTHS[column]
  const total = COLUMNS.reduce((sum, { id }) => sum + widthOf(id), COLUMN_WIDTHS.actions)
  return (
    // Fill the height, so a sideways scrollbar stays below the rows of a short table.
    <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border">
      <table className="w-full table-fixed text-left" style={{ minWidth: total }}>
        <colgroup>
          {COLUMNS.map(({ id }) => (
            <col
              key={id}
              style={id === "id" && widths.id === undefined ? undefined : { width: widthOf(id) }}
            />
          ))}
          <col style={{ width: COLUMN_WIDTHS.actions }} />
          {widths.id !== undefined && <col />}
        </colgroup>
        <thead
          className="sticky top-0 z-10 bg-muted text-muted-foreground"
          // The window can change size at any time, so measure just before a drag can start.
          onPointerEnter={() => setNameWidth(name.current?.offsetWidth ?? COLUMN_WIDTHS.id)}
        >
          <tr>
            {COLUMNS.map(({ id, label }) => {
              const sorted = sort?.column === id ? sort : null
              const Arrow = sorted?.descending ? ArrowDown : ArrowUp
              return (
                <th
                  key={id}
                  ref={id === "id" ? name : undefined}
                  className="relative font-medium"
                  aria-sort={sorted ? (sorted.descending ? "descending" : "ascending") : undefined}
                >
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-1 px-3 py-2 hover:text-foreground"
                    onClick={() => onSort(nextSort(sort, id))}
                  >
                    <span className="truncate">{t(label)}</span>
                    {sorted && <Arrow className="size-3 shrink-0" aria-hidden />}
                  </button>
                  <span aria-hidden className="absolute inset-y-2 right-0 w-px bg-border" />
                  <EdgeResizeHandle
                    side="right"
                    width={widths[id] ?? (id === "id" ? nameWidth : COLUMN_WIDTHS[id])}
                    min={56}
                    max={800}
                    onResize={(width) => setWidths(resized(id, width))}
                    onResizeEnd={(width) => saveWidths(resized(id, width))}
                    testId={`experiment-column-${id}`}
                  />
                </th>
              )
            })}
            <th className="truncate px-3 py-2 font-medium">{t("Actions")}</th>
            {widths.id !== undefined && <td />}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

/** A temporary view of other projects leaves the original workspace and selection in place. */
export function Overview(props: PanelActions | { standalone: true }) {
  const t = useTranslate()
  const api = useTRPC().science.experiments
  const standalone = "standalone" in props
  const viewKey = `pi-lab.experiments.view.${standalone ? "tab" : "window"}`
  const { relPath, defaultResultsFolder } = usePanelInput(standalone ? "" : props.projectId)
  const [selected, setSelected] = useState<Pick<Row, "projectId" | "project" | "id"> | null>(null)
  const [search, setSearch] = useState("")
  const [view, setView] = useState(() => readTableView(viewKey))
  const [archived, setArchived] = useState(false)
  const overview = useQuery(
    api.overview.queryOptions(
      { relPath, defaultResultsFolder },
      { enabled: !selected, refetchInterval: 30000, retry: false },
    ),
  )
  // A PI Lab server on another computer can be older and leave out the newer fields.
  const rows = (overview.data?.rows ?? []).map((row) => ({
    ...row,
    machine: row.machine ?? "",
    command: row.command ?? "",
    folder: row.folder ?? null,
  }))
  const actions = useExperimentActions({
    onOpen: (target) => {
      const row = rows.find((r) => r.projectId === target.projectId && r.id === target.id)
      if (row) open(row)
    },
    onLeave: standalone ? () => undefined : props.onClose,
  })
  const changeView = (change: Partial<TableView>) => {
    const next = { ...view, ...change }
    setView(next)
    saveTableView(viewKey, next)
  }
  if (selected)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b border-border p-2 text-xs">
          <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>
            <ArrowLeft className="size-3.5" aria-hidden />
            {t("All experiments")}
          </Button>
          <span className="truncate text-muted-foreground">{selected.project}</span>
        </div>
        <ExperimentDetail
          key={selected.id}
          projectId={selected.projectId}
          id={selected.id}
          onOpen={(id) => setSelected({ ...selected, id })}
        />
      </div>
    )
  const projects = new Map(rows.map((row) => [row.projectId, row.project]))
  // A project kept from earlier can be gone. Its rows would then all be hidden.
  const project = projects.has(view.project) ? view.project : ""
  const filters = view.filters.filter(isSet)
  /** The values in a column, with the chosen ones that no row has now. */
  const choices = (column: "status" | "machine") =>
    [
      ...new Set([
        ...rows.map((row) => row[column]),
        ...view.filters.filter((f) => f.field === column).flatMap((f) => f.values),
      ]),
    ]
      .filter(Boolean)
      .sort(byName.compare)
  const needle = search.trim().toLocaleLowerCase()
  const items = rows
    .filter(
      (row) =>
        row.archived === archived &&
        (!project || row.projectId === project) &&
        filters.every((filter) => matches(row, filter)) &&
        (!needle ||
          [row.id, row.title, row.project, row.machine].some((s) =>
            s.toLocaleLowerCase().includes(needle),
          )),
    )
    .sort((a, b) => compareRows(a, b, view.sort, standalone))
  function open(row: Row) {
    if ("projectId" in props && row.projectId === props.projectId && !archived) {
      props.onClose()
      props.onOpen(row.id)
    } else setSelected(row)
  }
  return (
    <section
      data-testid="tracking-overview"
      className="flex min-h-0 flex-1 flex-col gap-3 p-3 text-xs"
    >
      <div className="flex items-center gap-2">
        <select
          className={`${field} w-44`}
          aria-label={t("Project")}
          value={project}
          onChange={(e) => changeView({ project: e.target.value })}
        >
          <option value="">{t("All projects")}</option>
          {[...projects]
            .sort((a, b) => byName.compare(a[1], b[1]))
            .map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
        </select>
        <div className="flex shrink-0 rounded-md bg-muted p-0.5">
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              aria-pressed={archived === value}
              className="rounded px-2 py-1.5 text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
              onClick={() => setArchived(value)}
            >
              {value ? t("Archived") : t("Active")}
            </button>
          ))}
        </div>
        <div className="relative min-w-24 flex-1">
          <Search aria-hidden className="absolute top-2 left-2 size-4 text-muted-foreground" />
          <input
            className={`${field} w-full pl-8`}
            type="search"
            placeholder={t("Search experiments")}
            aria-label={t("Search experiments")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <FilterButton
          filters={view.filters}
          choices={{ status: choices("status"), machine: choices("machine") }}
          onChange={(next) => changeView({ filters: next })}
        />
      </div>
      {overview.error && (
        <p role="alert" className="text-destructive">
          {overview.error.message}
        </p>
      )}
      <ResultWarnings warnings={overview.data?.warnings ?? NO_WARNINGS} />
      {actions.element}
      {overview.isPending ? (
        <p>{t("Loading…")}</p>
      ) : items.length === 0 ? (
        <p className="p-6 text-center text-muted-foreground">{t("No matching experiments.")}</p>
      ) : (
        <ExperimentTable sort={view.sort} onSort={(sort) => changeView({ sort })}>
          {items.map((row) => {
            const menu = menuHandlers((place) => actions.openMenu(row, place))
            return (
              <tr
                key={JSON.stringify([row.projectId, row.id])}
                className="border-border border-t hover:bg-muted/40"
                onContextMenu={menu.onContextMenu}
              >
                <td className="px-3 py-2">
                  <button
                    className="block w-full truncate text-left font-medium hover:underline"
                    title={row.title === row.id ? row.id : `${row.id}\n${row.title}`}
                    type="button"
                    onClick={() => open(row)}
                    onKeyDown={menu.onKeyDown}
                  >
                    {row.id}
                  </button>
                </td>
                <td className="truncate px-3 py-2" title={row.project}>
                  {row.project}
                </td>
                <td className="truncate px-3 py-2" title={row.status}>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{row.status}</span>
                </td>
                <td className="truncate px-3 py-2" title={row.machine}>
                  {row.machine || "–"}
                </td>
                <td className="truncate px-3 py-2 tabular-nums">{row.runs}</td>
                <td className="truncate px-3 py-2 text-muted-foreground tabular-nums">
                  {row.latest
                    ? new Date(row.latest).toLocaleString(undefined, {
                        dateStyle: "short",
                        timeStyle: "short",
                      })
                    : "–"}
                </td>
                <td className="whitespace-nowrap px-1">
                  <RowAction
                    label={t("Start")}
                    name={row.id}
                    icon={Play}
                    disabled={actions.pending || isActiveStatus(row.status)}
                    onClick={() => actions.start(row)}
                  />
                  <RowAction
                    label={archived ? t("Restore") : t("Archive")}
                    name={row.id}
                    icon={archived ? ArchiveRestore : Archive}
                    disabled={actions.pending}
                    onClick={() => actions.setArchived(row)}
                  />
                </td>
              </tr>
            )
          })}
        </ExperimentTable>
      )}
    </section>
  )
}
