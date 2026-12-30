import { alertsProcedures } from "./alerts"
import { annotationsProcedures } from "./annotations"
import { assistantProcedures } from "./assistant"
import { fetchProcedures } from "./fetch"
import { readExperimentFile, tableCells } from "./indexFile"
import { mediaProcedures } from "./media"
import { overviewProcedures } from "./overview"
import { panelProcedures } from "./panel"
import { remoteSetupProcedures } from "./remoteSetup"
import { reportsProcedures } from "./reports"

export { readExperimentFile } from "./indexFile"

import { z } from "zod"
import { publicProcedure, router } from "../../trpc"
import { requireExperimentProject, setupProcedures } from "./setup"

/** Experiment run counts read from a project's experiments file. */
export type ExperimentRunStatus =
  | { found: false; relPath: string }
  | {
      found: true
      relPath: string
      running: number
      finished: number
      failed: number
      /** Every other status word (e.g. PLANNED, ABORTED) with its count, sorted by word. */
      other: { status: string; count: number }[]
    }

/**
 * Where experiment runs are tracked. One kind for now: a Markdown file with a
 * table that has a `status` column (the EXPERIMENTS.md the research skills write).
 */
const sourceSchema = z.object({ kind: z.literal("experiments-md"), relPath: z.string().min(1) })

/** Status words the research skills write, mapped to the three counted groups. */
const STATUS_GROUPS: Record<string, "running" | "finished" | "failed"> = {
  RUNNING: "running",
  COMPLETED: "finished",
  FAILED: "failed",
}

/**
 * Count the status cells of every Markdown table whose header has a `status`
 * column. The status word is the cell's first word ("FAILED: node down" is
 * FAILED), compared without case. RUNNING, COMPLETED and FAILED are counted as
 * running, finished and failed; any other word, or an empty cell ("(empty)"), is
 * kept in `other` so no row is dropped. Plain code, no LLM.
 */
export function countExperimentStatuses(
  markdown: string,
): Omit<Extract<ExperimentRunStatus, { found: true }>, "found" | "relPath"> {
  const counts = { running: 0, finished: 0, failed: 0 }
  const other = new Map<string, number>()
  let statusColumn: number | null = null
  let inTable = false
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) {
      inTable = false
      statusColumn = null
      continue
    }
    const cells = tableCells(line)
    if (!inTable) {
      inTable = true
      const index = cells.findIndex((cell) => cell.toLowerCase() === "status")
      statusColumn = index >= 0 ? index : null
      continue
    }
    if (statusColumn === null) continue
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue
    const word = (cells[statusColumn] ?? "").split(/[\s:(]/)[0]?.toUpperCase() ?? ""
    const status = word === "" ? "(empty)" : word
    const group = STATUS_GROUPS[status]
    if (group) counts[group] += 1
    else other.set(status, (other.get(status) ?? 0) + 1)
  }
  return {
    ...counts,
    other: [...other.entries()]
      .map(([status, count]) => ({ status, count }))
      .sort((a, b) => a.status.localeCompare(b.status)),
  }
}

/** Read one or more agent:conversation references from each run's optional PI Lab session cell. */
export function experimentSessions(markdown: string): Map<string, Set<string>> {
  const sessions = new Map<string, Set<string>>()
  let header: string[] | null = null
  let fence: string | undefined
  for (const line of markdown.split(/\r?\n/)) {
    const marker = line.trim().match(/^(`{3,}|~{3,})/)?.[1]
    if (marker && (!fence || marker.startsWith(fence))) fence = fence ? undefined : marker
    if (fence || !line.trimStart().startsWith("|")) {
      header = null
      continue
    }
    const cells = tableCells(line)
    if (!header) {
      header = cells.map((c) => c.toLowerCase())
      continue
    }
    const id = cells[header.indexOf("id")]?.replaceAll("`", "").trim()
    const value = cells[header.indexOf("pi lab session")]
    if (!id || !value) continue
    const references = value
      .replaceAll("`", "")
      .split(",")
      .map((ref) => ref.trim())
      .filter((ref) => /^[\w.-]+:[\w.-]+$/.test(ref))
    if (!references.length) continue
    const known = sessions.get(id) ?? new Set<string>()
    for (const ref of references) known.add(ref)
    sessions.set(id, known)
  }
  return sessions
}

export const experimentsRouter = router({
  ...setupProcedures,
  ...reportsProcedures,
  ...assistantProcedures,
  ...alertsProcedures,
  ...remoteSetupProcedures,
  ...fetchProcedures,
  ...mediaProcedures,
  ...annotationsProcedures,
  ...overviewProcedures,
  ...panelProcedures,
  /**
   * Experiment run counts for the Project status card, read from the configured
   * source file inside the project. A missing file is `found: false` (shown as
   * "No EXPERIMENTS.md"), never zero runs; other read errors surface.
   */
  status: publicProcedure
    .input(z.object({ projectId: z.string().min(1), source: sourceSchema }))
    .query(async ({ ctx, input }): Promise<ExperimentRunStatus> => {
      const project = requireExperimentProject(ctx, input.projectId)
      const relPath = project.metadata?.experimentRunsFile ?? input.source.relPath
      const content = await readExperimentFile(project.repoPath, relPath)
      if (content === null) return { found: false, relPath }
      return { found: true, relPath, ...countExperimentStatuses(content) }
    }),
})
