import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import type { ExperimentRun } from "../../../shared/experimentPanel"
import type { ReportFigure } from "../../../shared/experimentReports"
import { useTranslate } from "../../i18n/language"
import { useAnalysisChartColors } from "../../preferences/preferences"
import { formatChartNumber } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/formatChartNumber"
import { useMeasuredWidth } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/MetricChart"
import { paletteColor } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/palettes"

const tick = { fontSize: 10, fill: "var(--muted-foreground)" }
const tooltip = { background: "var(--popover)", borderColor: "var(--border)", borderRadius: 6 }

/** Only the points available in the live preview contribute to these summaries. */
function statistic(values: number[], stat: ReportFigure["stat"]): number | undefined {
  if (!values.length) return undefined
  if (stat === "min") return Math.min(...values)
  if (stat === "max") return Math.max(...values)
  return values.at(-1)
}

/** Build each figure from current measurements. Never assume two runs have matching step indices. */
export function ReportChart({
  items,
  figure,
}: {
  items: { id: string; runs: Pick<ExperimentRun, "name" | "metrics">[] }[]
  figure: ReportFigure
}) {
  const t = useTranslate()
  const [palette] = useAnalysisChartColors()
  if (figure.kind === "note")
    return <p className="whitespace-pre-wrap break-words">{figure.text}</p>
  const runs = items.flatMap((item) =>
    item.runs.map((run) => ({
      name: items.length > 1 ? `${item.id} / ${run.name}` : run.name,
      metric: run.metrics.find((m) => m.name === figure.metric),
    })),
  )
  const stat = figure.kind === "curve" ? "last" : (figure.stat ?? "last")
  const rows = runs.map(({ name, metric }, index) => {
    const invalid = stat === "last" && metric?.hasNaN
    return {
      invalid,
      name,
      metric,
      value: invalid ? undefined : statistic(metric?.values ?? [], stat),
      color: paletteColor(palette, index, runs.length),
      key: `v${index}`,
    }
  })
  if (!rows.length || rows.every((row) => !row.invalid && row.value === undefined))
    return (
      <p className="py-5 text-center text-muted-foreground">{t("No values for this metric.")}</p>
    )
  if (figure.kind === "table")
    return (
      <div className="max-h-72 overflow-auto">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-background">
            <tr>
              <th className="py-1 font-medium">{t("Run")}</th>
              <th className="text-right font-medium">
                {figure.metric} · {figure.stat ?? "last"}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-border border-t">
                <td className="break-all py-1.5">{row.name}</td>
                <td className="pl-2 text-right font-mono tabular-nums">
                  {row.invalid ? "NaN" : (row.value ?? "—")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  const points = new Map<number, Record<string, number>>()
  if (figure.kind === "curve")
    for (const row of rows) {
      row.metric?.steps.forEach((step, i) => {
        const value = row.metric?.values[i]
        if (value === undefined) return
        const point: Record<string, number> = points.get(step) ?? { step }
        point[row.key] = value
        points.set(step, point)
      })
    }
  const data = Array.from(points.entries())
    .sort(([a], [b]) => a - b)
    .map(([, point]) => point)
  return (
    <>
      <Plot>
        {(width) =>
          figure.kind === "curve" ? (
            <LineChart
              data={data}
              width={width}
              height={208}
              margin={{ left: 0, right: 17, top: 8, bottom: 0 }}
            >
              <CartesianGrid stroke="var(--border)" vertical={false} />
              <XAxis
                type="number"
                dataKey="step"
                domain={["dataMin", "dataMax"]}
                tick={tick}
                tickFormatter={formatChartNumber}
                tickLine={false}
                axisLine={false}
                height={30}
                label={{ value: t("Step"), position: "insideBottom", ...tick }}
              />
              <YAxis
                domain={["auto", "auto"]}
                width={56}
                tick={tick}
                tickFormatter={formatChartNumber}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                isAnimationActive={false}
                contentStyle={tooltip}
                labelFormatter={(step) => `${t("Step")} ${step}`}
              />
              {rows.map((row) => (
                <Line
                  key={row.key}
                  dataKey={row.key}
                  name={row.name}
                  type="linear"
                  stroke={row.color}
                  strokeWidth={1.8}
                  connectNulls
                  dot={row.metric?.values.length === 1 ? { r: 3, fill: row.color } : false}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          ) : (
            <BarChart
              data={rows}
              width={width}
              height={208}
              margin={{ left: 0, right: 17, top: 8, bottom: 0 }}
            >
              <CartesianGrid stroke="var(--border)" vertical={false} />
              <XAxis dataKey="name" hide />
              <YAxis
                width={56}
                tick={tick}
                tickFormatter={formatChartNumber}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                isAnimationActive={false}
                contentStyle={tooltip}
                cursor={{ fill: "var(--muted)" }}
              />
              <Bar dataKey="value" name={figure.metric} isAnimationActive={false} maxBarSize={54}>
                {rows.map((row) => (
                  <Cell key={row.key} fill={row.color} />
                ))}
              </Bar>
            </BarChart>
          )
        }
      </Plot>
      <div className="mt-2 flex max-h-28 flex-wrap gap-x-3 gap-y-1 overflow-auto text-[11px]">
        {rows.map((row) => (
          <span key={row.key} className="inline-flex min-w-0 items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-sm" style={{ backgroundColor: row.color }} />
            <span className="break-all">{row.name}</span>
            <span
              className="font-mono text-muted-foreground"
              title={String(row.invalid ? "NaN" : (row.value ?? "—"))}
            >
              {row.invalid ? "NaN" : row.value == null ? "—" : formatChartNumber(row.value)}
            </span>
          </span>
        ))}
      </div>
    </>
  )
}

/** Attach the observer only when the figure actually has a chart to measure. */
function Plot({ children }: { children: (width: number) => React.ReactNode }) {
  const { ref, width } = useMeasuredWidth()
  return (
    <div className="w-full select-none" ref={ref}>
      {children(width || 320)}
    </div>
  )
}
