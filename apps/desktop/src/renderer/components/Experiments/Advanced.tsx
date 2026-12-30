import { useState } from "react"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import { useTranslate } from "../../i18n/language"
import { useAnalysisChartColors } from "../../preferences/preferences"
import { formatChartNumber as fmt } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/formatChartNumber"
import { paletteColor } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/palettes"
import {
  distribution,
  importance,
  isNumber,
  levels,
  type Observation,
  observations,
  parameters,
  scale,
} from "./advancedStatistics"

const charts = ["Heatmap", "Distribution", "Parallel coordinates", "Parameter importance"] as const
const select = "max-w-44 rounded-md border border-border bg-background px-2 py-1 text-foreground"
const label = "inline-flex items-center gap-2 text-muted-foreground"
type ChartProps = {
  rows: Observation[]
  keys: string[]
  shared: string[]
  metric: string
  color: string
}

/** Inspect relationships across runs at their latest recorded values. */
export function Advanced({ item }: { projectId: string; item: ExperimentItem }) {
  const t = useTranslate()
  const [palette] = useAnalysisChartColors()
  const [view, setView] = useState<(typeof charts)[number]>("Heatmap")
  const [selected, setSelected] = useState("")
  const names = [...new Set(item.runs.flatMap((run) => run.metrics.map((m) => m.name)))]
  const metric = names.includes(selected) ? selected : names[0]
  if (!metric)
    return (
      <p className="text-muted-foreground text-sm">{t("No metrics have been recorded yet.")}</p>
    )
  const rows = observations(item.runs, metric)
  const keys = parameters(rows, metric)
  const color = paletteColor(palette, 0, 2)
  const shared = keys.filter((key) => rows.every(({ run }) => run.config?.[key]?.trim()))
  const props = { rows, keys, shared, color, metric }
  return (
    <div className="flex min-w-0 flex-col gap-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-0.5 rounded-lg bg-muted p-1">
          {charts.map((chart) => (
            <button
              type="button"
              key={chart}
              aria-pressed={chart === view}
              onClick={() => setView(chart)}
              className="rounded-md px-2.5 py-1.5 font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
            >
              {t(chart)}
            </button>
          ))}
        </div>
        <label className={label}>
          {t("Metric")}
          <select
            className={select}
            data-testid="advanced-metric"
            value={metric}
            onChange={(e) => setSelected(e.target.value)}
          >
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <section className="flex min-w-0 flex-col gap-4 rounded-lg border border-border p-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="break-all font-medium text-sm">{metric}</h3>
          <span className="text-muted-foreground">
            {t("Latest value")} · {rows.length}/{item.runs.length} {t("runs")}
          </span>
        </header>
        {!rows.length ? (
          <p>{t("No finite values for this metric.")}</p>
        ) : view === "Heatmap" ? (
          <Heatmap {...props} />
        ) : view === "Distribution" ? (
          <Distribution {...props} />
        ) : view === "Parallel coordinates" ? (
          <Parallel {...props} />
        ) : (
          <Importance {...props} />
        )}
      </section>
    </div>
  )
}

/** Aggregate repeated parameter combinations. Without a configuration, show each run separately. */
function Heatmap({ rows, keys, shared, color }: ChartProps) {
  const t = useTranslate()
  const [column, setColumn] = useState<string>()
  const [row, setRow] = useState<string>()
  const xKey =
    column !== undefined && (!column || keys.includes(column)) ? column : (shared[0] ?? "")
  const yKey =
    row !== undefined && (!row || keys.includes(row)) && row !== xKey
      ? row
      : (shared.find((k) => k !== xKey) ?? "")
  const groups = new Map<string, Map<string, Observation[]>>()
  const xs = new Set<string>()
  let skipped = 0
  for (const obs of rows) {
    const x = xKey ? obs.run.config?.[xKey] : obs.run.name
    const y = yKey ? obs.run.config?.[yKey] : t("All runs")
    if (!x || !y) {
      skipped++
      continue
    }
    const group = groups.get(y) ?? new Map<string, Observation[]>()
    groups.set(y, group)
    xs.add(x)
    const cell = group.get(x) ?? []
    cell.push(obs)
    group.set(x, cell)
  }
  const columns = levels([...xs]),
    ys = levels([...groups.keys()])
  const mean = (values: Observation[]) =>
    values.reduce((sum, d) => sum + d.value, 0) / values.length
  const cells = [...groups.values()].flatMap((g) => [...g.values()].map(mean))
  const min = cells.reduce((a, b) => Math.min(a, b), Infinity)
  const max = cells.reduce((a, b) => Math.max(a, b), -Infinity)
  return (
    <>
      <div className="flex flex-wrap gap-3">
        <label className={label}>
          {t("Columns")}
          <select className={select} value={xKey} onChange={(e) => setColumn(e.target.value)}>
            <option value="">{t("Run")}</option>
            {keys.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          {t("Rows")}
          <select className={select} value={yKey} onChange={(e) => setRow(e.target.value)}>
            <option value="">{t("All runs")}</option>
            {keys
              .filter((k) => k !== xKey)
              .map((k) => (
                <option key={k}>{k}</option>
              ))}
          </select>
        </label>
      </div>
      {skipped > 0 && (
        <p className="text-muted-foreground">
          {t("Runs missing an axis value")} · {skipped}
        </p>
      )}
      {columns.length * ys.length > 10000 ? (
        <p>{t("Too many cells. Choose fewer distinct values or use one row.")}</p>
      ) : (
        cells.length > 0 && (
          <>
            <div className="overflow-auto">
              <table
                data-testid="advanced-heatmap"
                className="w-full border-separate border-spacing-1 text-center tabular-nums"
              >
                <thead>
                  <tr>
                    <th className="text-left font-normal text-muted-foreground">{yKey}</th>
                    {columns.map((col) => (
                      <th key={col} className="min-w-16 max-w-48 break-words py-2 font-medium">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ys.map((y) => (
                    <tr key={y}>
                      <th scope="row" className="max-w-48 break-words pr-3 text-left font-medium">
                        {y}
                      </th>
                      {columns.map((x) => {
                        const entries = groups.get(y)?.get(x)
                        if (!entries)
                          return (
                            <td key={x} className="rounded-md bg-muted/40 text-muted-foreground">
                              —
                            </td>
                          )
                        const value = mean(entries)
                        return (
                          <td
                            key={x}
                            title={entries.map((d) => `${d.run.name} · ${fmt(d.value)}`).join("\n")}
                            className="rounded-md px-2 py-4 font-mono"
                            style={{
                              background: `color-mix(in srgb, ${color} ${10 + scale(value, min, max) * 42}%, var(--background))`,
                            }}
                          >
                            {fmt(value)}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center gap-2 text-muted-foreground">
              {t("Cell mean")} · {fmt(min)}
              <span
                aria-hidden
                className="h-2 w-24 rounded-sm"
                style={{
                  background: `linear-gradient(to right, color-mix(in srgb, ${color} 10%, transparent), color-mix(in srgb, ${color} 52%, transparent))`,
                }}
              />
              {fmt(max)}
            </div>
          </>
        )
      )}
    </>
  )
}

/** Show the middle half of runs, whiskers and any individual outliers. */
function Distribution({ rows, color }: ChartProps) {
  const t = useTranslate()
  const box = distribution(rows.map((r) => r.value))
  const x = (v: number) => 44 + 512 * scale(v, box.min, box.max)
  const stats = [
    ["Minimum", box.min],
    ["Q1", box.q1],
    ["Median", box.median],
    ["Q3", box.q3],
    ["Maximum", box.max],
  ] as const
  return (
    <>
      <svg
        viewBox="0 0 600 152"
        className="w-full max-w-4xl self-center"
        data-testid="advanced-distribution"
        role="img"
        aria-label={stats.map(([key, v]) => `${t(key)} ${fmt(v)}`).join(", ")}
      >
        <title>{t("Distribution")}</title>
        <line x1="44" x2="556" y1="116" y2="116" stroke="var(--border)" />
        {(box.min === box.max ? [0.5] : [0, 0.25, 0.5, 0.75, 1]).map((f) => (
          <text
            key={f}
            x={44 + 512 * f}
            y="133"
            textAnchor="middle"
            fontSize={11}
            fill="var(--muted-foreground)"
          >
            {fmt(box.min + (box.max - box.min) * f)}
          </text>
        ))}
        <g stroke={color} strokeWidth={2}>
          {[box.lo, box.hi].map((v, index) => (
            <path
              key={index === 0 ? "lo" : "hi"}
              d={`M ${x(v)} 46 v 36 M ${x(v)} 64 H ${x(index === 0 ? box.q1 : box.q3)}`}
            />
          ))}
          <rect
            x={x(box.q1)}
            y="30"
            width={x(box.q3) - x(box.q1)}
            height="68"
            rx="3"
            fill={color}
            fillOpacity=".15"
          />
          <line x1={x(box.median)} x2={x(box.median)} y1="30" y2="98" strokeWidth={3} />
          {[...new Set(box.outliers)].map((v) => (
            <circle key={v} cx={x(v)} cy="64" r="3" fill={color}>
              <title>{fmt(v)}</title>
            </circle>
          ))}
        </g>
      </svg>
      <dl className="flex flex-wrap justify-around gap-3">
        {stats.map(([key, value]) => (
          <div key={key}>
            <dt className="text-muted-foreground">{t(key)}</dt>
            <dd className="mt-1 font-mono">{fmt(value)}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground">
        {t(
          "The box spans the middle 50% of runs. Points beyond 1.5 times the interquartile range are outliers.",
        )}
      </p>
    </>
  )
}

/** Draw one connected path for each run. Numeric axes preserve distances between values. */
function Parallel({ rows, keys, shared, metric, color }: ChartProps) {
  const t = useTranslate()
  const [focus, setFocus] = useState("")
  const [chosen, setChosen] = useState<string[]>()
  if (!keys.length) return <p>{t("Parallel coordinates need at least one varying parameter.")}</p>
  const active = chosen ? keys.filter((key) => chosen.includes(key)) : shared.slice(0, 5)
  const selected = active.length ? active : [keys[0] as string]
  const complete = rows.filter(({ run }) => selected.every((key) => run.config?.[key]?.trim()))
  const focused = complete.some(({ run }) => run.name === focus) ? focus : ""
  const axes = [...selected, metric].map((key, i) => {
    const values = complete.map(({ run, value }) =>
      i === selected.length ? String(value) : String(run.config?.[key]),
    )
    const ticks = levels(values)
    const numeric = ticks.every(isNumber)
    const offset = new Map(
      ticks.map((tick, index) => [
        tick,
        numeric
          ? scale(Number(tick), Number(ticks[0]), Number(ticks.at(-1)))
          : scale(index, 0, ticks.length - 1),
      ]),
    )
    const y = (tick: string) => 252 - 192 * (offset.get(tick) ?? 0.5)
    const visible =
      ticks.length <= 6 && !numeric
        ? ticks
        : [...new Set(ticks.length ? [ticks[0] as string, ticks.at(-1) as string] : [])]
    return { key, values, y, visible, numeric }
  })
  const width = Math.max(560, axes.length * 148)
  const x = (i: number) => 76 + ((width - 152) * i) / (axes.length - 1)
  const names = complete.map(({ run }) => run.name)
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        {keys.map((k) => (
          <label key={k} className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={selected.includes(k)}
              disabled={selected.length === 1 && selected.includes(k)}
              onChange={(e) =>
                setChosen(e.target.checked ? [...selected, k] : selected.filter((key) => key !== k))
              }
            />
            {k}
          </label>
        ))}
        <label className={label}>
          {t("Highlight")}
          <select className={select} value={focused} onChange={(e) => setFocus(e.target.value)}>
            <option value="">{t("All runs")}</option>
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {complete.length < rows.length && (
        <p className="text-muted-foreground">
          {t("Runs missing selected parameters")} · {rows.length - complete.length}
        </p>
      )}
      {complete.length > 0 && (
        <div className="overflow-x-auto">
          <svg
            data-testid="advanced-parallel"
            role="img"
            aria-label={t("Parallel coordinates")}
            viewBox={`0 0 ${width} 302`}
            style={{ minWidth: width }}
            className="w-full"
          >
            <title>{t("Parallel coordinates")}</title>
            {axes.map((axis, i) => (
              <g key={axis.key}>
                <text x={x(i)} y="20" fontSize="12" fill="currentColor" textAnchor="middle">
                  {axis.key.length > 22 ? `${axis.key.slice(0, 19)}…` : axis.key}
                  <title>{axis.key}</title>
                </text>
                <line x1={x(i)} y1="60" x2={x(i)} y2="252" stroke="var(--border)" strokeWidth="2" />
                {axis.visible.map((v) => (
                  <text
                    key={v}
                    x={x(i)}
                    y={axis.y(v) + (axis.y(v) > 240 ? 18 : -9)}
                    textAnchor="middle"
                    fontSize="11"
                    fill="var(--muted-foreground)"
                  >
                    {axis.numeric ? fmt(Number(v)) : v.length > 18 ? `${v.slice(0, 15)}…` : v}
                    <title>{v}</title>
                  </text>
                ))}
              </g>
            ))}
            {names.map((name, i) => {
              const points = axes.map((axis, j) => `${x(j)},${axis.y(axis.values[i] ?? "")}`)
              const highlight = focused === name
              return (
                <polyline
                  key={name}
                  points={points.join(" ")}
                  stroke={color}
                  strokeOpacity={focused && !highlight ? 0.1 : 0.7}
                  strokeWidth={highlight ? 3 : 1.6}
                  fill="none"
                  className="hover:stroke-[3] hover:stroke-foreground"
                >
                  <title>
                    {[name, ...axes.map((axis) => `${axis.key} = ${axis.values[i]}`)].join("\n")}
                  </title>
                </polyline>
              )
            })}
          </svg>
        </div>
      )}
      {focused && (
        <p className="break-words text-muted-foreground">
          {focused} ·{" "}
          {axes.map((a) => `${a.key} = ${a.values[names.indexOf(focused)]}`).join(" · ")}
        </p>
      )}
    </>
  )
}

/** Show association magnitudes, including how many observations contributed. */
function Importance({ rows, keys, color }: ChartProps) {
  const t = useTranslate()
  const scores = importance(rows, keys)
  return (
    <div data-testid="advanced-importance" className="flex flex-col gap-3">
      {scores.length === 0 ? (
        <p>
          {t(
            "Use at least three runs with a varying metric and a varying parameter. Categories need repeated values.",
          )}
        </p>
      ) : (
        <>
          {scores.map(({ key, score, n, numeric }) => (
            <div
              key={key}
              className="grid grid-cols-[minmax(6rem,28%)_1fr_auto] items-center gap-4"
            >
              <div className="min-w-0">
                <div className="break-all font-medium">{key}</div>
                <div className="text-muted-foreground text-xs">
                  {numeric ? "|Spearman ρ|" : t("Correlation ratio η")} · n={n}
                </div>
              </div>
              <div className="h-3 overflow-hidden rounded-sm bg-muted" aria-hidden>
                <div
                  className="h-full rounded-sm"
                  style={{ width: `${score * 100}%`, background: color }}
                />
              </div>
              <span className="w-14 text-right font-mono">{fmt(score)}</span>
            </div>
          ))}
          <p className="mt-2 max-w-prose text-muted-foreground">
            {t(
              "Scores range from 0 to 1. Higher scores indicate stronger association with the metric. Correlation alone cannot establish cause.",
            )}
          </p>
        </>
      )}
    </div>
  )
}
