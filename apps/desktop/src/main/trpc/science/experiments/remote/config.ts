import { readFile, realpath } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { basename, dirname, isAbsolute, join } from "node:path"
import { load } from "js-yaml"
import { z } from "zod"
import { machineParts } from "../../../../../shared/experimentView"
import { trackerConfigPath } from "../../../../desktop/experimentTracker"
import { readHosts } from "./hosts"

const host = z.object({
  ssh: z.string().nullable().optional(),
  home: z.string().nullable().optional(),
  scheduler: z.enum(["slurm", "tmux"]),
})
const defaults = z.object({
  results_folder: z.string().nullish(),
  structure: z.string().nullish(),
})
const config = defaults.extend({
  projects_root: z.string().optional(),
  projects: z
    .array(z.object({ name: z.string().optional(), root: z.string(), repo: z.string().optional() }))
    .optional(),
  exclude: z.array(z.string()).optional(),
  project_settings: z.record(z.string(), defaults).optional(),
  hosts: z.record(z.string(), host).optional(),
  poll_seconds: z.number().positive().optional(),
})

export type Host = z.infer<typeof host> & { repo?: string; scratch?: string }

/** Never interpret a relative tracker root against the app's working directory. */
export function homePath(path: string): string {
  if (path.startsWith("~/")) return join(homedir(), path.slice(2))
  if (!isAbsolute(path)) throw Error("Use an absolute tracker path or a path starting with ~/")
  return path
}

/** Skip missing tracker projects, as the standalone tracker does. */
function canonical(path: string): Promise<string | null> {
  return realpath(homePath(path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null
    throw error
  })
}

/** Only the user's tracker configuration can opt a project and its hosts into SSH. */
async function externalProject(repoPath: string) {
  const yaml = await readFile(trackerConfigPath(), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (yaml === null) return null
  const settings = config.parse(load(yaml) ?? {})
  const root = await realpath(repoPath)
  let name = basename(root)
  let repo = name
  let manual = false
  for (const project of settings.projects ?? []) {
    if ((await canonical(project.root)) !== root) continue
    repo = project.repo ?? basename(project.root)
    name = project.name ?? basename(project.root)
    manual = true
    break
  }
  if (
    !manual &&
    (!settings.projects_root ||
      settings.exclude?.includes(name) ||
      settings.projects?.some((p) => (p.name ?? basename(p.root)) === name) ||
      (await canonical(settings.projects_root)) !== dirname(root) ||
      ![root, `${root}-private`]
        .map((folder) => join(folder, "EXPERIMENTS.md"))
        .includes((await canonical(join(root, "EXPERIMENTS.md"))) ?? ""))
  )
    return null
  const saved = settings.project_settings?.[name]
  return {
    repo,
    root,
    hosts: settings.hosts ?? {},
    pollMs: Math.max(1, settings.poll_seconds ?? 120) * 1000,
    resultsFolder: saved?.results_folder ?? settings.results_folder ?? "",
    structure: saved?.structure ?? settings.structure ?? "",
  }
}

/** Explicit PI Lab hosts take precedence over external tracker settings. */
export async function trackerProject(repoPath: string) {
  const saved = await readHosts(repoPath)
  if (saved === null) return externalProject(repoPath)
  if (!saved.length) return null
  const root = await realpath(repoPath)
  const hosts: Record<string, Host> = Object.fromEntries(
    saved.map(({ name, ...host }) => [name, host]),
  )
  return { repo: basename(root), root, hosts, pollMs: 120_000, resultsFolder: "", structure: "" }
}

/** Use tracker defaults only if PI Lab has no project override. */
export async function trackerDefaults(
  repoPath: string,
): Promise<{ resultsFolder: string; structure: string } | null> {
  const project = await trackerProject(repoPath)
  return project && { resultsFolder: project.resultsFolder, structure: project.structure }
}

/** The first configured machine wins. Job ids belong to that machine alone. */
export function hostFor(server: string, hosts: Record<string, Host>) {
  const local = hostname().split(".")[0]?.toLowerCase()
  for (const { text } of machineParts(server)) {
    const machine = text.split(/[\s(]/)[0]?.toLowerCase()
    if (!machine || machine === "local" || machine === local || /\blocal\b/i.test(text)) return null
    const entry = Object.entries(hosts).find(([key]) => key.toLowerCase() === machine)
    if (entry) return { host: entry[1], job: text.match(/\bjob\s+(\d+)\b/i)?.[1] ?? null }
  }
  return null
}
