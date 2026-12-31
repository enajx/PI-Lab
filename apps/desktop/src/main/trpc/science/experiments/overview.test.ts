import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, onTestFinished, test } from "vitest"
import { createHarness } from "../../testHarness"

test("experiment overview keeps identical IDs separate and archives without changing project files", async () => {
  const h = await createHarness()
  onTestFinished(() => h.dispose())
  const api = h.caller.science.experiments
  const defaults = { relPath: "EXPERIMENTS.md", defaultResultsFolder: "results" }
  const markdown = "|id|title|status|\n|---|---|---|\n|trial|One trial|RUNNING|\n"
  const file = join(h.repoDir, defaults.relPath)
  await writeFile(file, markdown)
  const first = await h.caller.projects.open({ path: h.repoDir })
  const other = join(h.dataDir, "second")
  const run = join(other, "results", "trial", "seed")
  await mkdir(run, { recursive: true })
  await writeFile(join(run, "run.json"), JSON.stringify({ status: "MANUAL" }))
  await writeFile(
    join(other, defaults.relPath),
    "|id|server|status|command|\n|---|---|---|---|\n|trial|Local Codex and worker-1|COMPLETED|train.py|\n",
  )
  const second = await h.caller.projects.open({ path: other })
  const before = await api.overview(defaults)
  expect(before.rows).toHaveLength(2)
  expect(before.rows).toContainEqual(
    expect.objectContaining({ projectId: first.id, id: "trial", status: "RUNNING", runs: 0 }),
  )
  expect(before.rows).toContainEqual(
    expect.objectContaining({
      projectId: second.id,
      id: "trial",
      status: "COMPLETED",
      machine: "worker-1",
      command: "train.py",
      folder: "results/trial",
      runs: 1,
    }),
  )
  const target = { projectId: first.id, id: "trial" }
  await api.setExperimentArchived({ ...target, archived: true })
  await h.caller.projects.setMetadata({ id: first.id, metadata: { venue: "Conference" } })
  const after = await api.overview(defaults)
  expect(after.rows.find((r) => r.projectId === first.id)?.archived).toBe(true)
  expect(after.rows.find((r) => r.projectId === second.id)?.archived).toBe(false)
  expect((await api.panel({ ...defaults, projectId: first.id })).experiments).toHaveLength(0)
  expect(await readFile(file, "utf8")).toBe(markdown)
  await api.setExperimentArchived({ ...target, archived: false })
  await h.caller.projects.setArchived({ id: second.id, archived: true })
  expect((await api.overview(defaults)).rows).toMatchObject([
    { projectId: first.id, archived: false },
  ])
})
