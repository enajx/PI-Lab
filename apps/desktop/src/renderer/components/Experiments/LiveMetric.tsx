import { memo } from "react"
import { CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from "recharts"
import type { ExperimentMetric } from "../../../shared/experimentPanel"
import { useTranslate } from "../../i18n/language"
import { useAnalysisChartColors } from "../../preferences/preferences"
import { formatChartNumber } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/formatChartNumber"
import { useMeasuredWidth } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/MetricChart"
import { paletteColor } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/palettes"

const tick = { fontSize: 10, fill: "var(--muted-foreground)" }

/** Show a run's sampled curve, including a single point when the first result arrives. */
export const LiveMetric = memo(function LiveMetric({
  metric,
  index,
  count,
}: {
  metric: ExperimentMetric
  index: number
  count: number
}) {
  const t = useTranslate()
  const [palette] = useAnalysisChartColors()
  const { ref, width } = useMeasuredWidth()
  const color = paletteColor(palette, index, count)
  const points = metric.steps.map((step, i) => ({ step, value: metric.values[i] }))
  const latest = metric.values.at(-1)
  return (
    <figure data-testid={`experiment-metric-${metric.name}`} className="min-w-0">
      <figcaption className="mb-1 flex flex-wrap items-center justify-between gap-x-2 font-medium">
        <span className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden className="h-0.5 w-3 shrink-0" style={{ backgroundColor: color }} />
          <span className="break-all">{metric.name}</span>
        </span>
        <span data-testid={`experiment-value-${metric.name}`} className="font-mono tabular-nums">
          {metric.hasNaN ? "NaN" : (latest ?? "—")}
        </span>
      </figcaption>
      <div ref={ref} className="w-full select-none">
        <LineChart
          width={width || 300}
          height={148}
          data={points}
          margin={{ left: 0, top: 6, right: 14, bottom: 0 }}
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
            height={32}
            label={{ value: t("Step"), position: "insideBottom", ...tick }}
          />
          <YAxis
            width={56}
            domain={["auto", "auto"]}
            tick={tick}
            tickFormatter={formatChartNumber}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            isAnimationActive={false}
            contentStyle={{
              background: "var(--popover)",
              borderColor: "var(--border)",
              borderRadius: 6,
            }}
            labelFormatter={(step) => `${t("Step")} ${step}`}
          />
          <Line
            dataKey="value"
            name={metric.name}
            type="linear"
            stroke={color}
            strokeWidth={1.75}
            dot={points.length === 1 ? { r: 3, fill: color } : false}
            isAnimationActive={false}
          />
        </LineChart>
      </div>
    </figure>
  )
})
