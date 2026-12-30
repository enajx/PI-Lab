import type { ExperimentMetric } from "../../../../../shared/experimentPanel"
import { parseNpyPrefix } from "../../analysis/npy"
import { detectDelimiter, parseDelimited } from "../../analysis/tables"

export type Row = Record<string, unknown>
const X = [
  "step",
  "global_step",
  "iteration",
  "iter",
  "epoch",
  "generation",
  "search_generation",
  "tick",
  "frame",
  "t",
  "time",
  "time_s",
  "ts",
  "timestamp",
  "at_ms",
  "created_at",
  "id",
]
const LIMIT = 512
export const SERIES_LIMIT = 32
export const ROW_LIMIT = 8192

/** Avoid treating empty cells, nulls or partial text as zero. */
function numeric(value: unknown): number {
  if (typeof value === "number") return value
  return typeof value === "string" && value.trim() ? Number(value) : NaN
}

/** Preserve both endpoints, including the last value of a growing record. */
function sample(n: number): number[] {
  const count = Math.min(n, LIMIT)
  return Array.from({ length: count }, (_, i) => Math.round((i * (n - 1)) / Math.max(1, count - 1)))
}

/** Read wide measurements and long step, metric, value rows, splitting labels such as train/test. */
export function measures(rows: Row[], stem: string): ExperimentMetric[] {
  const keys = Object.keys(rows[0] ?? {})
  const byName = new Map(keys.map((k) => [k.toLowerCase(), k]))
  const x = X.map((name) => byName.get(name)).find(Boolean)
  const nameCol = ["name", "metric", "tag", "key"].map((name) => byName.get(name)).find(Boolean)
  const valueCol = byName.get("value")
  const long = nameCol && valueCol
  const fields = keys.filter(
    (k) =>
      k !== x &&
      k !== nameCol &&
      k !== valueCol &&
      (long ||
        /^(split|phase|dataset|attempt|arm|item|seed|fold|group|output_channel|channel)$/i.test(k)),
  )
  const values = long
    ? [valueCol]
    : keys.filter((k) => k !== x && !fields.includes(k) && !/(^id$|_id$|^status$)/i.test(k))
  const groups = new Map<string, ExperimentMetric>()
  const latestNaN = new Map<string, number>()
  for (const [i, row] of rows.entries()) {
    const raw = x ? row[x] : i
    const step =
      typeof raw === "string" && !Number.isFinite(Number(raw)) ? Date.parse(raw) : numeric(raw)
    if (!Number.isFinite(step)) continue
    const labels = fields
      .filter((k) => row[k] != null)
      .map((k) => {
        const label = String(row[k]).slice(0, 64)
        return /^(output_)?channel$/i.test(k) ? `${k}=${label}` : label
      })
    for (const column of values) {
      const value = numeric(row[column])
      const invalid = Number.isNaN(row[column]) || /^nan$/i.test(String(row[column]).trim())
      if (!Number.isFinite(value) && !invalid) continue
      const metric = long ? String(row[nameCol]) : column
      const base = metric === "col1" && values.length === 1 ? stem : metric
      const name = [base.slice(0, 128), ...labels].join(" · ")
      let series = groups.get(name)
      if (!series) {
        // One extra series lets the panel report truncation.
        if (groups.size > SERIES_LIMIT) continue
        series = { name, steps: [], values: [] }
        groups.set(name, series)
      }
      if (invalid) {
        latestNaN.set(name, Math.max(latestNaN.get(name) ?? -Infinity, step))
        continue
      }
      series.steps.push(step)
      series.values.push(value)
    }
  }
  return [...groups.values()].map(({ name, steps, values }) => {
    const order = steps.map((_, i) => i).sort((a, b) => (steps[a] ?? 0) - (steps[b] ?? 0))
    const latest = steps[order.at(-1) ?? 0] ?? -Infinity
    const hasNaN = latestNaN.has(name) && (latestNaN.get(name) ?? -Infinity) >= latest
    const indices = sample(order.length).map((i) => order[i] ?? 0)
    return {
      name,
      ...(hasNaN ? { hasNaN: true } : {}),
      steps: indices.map((i) => steps[i] ?? 0),
      values: indices.map((i) => values[i] ?? 0),
    }
  })
}

/** Use the Analysis delimiters for CSV, TSV and space-delimited .dat records. */
export function textMetrics(text: string, stem: string): ExperimentMetric[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
  const delimiter = detectDelimiter(lines, ",")
  const split = (line: string): string[] =>
    delimiter.kind === "char" ? parseDelimited(line, delimiter.char) : line.split(/\s+/)
  const first = split(lines[0] ?? "").map((s) => s.trim())
  if (first.length > 128) throw new Error("More than 128 columns in a record")
  const header = first.some((token) => !Number.isFinite(Number(token)))
  const keys = header
    ? first
    : first.map((_, i) => (i === 0 && first.length > 1 ? "step" : `col${i}`))
  const rows = lines
    .slice(header ? 1 : 0)
    .slice(-ROW_LIMIT)
    .map((line) => {
      const cells = split(line)
      return Object.fromEntries(keys.map((key, i) => [key, cells[i]]))
    })
  return measures(rows, stem)
}

/** A NumPy vector uses its index. A two-column array gives step/value pairs. */
export function numpyMetrics(buffer: Buffer, stem: string): ExperimentMetric[] {
  const header = parseNpyPrefix(buffer)
  if (!header || header.shape.length === 0) throw new Error("Invalid or unsupported NumPy header")
  const [rows = 0, cols = 1] = header.shape
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  const le = !header.descr.startsWith(">")
  const readers: Record<string, (offset: number) => number> = {
    f8: (o) => view.getFloat64(o, le),
    f4: (o) => view.getFloat32(o, le),
    i8: (o) => Number(view.getBigInt64(o, le)),
    i4: (o) => view.getInt32(o, le),
    i2: (o) => view.getInt16(o, le),
    i1: (o) => view.getInt8(o),
    u8: (o) => Number(view.getBigUint64(o, le)),
    u4: (o) => view.getUint32(o, le),
    u2: (o) => view.getUint16(o, le),
    u1: (o) => view.getUint8(o),
  }
  const read = readers[header.descr.slice(1)]
  const width = Number(header.descr.slice(2))
  if (!read || cols > SERIES_LIMIT || header.dataOffset + rows * cols * width > buffer.length)
    throw new Error("Unsupported or incomplete NumPy record")
  const at = (r: number, c: number): number =>
    read(header.dataOffset + (header.fortranOrder ? c * rows + r : r * cols + c) * width)
  const data = sample(rows).map((r) => {
    if (cols === 2) return { step: at(r, 0), [stem]: at(r, 1) }
    return Object.fromEntries([
      ["step", r],
      ...Array.from({ length: cols }, (_, c) => [cols === 1 ? stem : `${stem} [${c}]`, at(r, c)]),
    ])
  })
  return measures(data, stem)
}
