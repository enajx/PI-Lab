import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Archive, ArchiveRestore, ArrowLeft, Search } from "lucide-react"
import { useState } from "react"
import { useTranslate } from "../../i18n/language"
import { useTRPC } from "../../trpc/react"
import type { RouterOutputs } from "../../trpc/types"
import { ExperimentDetail } from "./Experiments"
import { usePanelInput } from "./panelInput"

type Row = RouterOutputs["science"]["experiments"]["overview"]["rows"][number]
interface PanelActions {
  projectId: string
  onOpen: (id: string) => void
  onClose: () => void
}

const field =
  "h-8 min-w-0 rounded-md border border-border bg-background px-2 text-xs text-foreground focus-visible:ring-1 focus-visible:ring-ring"
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })

/** Sort on recorded values. Keep ties stable between refreshes. */
function compare(a: Row, b: Row, sort: string): number {
  if (sort === "running") {
    const rank = (row: Row) =>
      row.status === "RUNNING" ? 0 : ["PENDING", "QUEUED"].includes(row.status) ? 1 : 2
    return rank(a) - rank(b) || compare(a, b, "latest")
  }
  if (sort === "latest" && a.latest !== b.latest) return (b.latest ?? 0) - (a.latest ?? 0)
  if (sort === "runs" && a.runs !== b.runs) return b.runs - a.runs
  if (sort === "project" && a.project !== b.project) return byName.compare(a.project, b.project)
  return (
    byName.compare(a.title, b.title) ||
    byName.compare(a.project, b.project) ||
    byName.compare(a.id, b.id)
  )
}

/** A temporary view of other projects leaves the original workspace and selection in place. */
export function Overview(props: PanelActions | { standalone: true }) {
  const t = useTranslate()
  const api = useTRPC().science.experiments
  const client = useQueryClient()
  const { relPath, defaultResultsFolder } = usePanelInput(
    "standalone" in props ? "" : props.projectId,
  )
  const [selected, setSelected] = useState<Pick<Row, "projectId" | "project" | "id"> | null>(null)
  const [search, setSearch] = useState("")
  const [project, setProject] = useState("")
  const [status, setStatus] = useState("")
  const [sort, setSort] = useState("standalone" in props ? "running" : "latest")
  const [archived, setArchived] = useState(false)
  const overview = useQuery(
    api.overview.queryOptions(
      { relPath, defaultResultsFolder },
      { enabled: !selected, refetchInterval: 30000, retry: false },
    ),
  )
  const archive = useMutation(
    api.setExperimentArchived.mutationOptions({
      onSuccess: async () => {
        await Promise.all([
          client.invalidateQueries({ queryKey: api.overview.queryKey() }),
          client.invalidateQueries({ queryKey: api.panel.queryKey() }),
        ])
      },
    }),
  )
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
  const rows = overview.data?.rows ?? []
  const states = new Set(rows.map((row) => row.status))
  if (status) states.add(status)
  const projects = new Map(rows.map((row) => [row.projectId, row.project]))
  const needle = search.trim().toLocaleLowerCase()
  const items = rows
    .filter(
      (row) =>
        row.archived === archived &&
        (!project || row.projectId === project) &&
        (!status || row.status === status) &&
        (!needle ||
          [row.id, row.title, row.project, row.server].some((s) =>
            s.toLocaleLowerCase().includes(needle),
          )),
    )
    .sort((a, b) => compare(a, b, sort))
  const warnings = overview.data?.warnings ?? []
  const error = archive.error ?? overview.error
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
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md bg-muted p-0.5">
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
        <div className="relative min-w-40 flex-1">
          <Search aria-hidden className="absolute top-2 left-2 size-4 text-muted-foreground" />
          <input
            className={`${field} w-full pl-8`}
            type="search"
            placeholder={t("Search projects and experiments")}
            aria-label={t("Search projects and experiments")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          className={`${field} max-w-44`}
          aria-label={t("Filter by project")}
          value={project}
          onChange={(e) => setProject(e.target.value)}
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
        <select
          className={field}
          aria-label={t("Filter by status")}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{t("All statuses")}</option>
          {[...states].sort().map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          className={field}
          aria-label={t("Sort experiments")}
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="running">{t("Running first")}</option>
          <option value="latest">{t("Latest data")}</option>
          <option value="title">{t("Title")}</option>
          <option value="project">{t("Project")}</option>
          <option value="runs">{t("Most runs")}</option>
        </select>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error.message}
        </p>
      )}
      {warnings.length > 0 && (
        <details className="max-h-24 overflow-auto text-muted-foreground">
          <summary className="cursor-pointer">
            {t("Some results are unavailable")} ({warnings.length})
          </summary>
          {[...new Set(warnings)].map((w) => (
            <p key={w}>{w}</p>
          ))}
        </details>
      )}
      {overview.isPending ? (
        <p>{t("Loading…")}</p>
      ) : items.length === 0 ? (
        <p className="p-6 text-center text-muted-foreground">{t("No matching experiments.")}</p>
      ) : (
        <div className="min-h-0 overflow-auto rounded-lg border border-border">
          <table className="w-full text-left">
            <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
              <tr>
                {[
                  t("Experiment"),
                  t("Project"),
                  t("Status"),
                  t("Machine"),
                  t("Runs"),
                  t("Latest data"),
                  t("Actions"),
                ].map((label) => (
                  <th className="whitespace-nowrap px-3 py-2 font-medium" key={label}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((row) => {
                const action = archived ? t("Restore") : t("Archive")
                return (
                  <tr
                    key={JSON.stringify([row.projectId, row.id])}
                    className="border-border border-t hover:bg-muted/40"
                  >
                    <td className="max-w-80 px-3 py-2">
                      <button
                        className="block w-full truncate text-left font-medium hover:underline"
                        title={row.title}
                        type="button"
                        onClick={() => open(row)}
                      >
                        {row.title}
                      </button>
                      {row.title !== row.id && (
                        <span className="block truncate font-mono text-[11px] text-muted-foreground">
                          {row.id}
                        </span>
                      )}
                    </td>
                    <td className="max-w-48 truncate px-3 py-2" title={row.project}>
                      {row.project}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
                        {row.status}
                      </span>
                      {row.indexStatus && row.status !== row.indexStatus && (
                        <span className="mt-1 block text-[10px] text-muted-foreground">
                          {t("Index")} · {row.indexStatus}
                        </span>
                      )}
                    </td>
                    <td className="max-w-40 truncate px-3 py-2" title={row.server}>
                      {row.server || "–"}
                    </td>
                    <td className="px-3 py-2 tabular-nums">{row.runs}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground tabular-nums">
                      {row.latest
                        ? new Date(row.latest).toLocaleString(undefined, {
                            dateStyle: "short",
                            timeStyle: "short",
                          })
                        : "–"}
                    </td>
                    <td className="px-3 py-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        title={action}
                        aria-label={`${action} ${row.title}`}
                        disabled={archive.isPending}
                        onClick={() =>
                          archive.mutate({
                            projectId: row.projectId,
                            id: row.id,
                            archived: !archived,
                          })
                        }
                      >
                        {archived ? (
                          <ArchiveRestore className="size-3.5" aria-hidden />
                        ) : (
                          <Archive className="size-3.5" aria-hidden />
                        )}
                      </Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
