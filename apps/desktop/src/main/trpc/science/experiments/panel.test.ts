import { mkdir, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { worktrees } from "@pi-lab/local-db"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness
let input: { projectId: string; relPath: string; defaultResultsFolder: string }
beforeEach(async () => {
  h = await createHarness()
  const project = await h.caller.projects.open({ path: h.repoDir })
  input = { projectId: project.id, relPath: "EXPERIMENTS.md", defaultResultsFolder: "results" }
})
afterEach(async () => {
  await h.dispose()
})

test("experiment panel joins run history to the index and keeps planned experiments", async () => {
  await writeFile(
    join(h.repoDir, input.relPath),
    `| ID | Status | Parent | Description | Date | Parent branch | Run command |
|---|---|---|---|---|---|---|
| trial | RUNNING | a, b | loss | 2026-01-01 | main | python train.py |
| later | PLANNED | | | | | |

\`\`\`
| id | status |
|---|---|
| ignored | RUNNING |
\`\`\``,
  )
  for (const run of ["new", "old"]) {
    const dir = join(h.repoDir, "results/trial", run)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "metrics.csv"), "step,loss\n1,2\n")
    await writeFile(
      join(dir, "run.json"),
      JSON.stringify({
        startedAt: run === "new" ? "2026-01-02T00:00:00Z" : "2026-01-01T00:00:00Z",
        status: run === "new" ? "RUNNING" : "FAILED",
      }),
    )
  }
  const api = h.caller.science.experiments
  expect((await api.panel(input)).experiments.map((e) => e.id)).toEqual(["trial", "later"])
  const detail = await api.panel({ ...input, id: "trial" })
  expect(detail.experiments).toMatchObject([
    {
      id: "trial",
      status: "RUNNING",
      parents: ["a", "b"],
      description: "loss",
      created: "2026-01-01",
      parentBranch: "main",
      command: "python train.py",
      runs: [
        { name: "new", metrics: [{ name: "loss", values: [2] }] },
        { name: "old", status: "FAILED" },
      ],
    },
  ])
  await expect(
    api.inspect({ ...input, id: "trial", run: "../outside", kind: "Logs" }),
  ).rejects.toThrow(/run/i)
})

test("experiment panel refuses linked results outside the project", async () => {
  await symlink("..", join(h.repoDir, "results"))
  await expect(h.caller.science.experiments.panel(input)).rejects.toThrow(/inside/)
})

test("experiment panel keeps unlisted and finished runs visible after an agent stops updating the file", async () => {
  const file = join(h.repoDir, input.relPath)
  const table = "|id|status|\n|---|---|\n|trial|RUNNING|\n"
  await writeFile(file, table)
  for (const id of ["trial", "unlisted"]) {
    const dir = join(h.repoDir, "results", id, "run1")
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "pi-lab-run.json"), JSON.stringify({ status: "COMPLETED" }))
  }
  const api = h.caller.science.experiments
  expect(await api.panel(input)).toMatchObject({
    experiments: [
      { id: "trial", status: "RUNNING", observedStatus: "COMPLETED" },
      { id: "unlisted", status: "", observedStatus: "COMPLETED" },
    ],
    warnings: [],
  })
  await writeFile(file, table.replace("RUNNING", "COMPLETED"))
  expect((await api.panel(input)).experiments[0]).toMatchObject({
    status: "COMPLETED",
    observedStatus: "COMPLETED",
  })
})

test("experiment panel finds worktree wrapper runs and uses start time even when an older run writes last", async () => {
  const checkout = join(h.dataDir, "checkout")
  h.db
    .insert(worktrees)
    .values({ projectId: input.projectId, path: checkout, branch: "other" })
    .run()
  for (const [name, status, start] of [
    ["new", "COMPLETED", "2026-02-01"],
    ["old", "FAILED", "2026-01-01"],
  ] as const) {
    const dir = join(checkout, "results/trial", name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "pi-lab-run.json"), JSON.stringify({ status, startedAt: start }))
    await writeFile(join(dir, "pi-lab.log"), name)
  }
  const api = h.caller.science.experiments
  for (const params of [input, { ...input, id: "trial" }]) {
    expect((await api.panel(params)).experiments[0]).toMatchObject({
      id: "trial",
      observedStatus: "COMPLETED",
      runs: [{ name: "new" }, { name: "old" }],
    })
  }
  expect(await api.inspect({ ...input, id: "trial", run: "new", kind: "Logs" })).toContain("new")
})

test("comparison returns each run's curves and Analysis paths without changing the compact view", async () => {
  for (const [name, value] of [
    ["one", 2],
    ["two", 4],
  ] as const) {
    const dir = join(h.repoDir, "results/trial", name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "metrics.csv"), `step,loss\n0,${value}\n`)
  }
  const query = { ...input, id: "trial" }
  const api = h.caller.science.experiments
  const runs = (await api.panel({ ...query, allRuns: true })).experiments[0]?.runs ?? []
  expect(runs.map((r) => r.metrics[0]?.values[0]).sort()).toEqual([2, 4])
  for (const run of runs) expect(run.files).toEqual([`results/trial/${run.name}/metrics.csv`])
  expect((await api.panel(query)).experiments[0]?.runs[1]?.metrics).toEqual([])
})
test("editing a project preserves the experiments index", async () => {
  await writeFile(
    join(h.repoDir, "my-index.md"),
    "| id | status |\n| --- | --- |\n| task | FAILED |\n",
  )
  const api = h.caller.science.experiments
  await api.saveSetup({
    projectId: input.projectId,
    runsFile: "my-index.md",
    resultsFolder: null,
    structure: null,
  })
  await h.caller.projects.setMetadata({ id: input.projectId, metadata: null })
  expect((await api.panel(input)).experiments[0]?.status).toBe("FAILED")
})

test("experiment panel keeps distinct runs with the same name and discovers root records", async () => {
  for (const group of ["a", "b"]) {
    const dir = join(h.repoDir, "results", group, "trial", "sample")
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "loss.csv"), "step,loss\n1,1\n")
  }
  await writeFile(join(h.repoDir, "results/metrics.csv"), "step,loss\n1,3\n")
  await writeFile(
    join(h.repoDir, input.relPath),
    "| id | status |\n| --- | --- |\n| trial | COMPLETED |",
  )
  const api = h.caller.science.experiments
  const data = await api.panel(input)
  expect(data.experiments.find((e) => e.id === "trial")?.runs).toHaveLength(2)
  expect((await api.panel({ ...input, id: "results" })).experiments[0]?.runs[0]?.files).toEqual([
    "results/metrics.csv",
  ])
})
