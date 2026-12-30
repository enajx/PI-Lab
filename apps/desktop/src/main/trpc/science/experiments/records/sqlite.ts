import { createRequire } from "node:module"
import type BetterSqlite3 from "better-sqlite3"
import type { ExperimentMetric } from "../../../../../shared/experimentPanel"
import { measures, ROW_LIMIT, type Row } from "./metrics"

/** Use tracker views when present, otherwise infer long or wide tables from the latest rows. */
export function sqliteMetrics(path: string, metadata: Row): ExperimentMetric[] {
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
    for (const { name, type, sql } of objects) {
      if (standard && !name.startsWith("tracker_")) continue
      if (
        /^(artifacts?|checkpoints?|files?|params|parameters|snapshots?|frames|blobs?)$/i.test(
          name,
        ) ||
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
      const statement = db.prepare(`SELECT * FROM ${table} ${order} LIMIT ?`)
      const columns = statement.columns()
      if (columns.length > 128 || columns.some((col) => col.type?.toUpperCase() === "BLOB"))
        continue
      const rows = statement.all(ROW_LIMIT) as Row[]
      if (order) rows.reverse()
      if (!rows.length) continue
      const last = rows.at(-1) ?? {}
      if (
        columns.length === 2 &&
        ("key" in last || "name" in last) &&
        ("value" in last || "value_json" in last)
      ) {
        for (const row of rows) metadata[String(row.key ?? row.name)] = row.value ?? row.value_json
      } else if (name === "tracker_status" || /^(run|config|status|metadata)$/i.test(name)) {
        Object.assign(metadata, last)
      } else {
        if (last.status) metadata.status = last.status
        metrics.push(...measures(rows, name))
      }
    }
    return metrics
  } finally {
    db.close()
  }
}
