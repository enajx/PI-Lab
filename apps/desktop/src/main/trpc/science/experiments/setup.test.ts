import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { BUILTIN_AGENTS } from "@pi-lab/shared"
import { afterEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness
afterEach(async () => {
  await h?.dispose()
})

const defaults = { runsFile: null, resultsFolder: null, structure: null }
const setup = {
  runsFile: "notes.md",
  resultsFolder: "output",
  structure: "{experiment}/runs/{run}",
}

test.each([
  "claude-code",
  "codex",
])("experiment discovery with a stubbed %s is read-only until confirmed, then shares Analysis settings", async (agentId) => {
  // The agent never picks the structure: Analysis shows Folders until the user changes it.
  const proposal = {
    runsFile: setup.runsFile,
    resultsFolder: setup.resultsFolder,
    details: "CSV files record loss by step.",
  }
  const calls: string[][] = []
  h = await createHarness(BUILTIN_AGENTS, {
    runNonInteractiveProcess: async ({ args }) => {
      calls.push(args)
      return {
        completion: Promise.resolve({
          code: 0,
          signal: null,
          error: null,
          stderr: "",
          stdout: JSON.stringify({ ...proposal, structure: "auto" }),
        }),
      }
    },
  })
  await h.caller.settings.updateAgents({
    defaultAgentId: agentId,
    launchDefaults: { [agentId]: { permissionMode: "full" } },
  })
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  await writeFile(join(h.repoDir, "notes.md"), "# Experiments")
  await mkdir(join(h.repoDir, "output"))
  const { experiments, analysis } = h.caller.science
  expect(await experiments.discoverSetup({ projectId })).toEqual(proposal)
  expect(calls[0]).toEqual(
    expect.arrayContaining(
      agentId === "codex"
        ? ["--sandbox", "read-only"]
        : ["--safe-mode", "--tools", "Read,Glob,Grep"],
    ),
  )
  expect(calls[0]?.join(" ")).not.toMatch(/dangerously/)
  expect(await experiments.setup({ projectId })).toEqual(defaults)
  await experiments.saveSetup({ projectId, ...setup })
  expect(await experiments.setup({ projectId })).toEqual(setup)
  expect((await analysis.getStructure({ projectId })).projectValue).toBe(setup.structure)
  expect(
    (await analysis.listFiles({ projectId, defaultResultsFolder: "results" })).resultsFolder,
  ).toBe("output")
  await experiments.saveSetup({ projectId, ...defaults })
  expect(await experiments.setup({ projectId })).toEqual(defaults)
})

test("experiment setup refuses outside paths, symlinks and invalid structures before saving", async () => {
  h = await createHarness()
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  const api = h.caller.science.experiments
  await symlink(h.dataDir, join(h.repoDir, "results"))
  for (const bad of [
    { resultsFolder: "results" },
    { runsFile: "../a.md" },
    { structure: "made-up" },
  ]) {
    await expect(api.saveSetup({ projectId, ...defaults, ...bad })).rejects.toThrow()
  }
  await expect(api.createTemplate({ projectId })).rejects.toThrow()
  await expect(readFile(join(h.repoDir, "EXPERIMENTS.md"))).rejects.toMatchObject({
    code: "ENOENT",
  })
  expect(await api.setup({ projectId })).toEqual(defaults)
})

test("experiment starter creates a planned row and a metrics header once, preserving user data", async () => {
  h = await createHarness()
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  const api = h.caller.science.experiments
  await api.createTemplate({ projectId })
  const md = join(h.repoDir, "EXPERIMENTS.md")
  expect(await readFile(md, "utf8")).toContain("| baseline |")
  expect(await readFile(md, "utf8")).toContain("| PLANNED |")
  const metrics = join(h.repoDir, "results/baseline/run1/metrics.csv")
  expect(await readFile(metrics, "utf8")).toBe("step,loss\n")
  expect(await api.setup({ projectId })).toEqual({
    runsFile: "EXPERIMENTS.md",
    resultsFolder: "results",
    structure: null,
  })
  expect((await h.caller.science.analysis.getStructure({ projectId })).defaultValue).toBe("folders")
  expect(
    (await api.panel({ projectId, relPath: "EXPERIMENTS.md", defaultResultsFolder: "results" }))
      .experiments,
  ).toMatchObject([{ id: "baseline", folder: "results/baseline", runs: [{ name: "run1" }] }])
  await writeFile(md, "user notes")
  await expect(api.createTemplate({ projectId })).rejects.toThrow()
  expect(await readFile(md, "utf8")).toBe("user notes")
})

test("project wrapper can be enabled alongside a template and exposes optional tracking guidance", async () => {
  h = await createHarness()
  h.context.bundledSkillsDir = join(import.meta.dirname, "../../../../../resources/skills")
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  const api = h.caller.science.experiments
  await api.createTemplate({ projectId, experimentWrapper: true })
  expect(await api.setup({ projectId })).toMatchObject({
    experimentWrapper: true,
    enhancementSkillPath: join(
      h.context.bundledSkillsDir,
      "enhance-experiment-tracking",
      "SKILL.md",
    ),
  })
})
