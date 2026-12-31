import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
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

test("experiment overview finds the reports, the description and the newest start of an experiment", async () => {
  const h = await createHarness()
  onTestFinished(() => h.dispose())
  const folder = join(h.repoDir, "results", "trial")
  const write = async (path: string, text: string) => {
    await mkdir(join(folder, path, ".."), { recursive: true })
    await writeFile(join(folder, path), text)
  }
  await writeFile(
    join(h.repoDir, "EXPERIMENTS.md"),
    "|id|title|description|status|\n|---|---|---|---|\n|trial|One trial|Compares seeds|COMPLETED|\n|bare|No runs||PLANNED|\n",
  )
  await write("seed1/run.json", JSON.stringify({ startedAt: "2026-01-05T05:43:00Z" }))
  await write("seed2/run.json", JSON.stringify({ startedAt: "2026-01-06T05:43:00Z" }))
  await write("report.html", "<p>report</p>")
  await write("seed1/report-seed.html", "<p>report</p>")
  await write("seed1/figure.html", "<p>figure</p>")
  await write(".cache/report.html", "<p>hidden</p>")
  await h.caller.projects.open({ path: h.repoDir })
  const { rows } = await h.caller.science.experiments.overview({
    relPath: "EXPERIMENTS.md",
    defaultResultsFolder: "results",
  })
  expect(rows).toContainEqual(
    expect.objectContaining({
      id: "trial",
      description: "Compares seeds",
      started: Date.parse("2026-01-06T05:43:00Z"),
      reports: ["results/trial/report.html", "results/trial/seed1/report-seed.html"],
    }),
  )
  expect(rows).toContainEqual(expect.objectContaining({ id: "bare", started: null, reports: [] }))
})

test("an experiment's folder keeps the path that Analysis lists when the results folder is a link", async () => {
  const h = await createHarness()
  onTestFinished(() => h.dispose())
  const run = join(h.repoDir, "data/out/trial/seed")
  await mkdir(run, { recursive: true })
  await writeFile(join(run, "run.json"), JSON.stringify({ status: "COMPLETED" }))
  await writeFile(join(run, "report.html"), "<p>report</p>")
  await symlink("data/out", join(h.repoDir, "results"))
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  for (const defaultResultsFolder of ["results", "results/", "./results"]) {
    const { rows } = await h.caller.science.experiments.overview({
      relPath: "EXPERIMENTS.md",
      defaultResultsFolder,
    })
    expect(rows).toMatchObject([
      { id: "trial", folder: "results/trial", reports: ["results/trial/seed/report.html"] },
    ])
    const listing = await h.caller.science.analysis.listFiles({ projectId, defaultResultsFolder })
    const files = listing.groups.flatMap((group) => group.files.map((file) => file.relPath))
    expect(files).toContain("results/trial/seed/run.json")
  }
})

test("one flag per experiment is kept with the project and survives Edit project", async () => {
  const h = await createHarness()
  onTestFinished(() => h.dispose())
  const defaults = { relPath: "EXPERIMENTS.md", defaultResultsFolder: "results" }
  await writeFile(
    join(h.repoDir, defaults.relPath),
    "|id|status|\n|---|---|\n|one|PLANNED|\n|two|PLANNED|\n",
  )
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  const api = h.caller.science.experiments
  const flags = async () => {
    const { rows } = await api.overview(defaults)
    return Object.fromEntries(rows.map((row) => [row.id, row.flag]))
  }
  await api.setExperimentFlag({ projectId, id: "one", flag: "star" })
  await api.setExperimentFlag({ projectId, id: "one", flag: "question" })
  await api.setExperimentFlag({ projectId, id: "two", flag: "exclamation" })
  await h.caller.projects.setMetadata({ id: projectId, metadata: { venue: "Conference" } })
  expect(await flags()).toEqual({ one: "question", two: "exclamation" })
  await api.setExperimentFlag({ projectId, id: "one", flag: null })
  expect(await flags()).toEqual({ one: null, two: "exclamation" })
})
