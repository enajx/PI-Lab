/// <reference types="vite/client" />
import { execFile } from "node:child_process"
import { lstat } from "node:fs/promises"
import { relative, sep } from "node:path"
import { TRPCError } from "@trpc/server"
import { insideFile } from "../../pdf/pdf"
import type { TablePreview } from "./previewShapes"
import queryWorker from "./sqlQueryWorker.cjs?raw"

type QueryResult = Pick<TablePreview, "headers" | "rows" | "truncated" | "totalRows" | "partial">

/** Only allow ordinary project databases and their own SQLite side files. */
export async function sqlQuery(root: string, relPath: string, sql: string): Promise<QueryResult> {
  const path = await insideFile(root, relPath)
  if (
    !/\.(db|sqlite3?)$/i.test(path) ||
    relative(root, path)
      .split(sep)
      .some((p) => p.startsWith("."))
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose a visible SQLite database in the project.",
    })
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const file = await lstat(path + suffix).catch((error: NodeJS.ErrnoException) => {
      if (suffix && error.code === "ENOENT") return null
      throw error
    })
    if (file && !file.isFile())
      throw new TRPCError({ code: "FORBIDDEN", message: "Expected regular SQLite files." })
  }
  const output = await execute(path, sql)
  const result: QueryResult | { error: string } = JSON.parse(output)
  if ("error" in result)
    throw new TRPCError({ code: "BAD_REQUEST", message: `Read-only SQL: ${result.error}` })
  return result
}

/**
 * Isolate SQLite from the shared Analysis worker. A long native call can't be
 * interrupted from a JS timer in the same process. The child has its own heap
 * limit and can be killed without losing other previews. Data enters on stdin.
 */
function execute(path: string, sql: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      ["-e", queryWorker],
      {
        env: { ELECTRON_RUN_AS_NODE: "1" },
        timeout: 3000,
        killSignal: "SIGKILL",
        maxBuffer: 2 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout) => {
        if (error) {
          reject(
            new Error(
              error.killed || error.signal === "SIGKILL"
                ? "SQL query exceeded the 3 second time limit."
                : "The read-only SQL worker could not complete this query.",
            ),
          )
          return
        }
        resolve(stdout)
      },
    )
    child.stdin?.on("error", reject)
    child.stdin?.end(JSON.stringify({ path, sql }))
  })
}
