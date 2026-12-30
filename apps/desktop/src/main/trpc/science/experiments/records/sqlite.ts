import { createRequire } from "node:module"
import type BetterSqlite3 from "better-sqlite3"
import type { ExperimentMetric } from "../../../../../shared/experimentPanel"
import { addConfig, configDocument, progressValue } from "./config"
import { measures, ROW_LIMIT, type Row } from "./metrics"

/** Use tracker views when present, otherwise infer long or wide tables from the latest rows. */
export function sqliteMetrics(
  path: string,
  metadata: Row,
  config: Record<string, string>,
  summaryOnly: boolean,
  warnings: string[],
): ExperimentMetric[] {
  const Database = createRequire(import.meta.url)("better-sqlite3") as typeof BetterSqlite3
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 200 })
  try {
    db.pragma("trusted_schema = OFF")
    db.pragma("query_only = ON")
    const objects = db
      .prepare(`SELECT name,type,sql FROM sqlite_master
      WHERE (type='table' OR (type='view' AND name IN ('tracker_status','tracker_config','tracker_metrics')))
      AND substr(name,1,7)!='sqlite_' LIMIT 64`)
      .all() as { name: string; type: string; sql: string }[]
    const standard = objects.some((o) => o.name === "tracker_metrics")
    const metrics: ExperimentMetric[] = []
    let budget = 16 * 1024 * 1024
    for (const { name, type, sql } of objects) {
      if (standard && !name.startsWith("tracker_")) continue
      if (
        /^(artifacts?|checkpoints?|files?|snapshots?|frames|blobs?)$/i.test(name) ||
        /^CREATE VIRTUAL TABLE/i.test(sql)
      )
        continue
      const table = `"${name.replaceAll('"', '""')}"`
      const byId = type === "table" && !/WITHOUT\s+ROWID/i.test(sql)
      const order = byId
        ? "ORDER BY rowid DESC"
        : name === "tracker_metrics"
          ? "ORDER BY step DESC"
          : ""
      const columns = db.prepare(`SELECT * FROM ${table} LIMIT 0`).columns()
      if (columns.length > 128 || columns.some((col) => col.type?.toUpperCase() === "BLOB"))
        continue
      const settings = /^(tracker_config|config|configuration|parameters|params|hparams)$/i.test(
        name,
      )
      const info = /^(run|tracker_status|status|metadata|summary)$/i.test(name)
      const pairs =
        columns.length === 2 &&
        columns.some((c) => c.name === "key" || c.name === "name") &&
        columns.some((c) => c.name === "value" || c.name === "value_json")
      // Never materialise an entire table or arbitrary large text/blob cells.
      const fields = columns.map((c) => {
        const key = `"${c.name.replaceAll('"', '""')}"`
        return `CASE WHEN typeof(${key})='blob' OR length(CAST(${key} AS blob))>65536 THEN NULL ELSE ${key} END AS ${key}`
      })
      const limit = pairs ? 256 : info || settings || summaryOnly ? 1 : ROW_LIMIT
      const rows: Row[] = []
      const statement = db.prepare(`SELECT ${fields.join(",")} FROM ${table} ${order} LIMIT ?`)
      for (const row of statement.iterate(limit) as Iterable<Row>) {
        if (!info && !settings) {
          budget -= Object.values(row).reduce<number>(
            (size, v) => size + (typeof v === "string" ? 2 * v.length : 8),
            0,
          )
          if (budget < 0) {
            warnings.push("SQLite preview reached its 16 MiB limit.")
            break
          }
        }
        rows.push(row)
      }
      if (order) rows.reverse()
      if (!rows.length) continue
      const last = rows.at(-1) ?? {}
      if (pairs) {
        const properties: Row = Object.create(null)
        for (const row of rows)
          properties[String(row.key ?? row.name)] = row.value ?? row.value_json
        Object.assign(metadata, properties)
        if (settings) {
          const yaml = properties.yaml
          delete properties.yaml
          if (typeof yaml === "string") {
            try {
              addConfig(config, configDocument(yaml))
            } catch {
              // The original YAML may contain secrets. Do not echo parser context.
              warnings.push("Could not parse YAML in the database configuration.")
            }
          }
          addConfig(config, properties)
        }
      } else if (info || settings) {
        Object.assign(metadata, last)
        if (settings) addConfig(config, last)
      } else {
        if (last.status) metadata.status = last.status
        const step = progressValue(
          last.step,
          last.global_step,
          last.epoch,
          last.search_generation,
          last.generation,
          last.iteration,
        )
        if (step !== undefined)
          metadata.lastStep = Math.max(progressValue(metadata.lastStep) ?? 0, step)
        if (!summaryOnly) metrics.push(...measures(rows, name))
      }
    }
    return metrics
  } finally {
    db.close()
  }
}
