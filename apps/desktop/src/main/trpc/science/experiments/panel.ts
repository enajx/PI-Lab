import { join } from "node:path"
import { worktrees } from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import type { ExperimentPanel, ExperimentRun } from "../../../../shared/experimentPanel"
import type { AppContext } from "../../context"
import { resolveInsideDir } from "../../files/files"
import { publicProcedure } from "../../trpc"
import { guessResultsFolder, realPathInside, statOrNull } from "../analysis/analysis"
import { readStructureFile, structureFilePath } from "../analysis/structure"
import { experiment, experimentIndex, readExperimentFile } from "./indexFile"
import { inspectRun } from "./inspect"
import { type FoundRun, findRuns, readRunSummary } from "./records"
import { remoteExperiments, trackerDefaults } from "./remote"
import { requireExperimentProject } from "./setup"

const key = z.string().min(1)
const query = z.object({
  projectId: key,
  relPath: key,
  defaultResultsFolder: key,
  id: key.optional(),
})

/** Reuse Analysis defaults. Only fall back to a conventional folder for unconfigured projects. */
async function sources(ctx: AppContext, input: z.infer<typeof query>) {
  const project = requireExperimentProject(ctx, input.projectId)
  const root = project.repoPath
  const own = project.metadata
  const warnings: string[] = []
  const [markdown, settings, tracker] = await Promise.all([
    readExperimentFile(root, own?.experimentRunsFile ?? input.relPath),
    readStructureFile(structureFilePath(ctx.userDataDir)),
    trackerDefaults(root).catch((error: Error) => {
      warnings.push(`Tracker configuration: ${error.message}`)
      return null
    }),
  ])
  const index = experimentIndex(markdown ?? "")
  if (markdown?.trim() && !index.size)
    warnings.push("No experiment table with ID and Status columns found.")
  const structure = settings.projects[root] || tracker?.structure || settings.defaultValue
  const override = own?.resultsFolder || tracker?.resultsFolder
  let resultsFolder = override || input.defaultResultsFolder
  let info = await statOrNull(resolveInsideDir(root, resultsFolder))
  if (!info && !override) {
    const guess = await guessResultsFolder(root)
    if (guess) {
      resultsFolder = guess
      info = await statOrNull(join(root, guess))
    }
  }
  if (info && !info.isDirectory()) throw new Error("The results path must be a directory.")
  if (info)
    resultsFolder = await realPathInside(root, resolveInsideDir(root, resultsFolder), resultsFolder)
  const ids = [...index.keys()]
  const [local, remote] = await Promise.all([
    info ? findRuns(join(root, resultsFolder), structure, ids) : [],
    tracker
      ? remoteExperiments(
          root,
          resultsFolder,
          [...index.values()].filter((row) => !input.id || row.id === input.id),
        )
      : new Map<string, never>(),
  ])
  const groups = new Map<string, Map<string, FoundRun>>()
  function add(found: FoundRun) {
    if (input.id && input.id !== found.experiment) return
    const runs = groups.get(found.experiment) ?? new Map<string, FoundRun>()
    const previous = runs.get(found.run)
    if (!previous || previous.mtime < found.mtime) runs.set(found.run, found)
    groups.set(found.experiment, runs)
    if (!index.has(found.experiment))
      index.set(found.experiment, experiment(found.experiment, new Map()))
  }
  for (const run of local) add(run)
  // Agents can exit before copying worktree results back to the main checkout.
  const checkouts = ctx.db
    .select({ path: worktrees.path, branch: worktrees.branch })
    .from(worktrees)
    .where(eq(worktrees.projectId, project.id))
    .all()
  for (const checkout of checkouts) {
    const folder = resolveInsideDir(checkout.path, resultsFolder)
    if (!(await statOrNull(folder))?.isDirectory()) continue
    await realPathInside(checkout.path, folder, resultsFolder)
    for (const found of await findRuns(folder, structure, ids)) {
      if (!found.records.includes("pi-lab-run.json")) continue
      const run = groups.get(found.experiment)?.has(found.run)
        ? `${found.run} (${checkout.branch})`
        : found.run
      add({ ...found, run })
    }
  }
  for (const [id, state] of remote) {
    if (state.warning) warnings.push(`${id}: ${state.warning}`)
    const item = index.get(id)
    if (item && state.status) {
      item.observedStatus = state.status
      item.observedSource = "Scheduler"
    }
    if (state.resultsDir)
      for (const run of await findRuns(state.resultsDir, "auto", [id]))
        if (run.experiment === id) add({ ...run, observedAt: state.fetchedAt })
  }
  return { root, index, groups, warnings, resultsFolder }
}

/** Avoid opening every metric file when only the list is visible. */
function summary(found: FoundRun): ExperimentRun {
  return {
    name: found.run,
    mtime: found.mtime,
    status: "",
    server: "",
    startedAt: null,
    finishedAt: null,
    duration: null,
    phases: [],
    metrics: [],
    result: "",
    branch: "",
    commit: "",
    command: "",
    code: "",
  }
}

/** The detail tab loads series through the Analysis worker. */
async function loadRun(ctx: AppContext, found: FoundRun) {
  return ctx.analysisPreview.experimentRun(found)
}

export const panelProcedures = {
  panel: publicProcedure.input(query).query(async ({ ctx, input }): Promise<ExperimentPanel> => {
    const { index, groups, warnings, resultsFolder } = await sources(ctx, input)
    const experiments = [...index.values()].filter((item) => !input.id || input.id === item.id)
    for (const item of experiments) {
      const runs = groups.get(item.id)
      if (!runs) continue
      for (const found of runs.values()) {
        if (!input.id) {
          const run = summary(found)
          const meta = await readRunSummary(found)
          run.status = meta.status
          run.startedAt = meta.startedAt
          for (const warning of meta.warnings ?? []) warnings.push(`${found.run}: ${warning}`)
          item.runs.push(run)
          continue
        }
        const run = await loadRun(ctx, found)
        for (const warning of run.warnings ?? []) warnings.push(`${found.run}: ${warning}`)
        item.runs.push(run)
      }
      item.runs.sort((a, b) => (b.startedAt ?? b.mtime) - (a.startedAt ?? a.mtime))
      const latest = item.runs[0]
      if (latest?.status && !item.observedStatus) {
        item.observedStatus = latest.status
        item.observedSource = "Latest run"
      }
      for (const run of item.runs.slice(1)) run.metrics = []
    }
    return { experiments, resultsFolder, warnings: [...new Set(warnings)] }
  }),
  inspect: publicProcedure
    .input(query.extend({ id: key, run: z.string(), kind: z.enum(["Logs", "Code", "Diff"]) }))
    .query(async ({ ctx, input }) => {
      const { root, index, groups } = await sources(ctx, input)
      const item = index.get(input.id)
      const found = groups.get(input.id)?.get(input.run)
      if (!item || (!found && input.run))
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Experiment or run no longer available.",
        })
      return inspectRun(
        root,
        item,
        found ? await loadRun(ctx, found) : undefined,
        found?.dir ?? null,
        input.kind,
      )
    }),
}
