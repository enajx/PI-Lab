import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { SKIP } from "./records/discovery"

/** Reports are written beside the experiment's results or its runs, not deep inside them. */
const MAX_DEPTH = 3

/**
 * The HTML reports (`report*.html`) in an experiment's results folder, relative to the project.
 * The folder's own reports come first. Links, generated outputs and hidden folders are skipped.
 */
export async function htmlReports(root: string, folder: string): Promise<string[]> {
  const reports: string[] = []
  let level = [folder]
  for (let depth = 0; depth <= MAX_DEPTH && level.length; depth++) {
    const next: string[] = []
    for (const dir of level.sort()) {
      const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          // A run can remove its own folders while they are read.
          if (error.code === "ENOENT") return []
          throw error
        },
      )
      const files: string[] = []
      for (const entry of entries) {
        const path = `${dir}/${entry.name}`
        if (entry.name.startsWith(".")) continue
        if (entry.isDirectory() && !SKIP.has(entry.name.toLowerCase())) next.push(path)
        if (entry.isFile() && /^report.*\.html?$/i.test(entry.name)) files.push(path)
      }
      reports.push(...files.sort())
    }
    level = next
  }
  return reports
}
