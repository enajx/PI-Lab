import type { AppContext } from "../../../context"
import type { FoundRun, RunSample } from "./index"

const MAX_ENTRIES = 8192
const terminal = new Set(["COMPLETED", "FAILED", "ABORTED"])
type Entry = { stamp: string; sample: RunSample }
const caches = new WeakMap<AppContext["analysisPreview"], Map<string, Entry>>()

/** Reuse settled, error-free list rows. A live heartbeat can expire without any file changing. */
export async function databaseSummary(ctx: AppContext, found: FoundRun): Promise<RunSample> {
  const worker = ctx.analysisPreview
  const cache = caches.get(worker) ?? new Map<string, Entry>()
  caches.set(worker, cache)
  const stamp = JSON.stringify([found.run, found.mtime, found.revision, found.records])
  const cached = cache.get(found.dir)
  if (cached?.stamp === stamp) return cached.sample
  cache.delete(found.dir)
  const sample = await worker.experimentRun({ ...found, summaryOnly: true })
  if (
    terminal.has(sample.status) &&
    !sample.warnings?.length &&
    stamp.length + JSON.stringify(sample).length <= 4096
  ) {
    if (cache.size >= MAX_ENTRIES) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(found.dir, { stamp, sample })
  }
  return sample
}
