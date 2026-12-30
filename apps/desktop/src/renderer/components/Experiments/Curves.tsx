import { Button } from "@pi-lab/ui"
import { useMutation } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Area, CartesianGrid, ComposedChart, Line, Tooltip, XAxis, YAxis } from "recharts"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import { useTranslate } from "../../i18n/language"
import { useAnalysisChartColors } from "../../preferences/preferences"
import { formatChartNumber } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/formatChartNumber"
import { useMeasuredWidth } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/MetricChart"
import { paletteColor } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/palettes"
import { type ExportType, exportCurve } from "./curveExport"
import { type Band, curveCsv, curveRows, curveLimit as limit, type Trace } from "./curveSeries"

const tick = { fontSize: 11, fill: "var(--muted-foreground)" }
const field =
  "h-8 min-w-0 max-w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
const label = "flex min-w-0 flex-col gap-1 text-muted-foreground"
const formats: ExportType[] = ["CSV", "SVG", "PNG"]

/** Compare the same metric across live runs, keeping the selection when new data arrives. */
export function Curves({ item }: { projectId: string; item: ExperimentItem }) {
  const t = useTranslate()
  const [palette] = useAnalysisChartColors()
  const { ref, width } = useMeasuredWidth()
  const [chosen, setChosen] = useState("")
  const [selected, setSelected] = useState<Set<string> | null>(null)
  const [smoothing, setSmoothing] = useState(0)
  const [mean, setMean] = useState(false)
  const [band, setBand] = useState<Band>("std")
  const names = useMemo(
    () => [...new Set(item.runs.flatMap((run) => run.metrics.map((metric) => metric.name)))],
    [item],
  )
  const metric = names.includes(chosen) ? chosen : (names[0] ?? "")
  const available = useMemo(
    () =>
      item.runs.flatMap((run, i) => {
        const source = run.metrics.find((m) => m.name === metric)
        return source
          ? [{ name: run.name, metric: source, color: paletteColor(palette, i, item.runs.length) }]
          : []
      }),
    [item, metric, palette],
  )
  const traces = useMemo(
    () =>
      selected ? available.filter((trace) => selected.has(trace.name)) : available.slice(0, limit),
    [available, selected],
  )
  const active = new Set(traces.map((trace) => trace.name))
  const data = useMemo(
    () => curveRows(traces, smoothing, mean ? band : "none"),
    [traces, smoothing, mean, band],
  )
  const series = mean
    ? [{ key: "mean", label: t("Mean"), color: paletteColor(palette, 0, 1) }]
    : traces.map((trace: Trace, i) => ({
        key: `values[${i}]`,
        color: trace.color,
        label: trace.name,
      }))
  const save = useMutation({
    mutationFn: (format: ExportType) =>
      exportCurve(
        format,
        `${item.id} · ${metric}${smoothing ? ` · EMA ${smoothing}` : ""}${mean ? ` · ${band}` : ""}`,
        series,
        ref.current?.querySelector<SVGSVGElement>("svg.recharts-surface") ?? null,
        () => curveCsv(metric, series, data),
      ),
  })
  return (
    <div className="flex min-w-0 flex-col gap-4 text-xs">
      <div className="flex flex-wrap items-end gap-3">
        <label className={`${label} flex-1 basis-40`}>
          {t("Metric")}
          <select
            aria-label={t("Metric")}
            className={field}
            data-testid="curve-metric"
            value={metric}
            onChange={(e) => {
              setChosen(e.target.value)
              setSelected(null)
            }}
          >
            {names.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <label className={label}>
          {t("Aggregation")}
          <select
            className={field}
            data-testid="curve-aggregate"
            value={mean ? "mean" : "overlay"}
            onChange={(e) => setMean(e.target.value === "mean")}
          >
            <option value="overlay">{t("Overlay")}</option>
            <option value="mean">{t("Mean")}</option>
          </select>
        </label>
        {mean && (
          <label className={label}>
            {t("Band")}
            <select
              className={field}
              data-testid="curve-band"
              value={band}
              onChange={(e) => setBand(e.target.value as Band)}
            >
              <option value="none">{t("None")}</option>
              <option value="std">{t("Standard deviation")}</option>
              <option value="minmax">{t("Min to max")}</option>
              <option value="confidence">{t("95% confidence")}</option>
            </select>
          </label>
        )}
        <label className={label}>
          <span className="flex justify-between gap-2">
            {t("Smoothing")} <span className="font-mono">{smoothing.toFixed(2)}</span>
          </span>
          <input
            aria-label={t("Smoothing")}
            className="h-8 w-32 accent-foreground"
            title={t("Exponential smoothing applied separately to each run")}
            data-testid="curve-smoothing"
            type="range"
            min={0}
            max={0.99}
            step={0.01}
            value={smoothing}
            onChange={(e) => setSmoothing(Number(e.target.value))}
          />
        </label>
      </div>
      <figure className="min-w-0 rounded-lg border border-border px-3 py-2">
        <figcaption className="flex flex-wrap items-center gap-2">
          <span className="mr-auto min-w-0 break-all font-medium text-[13px]">{metric}</span>
          {formats.map((format) => (
            <Button
              key={format}
              variant="ghost"
              size="sm"
              className="h-7 px-2 font-mono text-muted-foreground text-xs"
              aria-label={t(`Export ${format}`)}
              disabled={!data.length || save.isPending}
              onClick={() => save.mutate(format)}
            >
              {format}
            </Button>
          ))}
        </figcaption>
        {save.error && (
          <p role="alert" className="text-destructive">
            {save.error.message}
          </p>
        )}
        <div data-testid="curve-chart" ref={ref} className="w-full min-w-0 select-none">
          {!data.length ? (
            <p className="py-12 text-center text-muted-foreground">
              {!names.length
                ? t("No metrics recorded yet.")
                : t("Select runs with recorded values to compare.")}
            </p>
          ) : (
            <ComposedChart
              data={data}
              width={width || 560}
              height={310}
              margin={{ left: 0, top: 16, right: 24, bottom: 0 }}
              accessibilityLayer
            >
              <CartesianGrid stroke="var(--border)" vertical={false} />
              <XAxis
                dataKey="step"
                type="number"
                tick={tick}
                tickFormatter={formatChartNumber}
                axisLine={false}
                tickLine={false}
                height={40}
                domain={["dataMin", "dataMax"]}
                label={{ value: t("Step"), position: "insideBottom", ...tick }}
              />
              <YAxis
                tick={tick}
                tickFormatter={formatChartNumber}
                tickLine={false}
                axisLine={false}
                domain={["auto", "auto"]}
                width={64}
              />
              <Tooltip
                isAnimationActive={false}
                contentStyle={{
                  background: "var(--popover)",
                  borderColor: "var(--border)",
                  borderRadius: 6,
                  maxHeight: 290,
                  overflow: "auto",
                }}
                labelFormatter={(step, entries) =>
                  mean
                    ? `${t("Step")} ${step} · n = ${entries[0]?.payload?.count}`
                    : `${t("Step")} ${step}`
                }
                formatter={(value) =>
                  Array.isArray(value)
                    ? value.map((v) => formatChartNumber(Number(v))).join(" – ")
                    : formatChartNumber(Number(value))
                }
              />
              {mean && band !== "none" && (
                <Area
                  type="linear"
                  dataKey="band"
                  name={t("Band")}
                  stroke="none"
                  fill={series[0]?.color}
                  fillOpacity={0.18}
                  isAnimationActive={false}
                  activeDot={false}
                />
              )}
              {series.map((line) => (
                <Line
                  key={line.key}
                  dataKey={line.key}
                  name={line.label}
                  stroke={line.color}
                  type="linear"
                  dot={
                    data.length === 1 ||
                    (!mean && traces.find((r) => r.name === line.label)?.metric.steps.length === 1)
                      ? { r: 3 }
                      : false
                  }
                  strokeWidth={2}
                  connectNulls
                  isAnimationActive={false}
                />
              ))}
            </ComposedChart>
          )}
        </div>
        {mean && data.length > 0 && (
          <p className="mt-2 text-muted-foreground">
            {t("Mean at each recorded step across runs with data there.")}{" "}
            {band === "confidence" &&
              t(
                "Pointwise 95% Student t intervals assume independent runs and require at least two values per step.",
              )}
          </p>
        )}
      </figure>
      <fieldset className="min-w-0">
        <legend className="mb-2 font-medium">
          {t("Runs")} · {active.size}/{available.length}
        </legend>
        {available.length > limit && (
          <p className="mb-2 text-muted-foreground">{t("Compare up to 24 runs at a time.")}</p>
        )}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,210px),1fr))] gap-1">
          {available.map((trace) => (
            <label
              className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 hover:bg-muted"
              key={trace.name}
            >
              <input
                type="checkbox"
                aria-label={trace.name}
                checked={active.has(trace.name)}
                disabled={!active.has(trace.name) && active.size >= limit}
                className="accent-foreground"
                onChange={(e) => {
                  const next = new Set(active)
                  if (e.target.checked) next.add(trace.name)
                  else next.delete(trace.name)
                  setSelected(next)
                }}
              />
              {!mean && (
                <span
                  aria-hidden
                  className="h-0.5 w-3 shrink-0"
                  style={{ backgroundColor: trace.color }}
                />
              )}
              <span className="truncate" title={trace.name}>
                {trace.name}
              </span>
              <span
                title={t("Last recorded value")}
                className="ml-auto font-mono tabular-nums text-muted-foreground"
              >
                {trace.metric.values.at(-1) ?? "—"}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  )
}
