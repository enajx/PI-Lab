import { Button } from "@pi-lab/ui"
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowLeft,
  ArrowRight,
  ChartNoAxesCombined,
  Copy,
  Import,
  Plus,
  Trash2,
} from "lucide-react"
import { useState } from "react"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import type { ExperimentReport, ReportFigure } from "../../../shared/experimentReports"
import { useTranslate } from "../../i18n/language"
import { useTRPC } from "../../trpc/react"
import { usePanelInput } from "./panelInput"
import { ReportChart } from "./ReportChart"

const field =
  "min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground focus-visible:ring-1 focus-visible:ring-ring"
const icon =
  "rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
const spans = { 1: "col-span-1", 2: "col-span-1 md:col-span-2", 3: "col-span-full" }

/** Start from the open experiment and keep the new draft local until saved. */
function blank(id: string): ExperimentReport {
  return { id: crypto.randomUUID(), title: "", experiments: [id], figures: [] }
}

type Replacement = { report: ExperimentReport; warnings?: string[] }

/** Use the same editor for single-experiment reports and comparisons in this project. */
export function Reports({ projectId, item }: { projectId: string; item: ExperimentItem }) {
  const api = useTRPC().science.experiments
  const t = useTranslate()
  const client = useQueryClient()
  const input = usePanelInput(projectId)
  const draftKey = ["experiment-report-draft", projectId, item.id]
  const [report, setReport] = useState(
    () => client.getQueryData<ExperimentReport>(draftKey) ?? blank(item.id),
  )
  const [dirty, setDirty] = useState(() => !!client.getQueryData(draftKey))
  const [pending, setPending] = useState<Replacement | "delete" | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [importing, setImporting] = useState(false)
  const index = useQuery(api.panel.queryOptions(input))
  const saved = useQuery(api.listReports.queryOptions(input))
  const selected = report.experiments
  const others = selected.filter((id) => id !== item.id)
  const queries = useQueries({
    queries: others.map((id) =>
      api.panel.queryOptions(
        { ...input, id, allRuns: true },
        { refetchInterval: 5000, retry: false },
      ),
    ),
  })
  const items = selected.flatMap((id) =>
    id === item.id
      ? [item]
      : (queries[others.indexOf(id)]?.data?.experiments.filter((e) => e.id === id) ?? []),
  )
  const candidates = [
    ...new Set([item.id, ...(index.data?.experiments.map((entry) => entry.id) ?? []), ...selected]),
  ]
  const metrics = [
    ...new Set(items.flatMap((e) => e.runs.flatMap((r) => r.metrics.map((m) => m.name)))),
  ]
  const current = saved.data?.some((r) => r.id === report.id)
  const change = (next: ExperimentReport, edited: boolean) => {
    setReport(next)
    setDirty(edited)
    setPending(null)
    // Preserve a local draft when switching between workspace tabs.
    if (edited) {
      client.setQueryDefaults(["experiment-report-draft"], { gcTime: Infinity })
      client.setQueryData(draftKey, next)
    } else client.removeQueries({ queryKey: draftKey, exact: true })
  }
  const open = (replacement: Replacement, confirm: boolean) => {
    if (dirty && !confirm) {
      setPending(replacement)
      return
    }
    change(replacement.report, !!replacement.warnings)
    setWarnings(replacement.warnings ?? [])
    setImporting(false)
  }
  const refresh = () => client.invalidateQueries({ queryKey: api.listReports.queryKey() })
  const save = useMutation(
    api.saveReport.mutationOptions({
      onSuccess: async (data) => {
        change(data, false)
        setWarnings([])
        await refresh()
      },
    }),
  )
  const remove = useMutation(
    api.deleteReport.mutationOptions({
      onSuccess: async () => {
        open({ report: blank(item.id) }, true)
        await refresh()
      },
    }),
  )
  const busy = save.isPending || remove.isPending
  const edit = (patch: Partial<ExperimentReport>) => change({ ...report, ...patch }, true)
  const figures = report.figures
  const move = (from: number, to: number) => {
    const next = [...figures]
    const [figure] = next.splice(from, 1)
    if (figure) {
      next.splice(to, 0, figure)
      edit({ figures: next })
    }
  }
  const notices = [saved.error, index.error, save.error, remove.error].flatMap((error) =>
    error ? [error.message] : [],
  )
  for (const [i, query] of queries.entries()) {
    if (query.error) notices.push(`${others[i]}: ${query.error.message}`)
    else if (query.data && !query.data.experiments.length)
      notices.push(`${others[i]} · ${t("Experiment not found.")}`)
    if (query.data) notices.push(...query.data.warnings)
  }
  return (
    <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <select
          className={`${field} max-w-72 flex-1`}
          aria-label={t("Saved reports")}
          data-testid="report-picker"
          value={current ? report.id : ""}
          onChange={(e) => {
            const next = saved.data?.find((r) => r.id === e.target.value)
            if (next) open({ report: next }, false)
          }}
        >
          <option value="" disabled>
            {t("Saved reports")}
          </option>
          {saved.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.title}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="outline"
          data-testid="report-new"
          onClick={() => open({ report: blank(item.id) }, false)}
        >
          <Plus className="size-3.5" />
          {t("New report")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          data-testid="report-import"
          aria-expanded={importing}
          onClick={() => setImporting(!importing)}
        >
          <Import className="size-3.5" />
          {t("Import")}
        </Button>
        {current && (
          <>
            <button
              type="button"
              className={icon}
              title={t("Duplicate report")}
              onClick={() =>
                open(
                  {
                    report: {
                      ...report,
                      id: crypto.randomUUID(),
                      title: `${report.title} (${t("Copy")})`,
                    },
                    warnings: [],
                  },
                  false,
                )
              }
            >
              <Copy className="size-3.5" />
            </button>
            <button
              type="button"
              className={icon}
              title={t("Delete report")}
              onClick={() => setPending("delete")}
            >
              <Trash2 className="size-3.5" />
            </button>
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          <span className="text-muted-foreground">
            {dirty ? t("Unsaved changes") : current ? t("Saved") : null}
          </span>
          <Button
            size="sm"
            data-testid="report-save"
            disabled={!dirty || !report.title.trim() || !figures.length}
            onClick={() =>
              save.mutate({ ...input, report: { ...report, title: report.title.trim() } })
            }
          >
            {t("Save report")}
          </Button>
        </div>
      </div>
      {importing && (
        <ImportForm projectId={projectId} id={item.id} apply={(next) => open(next, false)} />
      )}
      {pending && (
        <div className="flex flex-wrap items-center gap-2 rounded border border-border p-2">
          <span className="mr-auto">
            {pending === "delete"
              ? t("Delete this report and any unsaved changes?")
              : t("Discard unsaved changes?")}
          </span>
          <Button size="sm" variant="outline" onClick={() => setPending(null)}>
            {t("Cancel")}
          </Button>
          <Button
            size="sm"
            onClick={() =>
              pending === "delete"
                ? remove.mutate({ ...input, reportId: report.id })
                : open(pending, true)
            }
          >
            {pending === "delete" ? t("Delete") : t("Discard changes")}
          </Button>
        </div>
      )}
      {[...new Set([...notices, ...warnings])].map((message) => (
        <p key={message} role="alert" className="break-words text-destructive">
          {message}
        </p>
      ))}
      <input
        data-testid="report-title"
        className="w-full min-w-0 border-border border-b bg-transparent py-2 font-medium text-lg outline-none focus:border-ring"
        aria-label={t("Report title")}
        placeholder={t("Untitled report")}
        value={report.title}
        onChange={(e) => edit({ title: e.target.value })}
      />
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="mb-1.5 font-medium">
            {selected.length > 1 ? t("Meta-report") : t("Experiments")}
          </p>
          <div className="flex max-h-28 flex-wrap gap-1.5 overflow-auto">
            {candidates.map((id) => (
              <label
                key={id}
                className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded border border-border px-2 py-1 has-checked:bg-muted"
              >
                <input
                  type="checkbox"
                  data-testid={`report-include-${id}`}
                  checked={selected.includes(id)}
                  disabled={selected.length === 1 && selected.includes(id)}
                  onChange={(e) =>
                    edit({
                      experiments: e.target.checked
                        ? [...selected, id]
                        : selected.filter((x) => x !== id),
                    })
                  }
                />
                <span className="break-all">{id}</span>
              </label>
            ))}
          </div>
          {queries.some((q) => q.isPending) && (
            <p className="text-muted-foreground">{t("Loading…")}</p>
          )}
        </div>
        <Button
          size="sm"
          variant="outline"
          className="self-end"
          data-testid="report-add-figure"
          onClick={() =>
            edit({
              figures: [
                ...figures,
                {
                  kind: metrics.length ? "curve" : "note",
                  title: "",
                  text: "",
                  metric: metrics[0] ?? "",
                  width: 2,
                },
              ],
            })
          }
        >
          <Plus className="size-3.5" />
          {t("Add figure")}
        </Button>
      </div>
      {!figures.length && (
        <div className="flex flex-col items-center gap-2 rounded-md border border-border border-dashed px-3 py-12 text-center text-muted-foreground">
          <ChartNoAxesCombined className="size-6" />
          <p>
            {t("Add a figure or import a report. Select more experiments to compare their runs.")}
          </p>
        </div>
      )}
      <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-3">
        {figures.map((figure, i) => (
          <section
            // biome-ignore lint/suspicious/noArrayIndexKey: each controlled grid position displays whichever figure is assigned to it.
            key={i}
            data-testid={`report-figure-${i}`}
            className={`${spans[figure.width]} flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3`}
          >
            <div className="flex items-center gap-1">
              <input
                className="min-w-0 flex-1 bg-transparent font-medium text-sm"
                aria-label={t("Figure title")}
                placeholder={(figure.kind !== "note" && figure.metric) || t("Figure title")}
                value={figure.title}
                onChange={(e) =>
                  edit({
                    figures: figures.map((f, j) => (j === i ? { ...f, title: e.target.value } : f)),
                  })
                }
              />
              <button
                type="button"
                className={icon}
                disabled={i === 0}
                title={t("Move earlier")}
                onClick={() => move(i, i - 1)}
              >
                <ArrowLeft className="size-3.5" />
              </button>
              <button
                type="button"
                className={icon}
                disabled={i === figures.length - 1}
                title={t("Move later")}
                onClick={() => move(i, i + 1)}
              >
                <ArrowRight className="size-3.5" />
              </button>
              <button
                type="button"
                className={icon}
                title={t("Remove figure")}
                onClick={() => edit({ figures: figures.filter((_, j) => j !== i) })}
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
            <Controls
              figure={figure}
              metrics={metrics}
              update={(patch) =>
                edit({ figures: figures.map((f, j) => (j === i ? { ...f, ...patch } : f)) })
              }
            />
            {figure.kind === "note" ? (
              <textarea
                aria-label={t("Note")}
                className={`${field} min-h-24`}
                value={figure.text}
                onChange={(e) =>
                  edit({
                    figures: figures.map((f, j) => (j === i ? { ...f, text: e.target.value } : f)),
                  })
                }
              />
            ) : (
              <ReportChart figure={figure} items={items} />
            )}
          </section>
        ))}
      </div>
    </fieldset>
  )
}

/** Figure settings apply immediately to the local draft. */
function Controls({
  figure,
  metrics,
  update,
}: {
  figure: ReportFigure
  metrics: string[]
  update: (patch: Partial<ReportFigure>) => void
}) {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap gap-1">
      <select
        aria-label={t("Figure type")}
        value={figure.kind}
        className={field}
        onChange={(e) =>
          update({
            kind: e.target.value as ReportFigure["kind"],
            metric: figure.metric || metrics[0] || "",
          })
        }
      >
        <option value="curve">{t("Curve")}</option>
        <option value="bar">{t("Bar")}</option>
        <option value="table">{t("Table")}</option>
        <option value="note">{t("Note")}</option>
      </select>
      {figure.kind !== "note" && (
        <select
          className={`${field} flex-auto`}
          aria-label={t("Metric")}
          value={figure.metric}
          onChange={(e) => update({ metric: e.target.value })}
        >
          {!metrics.includes(figure.metric) && (
            <option value={figure.metric}>{figure.metric || t("Metric")}</option>
          )}
          {metrics.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      )}
      {(figure.kind === "bar" || figure.kind === "table") && (
        <select
          aria-label={t("Statistic")}
          className={field}
          value={figure.stat ?? "last"}
          onChange={(e) => update({ stat: e.target.value as ReportFigure["stat"] })}
        >
          <option value="last">{t("Last")}</option>
          <option value="min">{t("Min (shown points)")}</option>
          <option value="max">{t("Max (shown points)")}</option>
        </select>
      )}
      <select
        className={field}
        aria-label={t("Width")}
        value={figure.width}
        onChange={(e) => update({ width: Number(e.target.value) as ReportFigure["width"] })}
      >
        <option value="1">⅓</option>
        <option value="2">⅔</option>
        <option value="3">{t("Full")}</option>
      </select>
    </div>
  )
}

/** The server reads supported manifests without executing page scripts. */
function ImportForm({
  projectId,
  id,
  apply,
}: {
  projectId: string
  id: string
  apply: (next: Replacement) => void
}) {
  const t = useTranslate()
  const api = useTRPC().science.experiments
  const input = { ...usePanelInput(projectId), id }
  const [path, setPath] = useState("")
  const [json, setJson] = useState("")
  const sources = useQuery(api.reportSources.queryOptions(input))
  const load = useMutation(api.importReport.mutationOptions({ onSuccess: apply }))
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/30 p-3">
      <p>
        {t(
          "Choose a report with a figure manifest or paste a JSON report. Import opens an editable copy.",
        )}
      </p>
      <select
        aria-label={t("Report file")}
        className={field}
        value={path}
        onChange={(e) => setPath(e.target.value)}
      >
        <option value="">{t("Paste JSON")}</option>
        {sources.data?.map((file) => (
          <option key={file} value={file}>
            {file}
          </option>
        ))}
      </select>
      {!path && (
        <textarea
          aria-label={t("Report JSON")}
          className={`${field} font-mono`}
          value={json}
          onChange={(e) => setJson(e.target.value)}
        />
      )}
      {sources.error && (
        <p role="alert" className="text-destructive">
          {sources.error.message}
        </p>
      )}
      {load.error && (
        <p role="alert" className="text-destructive">
          {load.error.message}
        </p>
      )}
      <Button
        data-testid="report-import-apply"
        className="self-start"
        size="sm"
        disabled={load.isPending || !(path || json.trim())}
        onClick={() => load.mutate({ ...input, source: path || json.trim() })}
      >
        {t("Import report")}
      </Button>
    </div>
  )
}
