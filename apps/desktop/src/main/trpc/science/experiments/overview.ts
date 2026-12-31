import { type Project, projects } from "@pi-lab/local-db"
import { eq, isNull } from "drizzle-orm"
import { z } from "zod"
import { experimentMachine, experimentStatus } from "../../../../shared/experimentView"
import { publicProcedure } from "../../trpc"
import { readPanel } from "./panel"
import { requireExperimentProject } from "./setup"

/** Archiving is a PI Lab preference, independent of experiment outcomes and files. */
export function archivedExperimentIds(project: Pick<Project, "metadata">): Set<string> {
  return new Set(project.metadata?.archivedExperiments ?? [])
}

interface OverviewRow {
  projectId: string
  project: string
  id: string
  title: string
  status: string
  machine: string
  command: string
  folder: string | null
  runs: number
  latest: number | null
  archived: boolean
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
        .select({ id: projects.id, name: projects.name, metadata: projects.metadata })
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
        for (const item of panel.experiments) {
          const latest = item.runs.reduce((last, run) => Math.max(last, run.mtime), 0)
          rows.push({
            projectId: project.id,
            project: project.name,
            id: item.id,
            title: item.title,
            status: experimentStatus(item) || "UNKNOWN",
            runs: item.runs.length,
            machine: experimentMachine(item),
            command: item.command,
            folder: item.folder ?? null,
            latest: latest || null,
            archived: archived.has(item.id),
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
}
