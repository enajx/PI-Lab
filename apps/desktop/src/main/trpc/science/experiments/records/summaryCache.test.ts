import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import Database from "better-sqlite3"
import { expect, onTestFinished, test, vi } from "vitest"
import { createHarness } from "../../../testHarness"
import { findRuns } from "./index"
import { databaseSummary } from "./summaryCache"

test("database summaries reuse only final states and notice WAL writes and new records", async () => {
  const h = await createHarness()
  const run = join(h.repoDir, "trial", "one")
  await mkdir(run, { recursive: true })
  const db = new Database(join(run, "run.db"))
  onTestFinished(async () => {
    db.close()
    await h.dispose()
  })
  db.pragma("journal_mode=WAL")
  db.exec("CREATE TABLE run(status); INSERT INTO run VALUES('completed')")
  const worker = vi.fn(h.context.analysisPreview.experimentRun)
  const ctx = {
    ...h.context,
    analysisPreview: { ...h.context.analysisPreview, experimentRun: worker },
  }
  const query = async () => {
    const [found] = await findRuns(h.repoDir, "auto", ["trial"])
    if (!found) throw new Error("Missing run")
    return databaseSummary(ctx, found)
  }
  expect((await query()).status).toBe("COMPLETED")
  expect((await query()).status).toBe("COMPLETED")
  expect(worker).toHaveBeenCalledTimes(1)
  db.exec("UPDATE run SET status='running'")
  expect((await query()).status).toBe("RUNNING")
  expect((await query()).status).toBe("RUNNING")
  expect(worker).toHaveBeenCalledTimes(3)
  db.exec("UPDATE run SET status='failed'")
  expect((await query()).status).toBe("FAILED")
  expect((await query()).status).toBe("FAILED")
  expect(worker).toHaveBeenCalledTimes(4)
  await writeFile(
    join(run, "run.json"),
    JSON.stringify({ status: "RUNNING", heartbeat: Date.now() - 300000 }),
  )
  expect((await query()).status).toBe("STALLED")
  expect((await query()).status).toBe("STALLED")
  expect(worker).toHaveBeenCalledTimes(6)
})
