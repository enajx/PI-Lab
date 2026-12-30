import { getSettingsOrDefaults, projects } from "@pi-lab/local-db"
import { isNull } from "drizzle-orm"
import type { ExperimentItem } from "../../shared/experimentPanel"
import type { AppContext } from "../trpc/context"
import { notifyExperimentAlerts } from "../trpc/science/experiments/alerts"
import { readPanel } from "../trpc/science/experiments/panel"

/** Count experiments once, including parallel runs. Prefer observed states over stale index rows. */
function running(item: ExperimentItem): boolean {
  if (item.observedSource === "Scheduler") return item.observedStatus === "RUNNING"
  if (item.runs.some((run) => run.status === "RUNNING")) return true
  return (item.observedStatus || item.status) === "RUNNING"
}

/** Poll independently of the desktop and active page. Only request metrics when an alert needs them. */
export class ExperimentMonitor {
  private counts = new Map<string, number>()
  private readonly listeners = new Set<() => void>()
  private readonly errors = new Map<string, string>()
  private timer: ReturnType<typeof setInterval> | undefined
  private scanning: Promise<void> | undefined

  constructor(private readonly context: () => AppContext) {}

  count(projectId: string): number {
    return this.counts.get(projectId) ?? 0
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  start(intervalMs: number): void {
    if (this.timer) return
    const tick = () => void this.refresh().catch((error: unknown) => this.warn("monitor", error))
    this.timer = setInterval(tick, intervalMs)
    this.timer.unref()
    tick()
  }

  dispose(): void {
    clearInterval(this.timer)
    this.timer = undefined
    this.listeners.clear()
  }

  /** A scan longer than its interval cannot start another copy of itself. */
  refresh(): Promise<void> {
    this.scanning ??= this.scan().finally(() => {
      this.scanning = undefined
    })
    return this.scanning
  }

  private warn(id: string, error: unknown): void {
    const detail = String(error)
    if (this.errors.get(id) === detail) return
    this.errors.set(id, detail)
    console.warn(`[pi-lab] Experiment monitor (${id}): ${detail}`)
  }

  private async scan(): Promise<void> {
    const ctx = this.context()
    const { editor } = getSettingsOrDefaults(ctx.db)
    const active = ctx.db
      .select({ id: projects.id, metadata: projects.metadata })
      .from(projects)
      .where(isNull(projects.archivedAt))
      .all()
    const next = new Map<string, number>()
    for (const { id: projectId, metadata } of active) {
      if (metadata?.paperOnly) continue
      if (!this.timer) return
      const input = {
        projectId,
        relPath: editor.experimentRunsFile,
        defaultResultsFolder: editor.experimentResultsFolder,
      }
      await readPanel(ctx, input)
        .then(async ({ experiments }) => {
          if (!this.timer) return
          const count = experiments.filter(running).length
          if (count) next.set(projectId, count)
          await notifyExperimentAlerts(
            ctx,
            projectId,
            experiments,
            async (id) => (await readPanel(ctx, { ...input, id, allRuns: true })).experiments[0],
          )
          this.errors.delete(projectId)
        })
        .catch((error: unknown) => this.warn(projectId, error))
    }
    if (!this.timer) return
    this.errors.delete("monitor")
    const changed =
      next.size !== this.counts.size || [...next].some(([id, n]) => this.count(id) !== n)
    this.counts = next
    if (changed) for (const listener of this.listeners) listener()
  }
}
