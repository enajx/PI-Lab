import type { ExperimentRun } from "../../../shared/experimentPanel"

export type Observation = { run: ExperimentRun; value: number }

/** Compare the last finite measurement per run, excluding absent or empty series. */
export function observations(runs: ExperimentRun[], metric: string): Observation[] {
  return runs.flatMap((run) => {
    const value = run.metrics
      .find((series) => series.name === metric)
      ?.values.findLast(Number.isFinite)
    return value === undefined ? [] : [{ run, value }]
  })
}

/** Use only parameters with different values. Never offer the outcome itself or run identifiers. */
export function parameters(rows: Observation[], metric: string): string[] {
  const keys = new Set(rows.flatMap(({ run }) => Object.keys(run.config ?? {})))
  const name = metric.split("/").at(-1)
  return [...keys]
    .filter((key) => {
      if (
        key === name ||
        key === metric ||
        key === `final_${name}` ||
        /^(?:id|run_id|run_name|timestamp|started_at|finished_at|ended_at)$/i.test(key)
      )
        return false
      const distinct = new Set(rows.map((row) => row.run.config?.[key]?.trim()).filter(Boolean))
      return distinct.size > 1
    })
    .sort()
}

/** Read parallel axes and heatmap cells in numeric order where possible. */
export function levels(values: string[]): string[] {
  const unique = [...new Set(values)]
  return unique.every(isNumber)
    ? unique.sort((a, b) => Number(a) - Number(b))
    : unique.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

export function isNumber(text: string): boolean {
  return text.trim() !== "" && Number.isFinite(Number(text))
}

/** Scale values to the unit interval. Constant values stay in the middle. */
export function scale(value: number, min: number, max: number): number {
  return max === min ? 0.5 : (value - min) / (max - min)
}

/** Linearly interpolate percentiles and limit whiskers to observations within 1.5 IQR. */
export function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (i: number) => sorted[i] ?? Number.NaN
  const quantile = (p: number) => {
    const position = p * (sorted.length - 1)
    const k = Math.floor(position)
    return at(k) + (position - k) * (at(Math.ceil(position)) - at(k))
  }
  const q1 = quantile(0.25),
    q3 = quantile(0.75),
    reach = 1.5 * (q3 - q1)
  const inside = sorted.filter((value) => value >= q1 - reach && value <= q3 + reach)
  const min = at(0),
    max = at(sorted.length - 1)
  const lo = inside[0] ?? min,
    hi = inside.at(-1) ?? max
  return {
    q1,
    median: quantile(0.5),
    q3,
    min,
    max,
    lo,
    hi,
    outliers: sorted.filter((v) => v < lo || v > hi),
  }
}

/** Spearman ranks with ties assigned the average of their positions. */
function ranks(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b)
  const positions = new Map<number, number>()
  for (let first = 0; first < sorted.length; ) {
    const current = sorted[first] as number
    let next = first + 1
    while (next < sorted.length && sorted[next] === current) next++
    positions.set(current, (first + next - 1) / 2)
    first = next
  }
  return values.map((value) => positions.get(value) as number)
}

/** Absolute Pearson correlation of the two sets of ranks. */
function spearman(xs: number[], ys: number[]): number {
  const center = (xs.length - 1) / 2
  const x = ranks(xs),
    y = ranks(ys)
  let sx = 0,
    sy = 0,
    cov = 0
  for (const [index, rank] of x.entries()) {
    const dx = rank - center,
      dy = (y[index] as number) - center
    sx += dx * dx
    sy += dy * dy
    cov += dx * dy
  }
  return Math.abs(cov / Math.sqrt(sx * sy))
}

/** Correlation ratio of a categorical parameter to the outcome. */
function eta(labels: string[], values: number[]): number {
  const groups = new Map<string, { sum: number; count: number }>()
  const mean = values.reduce((s, n) => s + n, 0) / values.length
  let total = 0,
    between = 0
  for (const [i, label] of labels.entries()) {
    const delta = (values[i] as number) - mean
    const group = groups.get(label) ?? { sum: 0, count: 0 }
    group.sum += delta
    group.count++
    groups.set(label, group)
    total += delta ** 2
  }
  for (const group of groups.values()) between += group.sum ** 2 / group.count
  return Math.sqrt(between / total)
}

/** Follow exp-tracking's association measures. Omit constants and unique category labels. */
export function importance(rows: Observation[], keys: string[]) {
  return keys
    .flatMap((key) => {
      const labels: string[] = []
      const outcomes: number[] = []
      for (const { run, value } of rows) {
        const label = run.config?.[key]?.trim()
        if (label) {
          labels.push(label)
          outcomes.push(value)
        }
      }
      const numeric = labels.every(isNumber)
      const n = labels.length
      if (n < 3 || new Set(outcomes).size < 2 || (!numeric && new Set(labels).size === n)) return []
      const score = numeric ? spearman(labels.map(Number), outcomes) : eta(labels, outcomes)
      return Number.isFinite(score) ? [{ key, n, numeric, score: Math.min(score, 1) }] : []
    })
    .sort((a, b) => b.score - a.score)
}
