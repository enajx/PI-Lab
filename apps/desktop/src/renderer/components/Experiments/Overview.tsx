import { Button } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  type LucideIcon,
  Search,
} from "lucide-react"
import { type ReactNode, useRef, useState } from "react"
import { useTranslate } from "../../i18n/language"
import { menuHandlers } from "../../routes/_shell/components/PaperMenu"
import { useTRPC } from "../../trpc/react"
import { EdgeResizeHandle } from "../EdgeResizeHandle"
import { ColumnsMenu } from "./ColumnsMenu"
import { ExperimentDetail } from "./Experiments"
import {
  COLUMN_WIDTHS,
  type ColumnId,
  compareRows,
  FLAGS,
  formatDate,
  isSet,
  matches,
  matchesSearch,
  nextSort,
  type Row,
  readHiddenColumns,
  readTableView,
  readWidths,
  saveHiddenColumns,
  saveTableView,
  saveWidths,
  shownColumns,
  type TableView,
} from "./experimentTable"
import { FilterButton } from "./FilterButton"
import { FlagButtons } from "./FlagButtons"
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

/** Short links to an experiment's reports: "Report" for one, numbers for several. */
function ReportLinks({ row, onOpen }: { row: Row; onOpen: ((file: string) => void) | null }) {
  const t = useTranslate()
  if (!row.reports.length) return "–"
  return (
    <span className="flex flex-wrap gap-x-2">
      {row.reports.map((file, index) => {
        // The folder is the experiment's own, so the rest of the path is enough to tell them apart.
        const name = file.slice((row.folder?.length ?? -1) + 1)
        return (
          <button
            key={file}
            type="button"
            disabled={!onOpen}
            title={onOpen ? name : t("Analysis is turned off")}
            aria-label={`${t("Report")} ${row.id}: ${name}`}
            className="underline underline-offset-2 hover:text-foreground disabled:no-underline disabled:opacity-50"
            onClick={() => onOpen?.(file)}
          >
            {row.reports.length === 1 ? t("Report") : index + 1}
          </button>
        )
      })}
    </span>
  )
}

/** The table's rows and headers. A header click sorts, and its right edge sets the column width. */
function ExperimentTable({
  columns,
  pin,
  sort,
  onSort,
  children,
}: {
  columns: { id: ColumnId; label: string }[]
  /** The button at the right end of the header. */
  pin: ReactNode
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
  const total = columns.reduce(
    (sum, { id }) => sum + widthOf(id),
    COLUMN_WIDTHS.actions + COLUMN_WIDTHS.pin,
  )
  return (
    // Fill the height, so a sideways scrollbar stays below the rows of a short table.
    <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border">
      <table className="w-full table-fixed text-left" style={{ minWidth: total }}>
        <colgroup>
          {columns.map(({ id }) => (
            <col
              key={id}
              style={id === "id" && widths.id === undefined ? undefined : { width: widthOf(id) }}
            />
          ))}
          <col style={{ width: COLUMN_WIDTHS.actions }} />
          {widths.id !== undefined && <col />}
          <col style={{ width: COLUMN_WIDTHS.pin }} />
        </colgroup>
        <thead
          className="sticky top-0 z-10 bg-muted text-muted-foreground"
          // The window can change size at any time, so measure just before a drag can start.
          onPointerEnter={() => setNameWidth(name.current?.offsetWidth ?? COLUMN_WIDTHS.id)}
        >
          <tr>
            {columns.map(({ id, label }) => {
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
            {/* It stays in view when the table scrolls sideways. */}
            <td className="sticky right-0 bg-muted">
              <div className="flex items-center gap-1.5">
                <span aria-hidden className="h-4 w-px bg-border" />
                {pin}
              </div>
            </td>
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
  const [hidden, setHidden] = useState(readHiddenColumns)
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
    description: row.description ?? "",
    started: row.started ?? null,
    reports: row.reports ?? [],
    flag: row.flag ?? null,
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
  const columns = shownColumns(hidden)
  // A hidden column cannot show or change its order, so it does not sort.
  const sort = columns.some(({ id }) => id === view.sort?.column) ? view.sort : null
  const items = rows
    .filter(
      (row) =>
        row.archived === archived &&
        (!project || row.projectId === project) &&
        filters.every((filter) => matches(row, filter)) &&
        matchesSearch(row, search),
    )
    .sort((a, b) => compareRows(a, b, sort, standalone))
  function open(row: Row) {
    if ("projectId" in props && row.projectId === props.projectId && !archived) {
      props.onClose()
      props.onOpen(row.id)
    } else setSelected(row)
  }
  /** What a column after the name shows for one experiment. */
  function cell(row: Row, column: ColumnId): ReactNode {
    if (column === "reports") {
      const { openReport } = actions
      return <ReportLinks row={row} onOpen={openReport && ((file) => openReport(row, file))} />
    }
    if (column === "flag")
      return (
        <FlagButtons
          name={row.id}
          flag={row.flag}
          onChange={(flag) => actions.setFlag(row, flag)}
        />
      )
    if (column === "started" || column === "latest")
      return (
        <span title={formatDate(row[column])} className="text-muted-foreground">
          {formatDate(row[column])}
        </span>
      )
    if (column === "status")
      return (
        <span title={row.status} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
          {row.status}
        </span>
      )
    return <span title={String(row[column])}>{row[column] || (column === "runs" ? 0 : "–")}</span>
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
        <div className="relative ml-auto w-48 min-w-24">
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
          choices={{
            status: choices("status"),
            machine: choices("machine"),
            flag: FLAGS.map(({ id }) => id),
          }}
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
        <ColumnsMenu
          hidden={hidden}
          onChange={(next) => {
            setHidden(next)
            saveHiddenColumns(next)
          }}
        >
          {(pin) => (
            <ExperimentTable
              columns={columns}
              pin={pin}
              sort={sort}
              onSort={(next) => changeView({ sort: next })}
            >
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
                    {columns.slice(1).map(({ id }) => (
                      <td key={id} data-column={id} className="truncate px-3 py-2 tabular-nums">
                        {cell(row, id)}
                      </td>
                    ))}
                    <td className="whitespace-nowrap px-1">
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
        </ColumnsMenu>
      )}
    </section>
  )
}
