/** One isolated SQLite query. Only allow reading the selected database. */

const { DatabaseSync, constants: c } = require("node:sqlite")
const { path, sql } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
/** Bound SQLite memory independently of the app and cap the result before returning it. */
function run() {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false })
  db.exec(
    "PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA hard_heap_limit=67108864",
  )
  db.setAuthorizer((action, table, fn) => {
    if (action === c.SQLITE_SELECT || action === c.SQLITE_RECURSIVE) return c.SQLITE_OK
    if (action === c.SQLITE_READ && !table?.toLowerCase().startsWith("pragma_")) return c.SQLITE_OK
    if (
      action === c.SQLITE_FUNCTION &&
      fn &&
      !["load_extension", "readfile", "writefile"].includes(fn.toLowerCase())
    )
      return c.SQLITE_OK
    return c.SQLITE_DENY
  })
  const query = db.prepare(sql)
  if (query.sourceSQL.trim() !== sql) throw Error("Run only one statement at a time.")
  query.setReadBigInts(true)
  query.setReturnArrays(true)
  const headers = query.columns().map((col) => col.name)
  if (!headers.length || headers.length > 128) throw Error("Select between 1 and 128 columns.")
  const rows = []
  let truncated = false
  let size = 0
  for (const row of query.iterate()) {
    if (rows.length >= 500) {
      truncated = true
      break
    }
    const cells = row.map((value) =>
      value instanceof Uint8Array ? `<blob ${value.byteLength} bytes>` : String(value ?? "NULL"),
    )
    size += Buffer.byteLength(JSON.stringify(cells))
    if (size > 1024 * 1024) throw Error("Query result exceeds 1 MiB. Select fewer rows or columns.")
    rows.push(cells)
  }
  db.close()
  return {
    headers,
    rows,
    truncated,
    totalRows: rows.length + Number(truncated),
    partial: truncated,
  }
}
Promise.resolve()
  .then(run)
  .catch((error) => ({ error: error.message.slice(0, 400) }))
  .then((result) => process.stdout.write(JSON.stringify(result)))
