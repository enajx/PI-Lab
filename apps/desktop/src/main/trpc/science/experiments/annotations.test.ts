import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness
let input: { projectId: string; relPath: string; defaultResultsFolder: string; id: string }
let results: string
beforeEach(async () => {
  h = await createHarness()
  const project = await h.caller.projects.open({ path: h.repoDir })
  input = {
    projectId: project.id,
    relPath: "EXPERIMENTS.md",
    defaultResultsFolder: "outputs",
    id: "trial",
  }
  results = join(h.repoDir, input.defaultResultsFolder)
  for (const id of ["trial", "other"]) {
    for (const run of ["run1", "run2"]) {
      const dir = join(results, id, run)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, "metrics.csv"), "step,loss\n1,0.1\n")
    }
  }
})
afterEach(async () => {
  await h.dispose()
})

test("run annotations stay with results, preserve sibling runs and are removable", async () => {
  const api = h.caller.science.experiments
  expect(await api.annotations(input)).toEqual([])
  expect(await readdir(results)).not.toContain(".pi-lab")
  const first = { run: "run1", tags: ["baseline"], note: "First test\nFollow up" }
  const second = { run: "run2", tags: ["rerun"], note: "" }
  await api.saveAnnotation({ ...input, ...first, tags: [" baseline ", "baseline"] })
  await api.saveAnnotation({ ...input, ...second })
  expect(await api.annotations(input)).toEqual([first, second])
  expect(await api.annotations({ ...input, id: "other" })).toEqual([])
  const folder = join(results, ".pi-lab")
  const [name] = await readdir(folder)
  expect(JSON.parse(await readFile(join(folder, name ?? ""), "utf8"))).toMatchObject({
    experiment: "trial",
    runs: [first, second],
  })
  await api.saveAnnotation({ ...input, run: "run1", tags: [], note: "" })
  expect(await api.annotations(input)).toEqual([second])
  await expect(api.saveAnnotation({ ...input, ...first, run: "nonexistent" })).rejects.toThrow()
})

test("run annotations refuse linked storage outside the results folder", async () => {
  const other = join(h.dataDir, "other")
  await mkdir(other)
  expect(await h.caller.science.experiments.annotations(input)).toEqual([])
  await symlink(other, join(results, ".pi-lab"))
  await expect(
    h.caller.science.experiments.saveAnnotation({ ...input, run: "run1", tags: [], note: "text" }),
  ).rejects.toThrow()
  expect(await readdir(other)).toEqual([])
})
