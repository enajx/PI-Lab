import type { ExperimentMetric } from "../../../shared/experimentPanel"

/** Pointwise 95% intervals. These are Student t quantiles at 0.975 for 1 to 23 degrees of freedom. */
const critical = [
  12.70620474, 4.30265273, 3.18244631, 2.77644511, 2.57058184, 2.44691185, 2.36462425, 2.30600414,
  2.26215716, 2.22813885, 2.20098516, 2.17881283, 2.16036866, 2.14478669, 2.13144955, 2.1199053,
  2.10981558, 2.10092204, 2.09302405, 2.08596345, 2.07961384, 2.07387307, 2.06865761,
]
export const curveLimit = critical.length + 1

export type Band = "none" | "std" | "minmax" | "confidence"
export type Trace = { name: string; metric: ExperimentMetric; color: string }
type Point = {
  step: number
  count: number
  mean: number
  band?: [number, number]
  values: number[]
}
export type Series = { label: string; color: string; key: string }

/**
 * Average only observations at the same step. Uneven traces stay independent.
 * Each run contributes once per step, using its latest sample there.
 */
export function curveRows(traces: Trace[], smoothing: number, band: Band): Point[] {
  const rows = new Map<number, Point>()
  for (const [index, trace] of traces.entries()) {
    const samples = new Map<number, number>()
    for (const [i, step] of trace.metric.steps.entries()) {
      const value = trace.metric.values[i]
      if (value !== undefined && Number.isFinite(value) && Number.isFinite(step))
        samples.set(step, value)
    }
    let previous: number | undefined
    for (const [step, value] of samples) {
      const smoothed: number =
        previous === undefined ? value : previous * smoothing + value * (1 - smoothing)
      previous = smoothed
      const point: Point = rows.get(step) ?? { step, values: [], count: 0, mean: 0 }
      point.values[index] = smoothed
      point.count++
      point.mean += (smoothed - point.mean) / point.count
      rows.set(step, point)
    }
  }
  const points = [...rows.values()].sort((a, b) => a.step - b.step)
  if (band !== "none")
    for (const point of points) {
      const values = point.values.filter(Number.isFinite)
      if (band === "minmax") point.band = [Math.min(...values), Math.max(...values)]
      else {
        const squares = values.reduce((sum, value) => sum + (value - point.mean) ** 2, 0)
        let radius = Math.sqrt(squares / point.count)
        if (band === "confidence") {
          const quantile = critical[point.count - 2]
          if (quantile === undefined) continue
          radius *= quantile / Math.sqrt(point.count - 1)
        }
        point.band = [point.mean - radius, point.mean + radius]
      }
    }
  return points
}

/** Escape user names both as CSV and for spreadsheets that evaluate formulas. */
function cell(text: string): string {
  const value = /^\s*[=+@-]/.test(text) ? `'${text}` : text
  return /[,"\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

/** The exported data is the visible series, after smoothing and aggregation. */
export function curveCsv(metric: string, series: Series[], points: Point[]): string {
  const rows = ["metric,series,step,value,count,low,high"]
  for (const [i, line] of series.entries()) {
    const mean = line.key === "mean"
    for (const point of points) {
      const value = mean ? point.mean : point.values[i]
      if (value === undefined) continue
      rows.push(
        [
          cell(metric),
          cell(line.label),
          point.step,
          value,
          mean ? point.count : 1,
          point.band?.[0],
          point.band?.[1],
        ].join(","),
      )
    }
  }
  return rows.join("\r\n")
}
