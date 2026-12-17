import { getSettingsOrDefaults, projects } from "@pi-lab/local-db"
import type { AppContext } from "../../context"
import { cachedCheck, checkTask } from "./specCheck"
import { listProjectTasks } from "./store"

/** How often the automatic spec checks look for items without a verdict. */
export const AUTO_CHECK_INTERVAL_MS = 120_000

/**
 * One pass of the automatic spec checks: in the projects where they are on
 * (Settings > Tasks: all projects, or the chosen ones), check every planned or
 * backlog item that has no verdict for its current text, one at a time.
 */
export async function runAutoSpecChecks(ctx: AppContext): Promise<void> {
  const editor = getSettingsOrDefaults(ctx.db).editor
  const chosen = ctx.db
    .select()
    .from(projects)
    .all()
    .filter((project) => editor.specCheckAuto || editor.specCheckAutoProjects.includes(project.id))
  if (chosen.length === 0) return
  const listing = await listProjectTasks(chosen)
  for (const task of listing.tasks) {
    if (task.status !== "planned" && task.status !== "backlog") continue
    if (cachedCheck(ctx.db, task.projectId, task) !== null) continue
    const project = chosen.find((candidate) => candidate.id === task.projectId)
    if (!project) continue
    await checkTask(ctx, project, { title: task.title, details: task.details }, false)
  }
}

/**
 * Run {@link runAutoSpecChecks} every {@link AUTO_CHECK_INTERVAL_MS}, never two
 * passes at once. Failures are logged. Returns the function that stops it.
 */
export function watchAutoSpecChecks(options: {
  context: () => AppContext
  logger: Pick<Console, "warn">
}): () => void {
  let busy = false
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    void runAutoSpecChecks(options.context())
      .catch((error: unknown) => {
        options.logger.warn(`[pi-lab] automatic spec checks failed: ${String(error)}`)
      })
      .finally(() => {
        busy = false
      })
  }, AUTO_CHECK_INTERVAL_MS)
  return () => clearInterval(timer)
}
