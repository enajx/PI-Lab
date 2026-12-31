import { execFileSync } from "node:child_process"
import { mkdir, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { worktrees } from "@pi-lab/local-db"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { projectRootOf } from "../../files/privateRepo"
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
  vi.unstubAllEnvs()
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

test("results linked from the private repo are listed", async () => {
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
    { id: "trial", folder: "results/trial", runs: [{ name: "seed1" }] },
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

test("results are found when the private folder has another name or is linked higher up", async () => {
  for (const folder of ["runs-2026", "data/results"]) {
    await mkdir(join(own, folder, "trial/seed1"), { recursive: true })
    await writeFile(join(own, folder, "trial/seed1/metrics.csv"), "step,loss\n1,2\n")
  }
  await symlink(join(own, "runs-2026"), join(h.repoDir, "results"))
  await symlink(join(own, "data"), join(h.repoDir, "data"))
  for (const defaultResultsFolder of ["results", "data/results"]) {
    const panel = await h.caller.science.experiments.panel({ ...input, defaultResultsFolder })
    expect(panel.experiments).toMatchObject([
      { id: "trial", folder: `${defaultResultsFolder}/trial`, runs: [{ name: "seed1" }] },
    ])
  }
})

test("a worktree uses the private repo of its main checkout, and a copied pointer does not", async () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: h.repoDir })
  await writeFile(join(own, "md/paper.pdf"), "%PDF-1.4")
  const real = await realpath(h.repoDir)
  const tree = join(real, ".worktrees/x")
  git("worktree", "add", "-b", "x", tree)
  const linked = join(real, "../", `${basename(real)}-private/md/paper.pdf`)
  expect(projectRootOf(tree, linked)).toBe(`${real}-private`)
  const fake = join(await realpath(h.dataDir), "fake")
  await mkdir(fake)
  await writeFile(join(fake, ".git"), await readFile(join(tree, ".git")))
  expect(projectRootOf(fake, linked)).toBeNull()
})

test("an ID that cannot be a folder does not hide the other experiments", async () => {
  await mkdir(join(h.repoDir, "results"))
  await writeFile(join(h.repoDir, "results/note"), "text")
  await writeFile(
    join(h.repoDir, "EXPERIMENTS.md"),
    `|id|status|\n|---|---|\n|trial|RUNNING|\n|note/a|PLANNED|\n|${"x".repeat(300)}|PLANNED|\n`,
  )
  expect((await h.caller.science.experiments.panel(input)).experiments).toHaveLength(3)
})

test("an old run record without a heartbeat does not hide that the experiment ended", async () => {
  const run = join(h.repoDir, "results/trial/seed1")
  await mkdir(run, { recursive: true })
  const record = join(run, "pi-lab-run.json")
  await writeFile(record, JSON.stringify({ status: "RUNNING" }))
  await writeFile(join(h.repoDir, "EXPERIMENTS.md"), "|id|status|\n|---|---|\n|trial|FAILED|\n")
  const query = { relPath: "EXPERIMENTS.md", defaultResultsFolder: "results" }
  const status = async () =>
    (await h.caller.science.experiments.overview(query)).rows.map((row) => row.status)
  expect(await status()).toEqual(["RUNNING"])
  const old = new Date(Date.now() - 2 * 3_600_000)
  await utimes(record, old, old)
  expect(await status()).toEqual(["FAILED"])
})
