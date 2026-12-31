import { type Project, projects } from "@pi-lab/local-db"
import { eq, isNull } from "drizzle-orm"
import { z } from "zod"
import { experimentMachine, experimentStatus } from "../../../../shared/experimentView"
import { publicProcedure } from "../../trpc"
import { htmlReports } from "./htmlReports"
import { readPanel } from "./panel"
import { requireExperimentProject } from "./setup"

/** Archiving is a PI Lab preference, independent of experiment outcomes and files. */
export function archivedExperimentIds(project: Pick<Project, "metadata">): Set<string> {
  return new Set(project.metadata?.archivedExperiments ?? [])
}

const flag = z.enum(["star", "question", "exclamation"])

interface OverviewRow {
  projectId: string
  project: string
  id: string
  title: string
  description: string
  status: string
  machine: string
  command: string
  folder: string | null
  runs: number
  /** When the newest run with a recorded start began, in Unix milliseconds. */
  started: number | null
  latest: number | null
  /** HTML reports in the results folder, relative to the project. */
  reports: string[]
  archived: boolean
  flag: z.infer<typeof flag> | null
}

const key = z.string().min(1)
export const overviewProcedures = {
  /** Use the same discovery and observed status as the project panel. Keep run data on the server. */
  overview: publicProcedure
    .input(z.object({ relPath: key, defaultResultsFolder: key }))
    .query(async ({ ctx, input }) => {
      const rows: OverviewRow[] = []
      const warnings: string[] = []
      const active = ctx.db
        .select({
          id: projects.id,
          name: projects.name,
          repoPath: projects.repoPath,
          metadata: projects.metadata,
        })
        .from(projects)
        .where(isNull(projects.archivedAt))
        .all()
      for (const project of active) {
        if (project.metadata?.paperOnly) continue
        const panel = await readPanel(ctx, {
          ...input,
          projectId: project.id,
          includeArchived: true,
        }).catch((error: Error) => {
          warnings.push(`${project.name}: ${error.message}`)
          return null
        })
        if (!panel) continue
        for (const warning of panel.warnings) warnings.push(`${project.name}: ${warning}`)
        const archived = archivedExperimentIds(project)
        const flags = new Map(Object.entries(project.metadata?.experimentFlags ?? {}))
        for (const item of panel.experiments) {
          const latest = item.runs.reduce((last, run) => Math.max(last, run.mtime), 0)
          const started = item.runs.reduce((last, run) => Math.max(last, run.startedAt ?? 0), 0)
          const reports = item.folder
            ? await htmlReports(project.repoPath, item.folder).catch((error: Error) => {
                warnings.push(`${project.name}: ${item.id}: ${error.message}`)
                return []
              })
            : []
          rows.push({
            projectId: project.id,
            project: project.name,
            id: item.id,
            title: item.title,
            description: item.description,
            status: experimentStatus(item) || "UNKNOWN",
            runs: item.runs.length,
            machine: experimentMachine(item),
            command: item.command,
            folder: item.folder ?? null,
            started: started || null,
            latest: latest || null,
            reports,
            archived: archived.has(item.id),
            flag: flags.get(item.id) ?? null,
          })
        }
      }
      return { rows, warnings }
    }),
  /** Store each experiment ID under its own project. Restoring one leaves the others intact. */
  setExperimentArchived: publicProcedure
    .input(z.object({ projectId: key, id: key, archived: z.boolean() }))
    .mutation(({ ctx, input }) => {
      const project = requireExperimentProject(ctx, input.projectId)
      const ids = archivedExperimentIds(project)
      if (input.archived) ids.add(input.id)
      else ids.delete(input.id)
      const metadata = { ...project.metadata }
      if (ids.size) metadata.archivedExperiments = [...ids]
      else delete metadata.archivedExperiments
      ctx.db
        .update(projects)
        .set({ metadata, updatedAt: Date.now() })
        .where(eq(projects.id, project.id))
        .run()
      return { archived: input.archived }
    }),
  /** Store one flag per experiment under its own project. Null removes it. */
  setExperimentFlag: publicProcedure
    .input(z.object({ projectId: key, id: key, flag: flag.nullable() }))
    .mutation(({ ctx, input }) => {
      const project = requireExperimentProject(ctx, input.projectId)
      const flags = new Map(Object.entries(project.metadata?.experimentFlags ?? {}))
      if (input.flag) flags.set(input.id, input.flag)
      else flags.delete(input.id)
      const metadata = { ...project.metadata }
      if (flags.size) metadata.experimentFlags = Object.fromEntries(flags)
      else delete metadata.experimentFlags
      ctx.db
        .update(projects)
        .set({ metadata, updatedAt: Date.now() })
        .where(eq(projects.id, project.id))
        .run()
      return { flag: input.flag }
    }),
}
