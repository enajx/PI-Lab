import { realpath } from "node:fs/promises"
import { basename, join, posix, relative, sep } from "node:path"
import { worktrees } from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import { z } from "zod"
import type { ExperimentPanel, ExperimentRun } from "../../../../shared/experimentPanel"
import { isActiveStatus, isEndedStatus } from "../../../../shared/experimentView"
import type { AppContext } from "../../context"
import { resolveInsideDir } from "../../files/files"
import { publicProcedure } from "../../trpc"
import { guessResultsFolder, realPathInside, statOrNull } from "../analysis/analysis"
import { readStructureFile, structureFilePath } from "../analysis/structure"
import { experiment, experimentIndex, readExperimentFile } from "./indexFile"
import { type FoundRun, findRuns, readRunSummary } from "./records"
import { DATABASE } from "./records/discovery"
import { databaseSummary } from "./records/summaryCache"
import { remoteExperiments, trackerDefaults } from "./remote"
import { requireExperimentProject } from "./setup"

/** How long the files of an active run can stay unchanged before an ended index status counts more. */
const QUIET_MS = 3_600_000

const key = z.string().min(1)
const experimentInput = z.object({
  projectId: key,
  relPath: key,
  defaultResultsFolder: key,
  id: key.optional(),
  allRuns: z.boolean().optional(),
  includeArchived: z.boolean().optional(),
})

/** Reuse Analysis defaults. Only fall back to a conventional folder for unconfigured projects. */
async function sources(ctx: AppContext, input: z.infer<typeof experimentInput>) {
  const project = requireExperimentProject(ctx, input.projectId)
  const root = project.repoPath
  const own = project.metadata
  const archived = new Set(own?.archivedExperiments)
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
  // The path that Analysis lists, which can be a link.
  const listedFolder = posix.join(resultsFolder, ".").replace(/\/$/, "")
  if (info)
    resultsFolder = await realPathInside(root, resolveInsideDir(root, resultsFolder), resultsFolder)
  // Where the results really are, so the other checks can refuse every link below it.
  const resultsDir = info ? await realpath(join(root, resultsFolder)) : join(root, resultsFolder)
  const ids = [...index.keys()]
  const [local, remote] = await Promise.all([
    info ? findRuns(join(root, resultsFolder), structure, ids) : [],
    tracker
      ? remoteExperiments(
          root,
          resultsFolder,
          [...index.values()].filter(
            (row) => !archived.has(row.id) && (!input.id || row.id === input.id),
          ),
        )
      : new Map<string, never>(),
  ])
  const groups = new Map<string, Map<string, FoundRun>>()
  function add(found: FoundRun) {
    if (input.id && input.id !== found.experiment) return
    const runs = groups.get(found.experiment) ?? new Map<string, FoundRun>()
    const previous = runs.get(found.run)
    if (
      !previous ||
      previous.mtime < found.mtime ||
      (found.observedAt != null &&
        found.records.includes("pi-lab-run.json") &&
        !previous.records.includes("pi-lab-run.json"))
    )
      runs.set(
        found.run,
        previous && found.observedAt != null ? { ...found, localDir: previous.dir } : found,
      )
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
    // A worktree can link the same private results, which are already listed.
    if (info && (await realpath(folder)) === resultsDir) continue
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
        if (run.experiment === id) {
          // A user can fetch only a video or a log. Such directories have no record files.
          const inResults = relative(state.resultsDir, run.dir)
          const path = join(root, resultsFolder, inResults)
          const localDir =
            info &&
            (await statOrNull(path))?.isDirectory() &&
            (await realpath(path)) === join(resultsDir, inResults)
              ? path
              : undefined
          add({ ...run, observedAt: state.fetchedAt, localDir })
        }
  }
  if (!input.includeArchived && !input.id) for (const id of archived) index.delete(id)
  return { root, index, groups, warnings, resultsFolder, listedFolder }
}

/** The project folder with the experiment's results, when it is in this checkout. */
async function experimentFolder(
  root: string,
  resultsFolder: string,
  id: string,
  runs: Iterable<FoundRun>,
): Promise<string | undefined> {
  const named = join(resultsFolder, id)
  if (!relative(resultsFolder, named).startsWith("..")) {
    if ((await statOrNull(join(root, named)))?.isDirectory()) return named.replaceAll(sep, "/")
  }
  for (const found of runs) {
    const rel = relative(root, found.localDir ?? found.dir)
    if (!rel.startsWith(resultsFolder + sep)) continue
    const parts = rel.split(sep)
    const end = parts.lastIndexOf(basename(id))
    return (end < 0 ? parts : parts.slice(0, end + 1)).join("/")
  }
  return undefined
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

export async function readPanel(
  ctx: AppContext,
  input: z.infer<typeof experimentInput>,
): Promise<ExperimentPanel> {
  const { root, index, groups, warnings, resultsFolder, listedFolder } = await sources(ctx, input)
  const experiments = [...index.values()].filter((item) => !input.id || input.id === item.id)
  for (const item of experiments) {
    const runs = groups.get(item.id)
    const folder = await experimentFolder(root, resultsFolder, item.id, runs?.values() ?? [])
    item.folder = folder && listedFolder + folder.slice(resultsFolder.length)
    if (!runs) continue
    for (const found of runs.values()) {
      if (!input.id) {
        const run = summary(found)
        const meta = found.records.some((name) => DATABASE.test(name))
          ? await databaseSummary(ctx, found)
          : await readRunSummary(found)
        run.status = meta.status
        run.startedAt = meta.startedAt
        run.duration = meta.duration
        run.step = meta.step
        run.totalSteps = meta.totalSteps
        run.server = meta.server
        for (const warning of meta.warnings ?? []) warnings.push(`${found.run}: ${warning}`)
        item.runs.push(run)
        continue
      }
      const run = await ctx.analysisPreview.experimentRun(found)
      for (const warning of run.warnings ?? []) warnings.push(`${found.run}: ${warning}`)
      item.runs.push(run)
    }
    item.runs.sort((a, b) => (b.startedAt ?? b.mtime) - (a.startedAt ?? a.mtime))
    const latest = item.runs[0]
    // A run that was stopped without a heartbeat can say RUNNING forever.
    const abandoned =
      latest &&
      isActiveStatus(latest.status) &&
      isEndedStatus(item.status) &&
      Date.now() - latest.mtime > QUIET_MS
    if (latest?.status && !abandoned && !item.observedStatus) {
      item.observedStatus = latest.status
      item.observedSource = "Latest run"
    }
    if (!input.allRuns) for (const run of item.runs.slice(1)) run.metrics = []
  }
  return { experiments, resultsFolder, warnings: [...new Set(warnings)] }
}
export const panelProcedures = {
  panel: publicProcedure.input(experimentInput).query(({ ctx, input }) => readPanel(ctx, input)),
}
