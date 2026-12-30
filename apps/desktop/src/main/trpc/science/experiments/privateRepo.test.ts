import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { worktrees } from "@pi-lab/local-db"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness
let input: { projectId: string; relPath: string; defaultResultsFolder: string }
let own: string
beforeEach(async () => {
  h = await createHarness()
  const project = await h.caller.projects.open({ path: h.repoDir })
  input = { projectId: project.id, relPath: "EXPERIMENTS.md", defaultResultsFolder: "results" }
  own = `${h.repoDir}-private`
  await mkdir(join(own, "md"), { recursive: true })
})
afterEach(async () => {
  await h.dispose()
})
const table = "|id|status|\n|---|---|\n|trial|RUNNING|\n"

test("experiments listed in the linked private repo show in the project and in all experiments", async () => {
  await writeFile(join(own, "EXPERIMENTS.md"), table)
  await symlink(join(own, "EXPERIMENTS.md"), join(h.repoDir, "EXPERIMENTS.md"))
  const api = h.caller.science.experiments
  expect((await api.panel(input)).experiments).toMatchObject([{ id: "trial" }])
  const all = await api.overview({ relPath: "EXPERIMENTS.md", defaultResultsFolder: "results" })
  expect(all).toMatchObject({ rows: [{ id: "trial" }], warnings: [] })
  await api.saveSetup({
    projectId: input.projectId,
    runsFile: "EXPERIMENTS.md",
    resultsFolder: null,
    structure: null,
  })
  expect((await api.panel(input)).experiments).toHaveLength(1)
})

test("results linked from the private repo are listed and keep their notes there", async () => {
  await mkdir(join(own, "results/trial/seed1"), { recursive: true })
  await writeFile(join(own, "results/trial/seed1/metrics.csv"), "step,loss\n1,2\n")
  await symlink(join(own, "results"), join(h.repoDir, "results"))
  // A worktree of the project has the same link.
  const checkout = join(h.dataDir, "checkout")
  await mkdir(checkout)
  await symlink(join(own, "results"), join(checkout, "results"))
  h.db
    .insert(worktrees)
    .values({ projectId: input.projectId, path: checkout, branch: "other" })
    .run()
  const api = h.caller.science
  const detail = await api.experiments.panel({ ...input, id: "trial" })
  expect(detail.experiments).toMatchObject([
    { id: "trial", runs: [{ name: "seed1", files: ["results/trial/seed1/metrics.csv"] }] },
  ])
  await api.experiments.saveAnnotation({
    ...input,
    id: "trial",
    run: "seed1",
    tags: [],
    note: "Kept",
  })
  expect(await api.experiments.annotations({ ...input, id: "trial" })).toMatchObject([
    { note: "Kept" },
  ])
  const listing = await api.analysis.listFiles({
    projectId: input.projectId,
    defaultResultsFolder: "results",
  })
  expect(listing.groups.flatMap((g) => g.files.map((f) => f.relPath))).toContain(
    "results/trial/seed1/metrics.csv",
  )
})

test("files outside the project and its private repo are still refused", async () => {
  const other = join(h.dataDir, "elsewhere")
  await mkdir(other)
  await writeFile(join(other, "EXPERIMENTS.md"), table)
  await symlink(join(other, "EXPERIMENTS.md"), join(h.repoDir, "EXPERIMENTS.md"))
  await expect(h.caller.science.experiments.panel(input)).rejects.toThrow(/outside the project/)
  // A name that only starts the same is another folder.
  await mkdir(`${own}-copy`)
  await writeFile(join(`${own}-copy`, "secret.pdf"), "%PDF")
  await symlink(join(`${own}-copy`, "secret.pdf"), join(h.repoDir, "secret.pdf"))
  const workspace = await h.caller.workspaces.ensureMain({ projectId: input.projectId })
  await expect(
    h.caller.files.revealTarget({ workspaceId: workspace.id, relPath: "secret.pdf" }),
  ).rejects.toThrow(/outside/)
})

test("PDFs and Reveal in Finder follow a folder linked from the private repo", async () => {
  await writeFile(join(own, "md/paper.pdf"), "%PDF-1.4")
  await symlink(join(own, "md"), join(h.repoDir, "md"))
  const workspace = await h.caller.workspaces.ensureMain({ projectId: input.projectId })
  const file = { workspaceId: workspace.id, relPath: "md/paper.pdf" }
  expect(await h.caller.files.revealTarget(file)).toBe(join(own, "md/paper.pdf"))
  expect(JSON.stringify(await h.caller.pdf.read(file))).toContain(
    (await readFile(join(own, "md/paper.pdf"))).toString("base64"),
  )
})
