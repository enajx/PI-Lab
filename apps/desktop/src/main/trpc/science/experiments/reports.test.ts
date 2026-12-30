import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness
let input: { projectId: string; defaultResultsFolder: string; relPath: string; id: string }
let results: string
beforeEach(async () => {
  h = await createHarness()
  const project = await h.caller.projects.open({ path: h.repoDir })
  input = {
    projectId: project.id,
    defaultResultsFolder: "measurements",
    relPath: "EXPERIMENTS.md",
    id: "trial",
  }
  results = join(h.repoDir, input.defaultResultsFolder)
  await mkdir(join(results, "trial"), { recursive: true })
})
afterEach(async () => {
  await h.dispose()
})

const report = {
  id: "compare",
  title: "Measured loss",
  experiments: ["trial", "baseline"],
  figures: [{ kind: "curve" as const, metric: "loss", title: "Loss", text: "", width: 2 as const }],
}
test("portable experiment reports save and reopen cross-experiment layouts without touching run files", async () => {
  const api = h.caller.science.experiments
  expect(await api.listReports(input)).toEqual([])
  expect(await readdir(results)).toEqual(["trial"])
  await api.saveReport({ ...input, report })
  const filename = join(results, ".pi-lab", "report-compare.json")
  expect(JSON.parse(await readFile(filename, "utf8"))).toEqual(report)
  expect(await api.listReports(input)).toEqual([report])
  const revised = { ...report, title: "Revised", experiments: ["trial"] }
  await api.saveReport({ ...input, report: revised })
  expect(await api.listReports(input)).toEqual([revised])
  await api.deleteReport({ ...input, reportId: report.id })
  expect(await api.listReports(input)).toEqual([])
})

test("portable experiment reports import HTML manifest and JSON without executing scripts or overwriting the source", async () => {
  const api = h.caller.science.experiments
  const source = "measurements/trial/report.html"
  const html = `<script>throw Error("not executable")</script><script id='data' type="application/json">${JSON.stringify({ figures: [{ title: "Loss", metric: "loss" }, { title: "Not supported" }] })}</script>`
  await writeFile(join(h.repoDir, source), html)
  await mkdir(join(h.repoDir, "reports"))
  await writeFile(join(h.repoDir, "reports/comparison.json"), JSON.stringify(report))
  expect(await api.reportSources(input)).toEqual([source, "reports/comparison.json"])
  const fromHtml = await api.importReport({ ...input, source })
  expect(fromHtml.report).toMatchObject({
    experiments: ["trial"],
    figures: [{ kind: "curve", metric: "loss", title: "Loss" }],
  })
  expect(fromHtml.warnings).toHaveLength(1)
  for (const json of ["reports/comparison.json", JSON.stringify(report)]) {
    const fromJson = await api.importReport({ ...input, source: json })
    expect(fromJson.report.id).not.toBe(report.id)
    expect({ ...fromJson.report, id: report.id }).toEqual(report)
  }
  expect(await api.listReports(input)).toEqual([])
  expect(await readFile(join(h.repoDir, source), "utf8")).toBe(html)
})

test("portable experiment reports reject linked storage and imports outside visible report folders", async () => {
  const api = h.caller.science.experiments
  await symlink(h.dataDir, join(results, ".pi-lab"))
  await expect(api.saveReport({ ...input, report })).rejects.toThrow(/link/i)
  await expect(api.deleteReport({ ...input, reportId: "../bad" })).rejects.toThrow()
  await writeFile(join(h.dataDir, "private.json"), JSON.stringify(report))
  await symlink(join(h.dataDir, "private.json"), join(results, "trial", "report.json"))
  for (const source of [
    "../private.json",
    "measurements/trial/report.json",
    ".env",
    "other.json",
  ]) {
    await expect(api.importReport({ ...input, source })).rejects.toThrow()
  }
  await expect(api.saveReport({ ...input, report: { ...report, id: "../bad" } })).rejects.toThrow()
  expect(await readdir(h.dataDir)).not.toContain("report-compare.json")
})

test("portable experiment reports keep notes and their empty metric when importing JSON", async () => {
  const api = h.caller.science.experiments
  const note = {
    title: "Interpretation",
    text: "Loss flattened",
    metric: "",
    kind: "note",
    width: 3,
  }
  const data = await api.importReport({
    ...input,
    source: JSON.stringify({ ...report, figures: [note] }),
  })
  expect(data.report.figures).toEqual([note])
})

test("portable experiment reports can be saved before a remote run is fetched locally", async () => {
  const api = h.caller.science.experiments
  const remote = { ...input, defaultResultsFolder: "results" }
  const folder = join(h.repoDir, "results")
  // The fallback detector should not mistake the existing test directory for this project's results.
  await mkdir(join(h.repoDir, "outputs"))
  await mkdir(join(h.repoDir, "runs"))
  expect(await api.listReports(remote)).toEqual([])
  expect(await readdir(h.repoDir)).not.toContain("results")
  await api.saveReport({ ...remote, report })
  expect(JSON.parse(await readFile(join(folder, ".pi-lab/report-compare.json"), "utf8"))).toEqual(
    report,
  )
})
