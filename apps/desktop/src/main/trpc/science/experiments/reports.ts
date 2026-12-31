import { randomUUID } from "node:crypto"
import { opendir, realpath } from "node:fs/promises"
import { join, relative } from "node:path"
import { z } from "zod"
import type { ExperimentReport, ReportFigure } from "../../../../shared/experimentReports"
import { projectRootOf } from "../../files/privateRepo"
import { publicProcedure } from "../../trpc"
import { experimentInput, sources } from "./panel"
import {
  readReportText,
  readTrackingJson,
  removeTrackingJson,
  reportNames,
  writeTrackingJson,
} from "./trackingFiles"

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const title = z.string().trim().max(512)
const field = z.string().trim().min(1).max(1024)
const figure = z.object({
  kind: z.enum(["curve", "bar", "table", "note"]),
  title,
  text: z.string().max(32768),
  metric: z.string().max(1024),
  width: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  stat: z.enum(["last", "min", "max"]).optional(),
})
const report = z.object({
  id,
  title: title.min(1),
  experiments: z.array(field).min(1).max(100),
  figures: z.array(figure).max(100),
})
const manifest = z.object({
  title: title.optional(),
  experiments: z.array(field).min(1).max(100).optional(),
  figures: z.array(z.unknown()).max(100).optional(),
  panels: z.array(z.unknown()).max(100).optional(),
})
const importFigure = z.object({
  kind: z.string().optional(),
  title: title.optional(),
  metric: figure.shape.metric.optional(),
  text: z.string().max(32768).optional(),
  width: figure.shape.width.optional(),
  stat: figure.shape.stat,
})

/** Decode a PI Lab board or an existing report's figure definitions, never its executable code. */
function draft(
  data: unknown,
  experiment: string,
): { report: ExperimentReport; warnings: string[] } {
  const parsed = manifest.safeParse(data)
  if (!parsed.success)
    throw new Error("Invalid report. Choose a JSON report or an HTML report with figure metadata.")
  const value = parsed.data
  const warnings: string[] = []
  const figures: ReportFigure[] = []
  const cards = value.figures ?? value.panels ?? []
  for (const [i, card] of cards.entries()) {
    const candidate = importFigure.safeParse(card)
    if (candidate.success) {
      const f = candidate.data
      const kind = !f.kind || f.kind === "curves" ? "curve" : f.kind
      const mapped = figure.safeParse({
        ...f,
        kind,
        metric: f.metric ?? "",
        text: f.text ?? "",
        title: f.title ?? f.metric ?? "Note",
        width: f.width ?? 2,
      })
      if (mapped.success && (kind === "note" || f.metric)) {
        figures.push(mapped.data)
        continue
      }
    }
    warnings.push(`Skipped figure ${i + 1}. Its type or metric is unsupported.`)
  }
  if (!figures.length) throw new Error("This report contains no supported figures.")
  const result = report.parse({
    id: randomUUID(),
    title: value.title || "Imported report",
    experiments: value.experiments ?? [experiment],
    figures,
  })
  return { report: result, warnings }
}

/** The HTML report generator embeds a JSON object inside the script element with id=data. */
function htmlData(html: string): string {
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attributes = match[1] ?? ""
    if (/\sid\s*=\s*(?:["'](?:data|pi-lab-report)["']|data(?:\s|$))/i.test(attributes))
      return match[2] ?? ""
  }
  throw new Error("The HTML report has no embedded figure metadata.")
}

/** Limit traversal to visible files under reports and the active results folder. */
async function candidates(root: string, resultsFolder: string): Promise<string[]> {
  const files = new Set<string>()
  let remaining = 50000
  async function walk(folder: string, all: boolean, depth: number): Promise<void> {
    const dir = await opendir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null
      throw error
    })
    if (!dir) return
    for await (const entry of dir) {
      if (--remaining < 0)
        throw new Error("Too many report candidates. Paste the report JSON instead.")
      if (entry.name.startsWith(".")) continue
      const path = join(folder, entry.name)
      if (entry.isDirectory() && depth < 8) await walk(path, all, depth + 1)
      if (!entry.isFile() || !/(?:\.html?|\.json)$/i.test(entry.name)) continue
      if (!all && !/^report(?:[._-]|$)/i.test(entry.name)) continue
      files.add(relative(root, path))
    }
  }
  for (const folder of new Set(["reports", resultsFolder])) {
    if (folder.split(/[\\/]/).some((part) => part.startsWith("."))) continue
    const path = join(root, folder)
    const canonical = await realpath(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    })
    if (canonical && projectRootOf(await realpath(root), canonical))
      await walk(path, folder === "reports", 0)
  }
  return [...files].sort()
}

export const reportsProcedures = {
  listReports: publicProcedure
    .input(experimentInput)
    .query(async ({ ctx, input }): Promise<ExperimentReport[]> => {
      const { resultsDir: dir } = await sources(ctx, input)
      const records: ExperimentReport[] = []
      for (const name of await reportNames(dir)) {
        const raw = await readTrackingJson(dir, name)
        const value = report.safeParse(raw)
        if (!value.success || name !== `report-${value.data.id}`)
          throw new Error(`Invalid saved report: ${name}.json`)
        records.push(value.data)
      }
      return records
    }),
  saveReport: publicProcedure
    .input(experimentInput.extend({ report }))
    .mutation(async ({ ctx, input }): Promise<ExperimentReport> => {
      const { resultsDir } = await sources(ctx, input)
      await writeTrackingJson(resultsDir, `report-${input.report.id}`, input.report)
      return input.report
    }),
  deleteReport: publicProcedure
    .input(experimentInput.extend({ reportId: id }))
    .mutation(async ({ ctx, input }) => {
      const { resultsDir } = await sources(ctx, input)
      await removeTrackingJson(resultsDir, `report-${input.reportId}`)
    }),
  reportSources: publicProcedure.input(experimentInput).query(async ({ ctx, input }) => {
    const { root, resultsFolder } = await sources(ctx, input)
    return candidates(root, resultsFolder)
  }),
  importReport: publicProcedure
    .input(
      experimentInput.extend({
        id: field,
        source: z
          .string()
          .trim()
          .min(1)
          .max(2 * 1024 * 1024),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { root, resultsFolder } = await sources(ctx, input)
      let data = input.source
      if (!data.startsWith("{")) {
        const path = join(root, data)
        if (
          !(await candidates(root, resultsFolder)).includes(data) ||
          !projectRootOf(await realpath(root), await realpath(path))
        )
          throw new Error("Choose a report from this project.")
        data = await readReportText(path, 16 * 1024 * 1024)
        if (/\.html?$/i.test(path)) data = htmlData(data)
      }
      const raw: unknown = await Promise.resolve()
        .then(() => JSON.parse(data))
        .catch(() => null)
      return draft(raw, input.id)
    }),
}
