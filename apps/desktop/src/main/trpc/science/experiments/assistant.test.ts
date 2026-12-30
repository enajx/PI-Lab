import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { BUILTIN_AGENTS } from "@pi-lab/shared"
import { afterEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness
afterEach(async () => {
  await h.dispose()
})

test.each([
  "codex",
  "claude-code",
])("experiment assistant uses scoped data, verifies figures and rejects invented runs with a stubbed %s", async (agentId) => {
  const calls: { args: string[]; cwd: string }[] = []
  let reply: unknown = {
    answer: "Second has lower loss",
    metric: "loss",
    stat: "last",
    chart: "line",
    order: "asc",
  }
  h = await createHarness(BUILTIN_AGENTS, {
    runNonInteractiveProcess: async ({ args, cwd }) => {
      calls.push({ args, cwd })
      return {
        completion: Promise.resolve({
          code: 0,
          signal: null,
          error: null,
          stderr: "",
          stdout: JSON.stringify(reply),
        }),
      }
    },
  })
  await h.caller.settings.updateAgents({
    defaultAgentId: agentId,
    launchDefaults: { [agentId]: { permissionMode: "full" } },
  })
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  const input = {
    projectId,
    relPath: "EXPERIMENTS.md",
    defaultResultsFolder: "results",
    id: "test",
    question: "Plot loss from best to worst",
    history: [],
  }
  for (const [dir, value] of [
    ["test/first", 3],
    ["test/second", 1],
    ["other/unrelated", 7],
  ] as const) {
    const path = join(h.repoDir, "results", dir)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, "metrics.csv"), `step,loss\n1,5\n2,${value}\n`)
    await writeFile(
      join(path, "config.json"),
      JSON.stringify({ api_key: "secret", password: 1234567 }),
    )
    await writeFile(join(path, "run.json"), JSON.stringify({ command: "train.py --token hidden" }))
  }
  const api = h.caller.science.experiments
  const result = await api.askExperiment(input)
  expect(result).toMatchObject({
    answer: "Second has lower loss",
    chart: "line",
    metric: "loss",
    evidence: [
      { name: "second", value: 1, values: [5, 1] },
      { name: "first", value: 3, values: [5, 3] },
    ],
  })
  expect(calls[0]?.cwd).not.toBe(h.repoDir)
  expect(calls[0]?.args).toEqual(
    expect.arrayContaining(
      agentId === "codex"
        ? ["--sandbox", "read-only"]
        : ["--safe-mode", "--tools", "Read,Glob,Grep"],
    ),
  )
  const prompt = calls[0]?.args.at(-1)
  expect(prompt).toContain(input.question)
  expect(prompt).toContain('"last":3')
  expect(prompt).not.toMatch(/unrelated|secret|1234567|--token/)
  reply = { answer: "First increased", runs: ["unrelated"], metric: "loss" }
  await expect(api.askExperiment(input)).rejects.toThrow(/run/i)
  reply = { answer: "No", metric: "not-measured", chart: "bar" }
  await expect(api.askExperiment(input)).rejects.toThrow(/metric/i)
  reply = { answer: "Okay", sql: "DROP TABLE x" }
  await expect(api.askExperiment(input)).rejects.toThrow(/invalid/i)
  await expect(api.askExperiment({ ...input, id: "missing" })).rejects.toThrow(/experiment/i)
  expect(calls).toHaveLength(4)
})

test("experiment assistant identifies a latest NaN and ranks it last in either direction (stubbed agent)", async () => {
  let prompt = ""
  let order = "asc"
  h = await createHarness(BUILTIN_AGENTS, {
    runNonInteractiveProcess: async ({ args }) => {
      prompt = args.at(-1) ?? ""
      return {
        completion: Promise.resolve({
          code: 0,
          signal: null,
          error: null,
          stderr: "",
          stdout: JSON.stringify({ answer: "Final loss", metric: "loss", order, chart: "line" }),
        }),
      }
    },
  })
  await h.caller.settings.updateAgents({ defaultAgentId: "codex" })
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  const input = {
    projectId,
    relPath: "EXPERIMENTS.md",
    defaultResultsFolder: "results",
    id: "test",
    question: "Rank the runs by final loss",
    history: [],
  }
  for (const [name, values] of [
    ["missing", "1,0.1\n2,NaN"],
    ["measured", "1,0.7\n2,0.5"],
  ] as const) {
    const path = join(h.repoDir, "results/test", name)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, "metrics.csv"), `step,loss\n${values}\n`)
  }
  for (order of ["asc", "desc"]) {
    const result = await h.caller.science.experiments.askExperiment(input)
    expect(result.evidence).toMatchObject([
      { name: "measured", value: 0.5 },
      { name: "missing", value: null, hasNaN: true, values: [0.1] },
    ])
    expect(prompt).toContain('"last":null')
    expect(prompt).toContain('"hasNaN":true')
  }
})
