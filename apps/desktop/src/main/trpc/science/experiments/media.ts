import { execFile } from "node:child_process"
import { lstat, opendir, realpath } from "node:fs/promises"
import { hostname } from "node:os"
import { join, relative } from "node:path"
import { promisify } from "node:util"
import { z } from "zod"
import { type GpuSnapshot, parseGpus } from "../../../lib/ssh-config/sshExec"
import type { AppContext } from "../../context"
import { publicProcedure } from "../../trpc"
import { analysisMedia } from "../analysis/mediaGrants"
import { experimentInput, sources } from "./panel"
import { remoteLocation, sshArgs } from "./remote"

const selection = experimentInput.extend({ id: z.string().min(1), run: z.string().min(1) })
const video = /\.(?:mp4|m4v|mov|webm|mkv|ogv|avi)$/i
const image = /\.(?:png|jpe?g|webp|avif|gif)$/i
type MediaFile = { name: string; video: boolean; mtime: number }
const maxFiles = 500
const maxEntries = 10000

/** Resolve run IDs through the experiment index. Never accept a directory from the client. */
async function selected(ctx: AppContext, input: z.infer<typeof selection>) {
  const { root, resultsFolder, resultsDir, index, groups } = await sources(ctx, input)
  const item = index.get(input.id)
  const found = groups.get(input.id)?.get(input.run)
  if (!found || !item) throw new Error("Experiment run no longer available.")
  return { root, resultsFolder, resultsDir, item, found }
}

/** List images and video inside the run without following links or listing hidden files. */
async function listMedia(dir: string) {
  const files: MediaFile[] = []
  let remaining = maxEntries
  async function visit(folder: string, depth: number): Promise<void> {
    const entries = await opendir(join(dir, folder))
    for await (const entry of entries) {
      if (--remaining < 0 || files.length >= maxFiles) return
      if (entry.name.startsWith(".")) continue
      const name = folder ? `${folder}/${entry.name}` : entry.name
      if (entry.isDirectory() && depth < 8) await visit(name, depth + 1)
      if (!entry.isFile() || !(image.test(name) || video.test(name))) continue
      const info = await lstat(join(dir, name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null
        throw error
      })
      if (info?.isFile()) files.push({ name, video: video.test(name), mtime: info.mtimeMs })
    }
  }
  await visit("", 0)
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  return { files, truncated: remaining <= 0 || files.length >= maxFiles }
}

const execute = promisify(execFile)
const gpuArgs = [
  "--query-gpu=index,name,utilization.gpu,memory.used,memory.total",
  "--format=csv,noheader,nounits",
]
type Point = { at: number; gpus: GpuSnapshot[] }
// Only while the system view is open. A GPU sample belongs to the machine, not just this process.
const histories = new Map<string, Point[]>()

/** Query NVIDIA devices only on the local machine or an explicitly configured SSH host. */
async function sample(ssh: string | null, job: string | null): Promise<GpuSnapshot[]> {
  const query = ["nvidia-smi", ...gpuArgs]
  if (job !== null) {
    if (!/^\d+$/.test(job)) throw new Error("Invalid Slurm job number.")
    query.unshift("srun", `--jobid=${job}`, "--overlap", "-N1", "-n1")
  }
  const { stdout } = await execute(
    ssh ? "ssh" : "nvidia-smi",
    ssh ? [...sshArgs, ssh, query.join(" ")] : gpuArgs,
    { timeout: 12000, maxBuffer: 65536 },
  ).catch((error: NodeJS.ErrnoException & { stderr?: string }) => {
    if (
      (!ssh && error.code === "ENOENT") ||
      /nvidia-smi: (command )?not found|No devices were found/i.test(error.stderr ?? "")
    )
      return { stdout: "" }
    throw new Error(
      ssh
        ? "Could not read GPU usage on the configured machine."
        : "Could not read GPU usage with nvidia-smi.",
    )
  })
  return parseGpus(stdout)
}

export const mediaProcedures = {
  media: publicProcedure.input(selection).query(async ({ ctx, input }) => {
    const { found } = await selected(ctx, input)
    return listMedia(found.localDir ?? found.dir)
  }),
  openRunMedia: publicProcedure
    .input(selection.extend({ name: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { root, resultsFolder, resultsDir, found } = await selected(ctx, input)
      const shown = found.localDir ?? found.dir
      const inResults = relative(join(root, resultsFolder), shown)
      // The results folder itself can be a link. Nothing below it can.
      const dir = inResults.startsWith("..") ? shown : join(resultsDir, inResults)
      const parts = input.name.split("/")
      if (
        parts.length > 9 ||
        parts.some((part) => !part || part.startsWith(".") || part.includes("\\")) ||
        !(image.test(input.name) || video.test(input.name))
      )
        throw new Error("Invalid run media path.")
      const path = join(dir, ...parts)
      if ((await realpath(path)) !== path || !(await lstat(path)).isFile())
        throw new Error("Only regular media files inside the run can be opened.")
      return { url: analysisMedia.grant(path) }
    }),
  runGpus: publicProcedure.input(selection).query(async ({ ctx, input }) => {
    const { root, resultsFolder, item, found } = await selected(ctx, input)
    const summary = await ctx.analysisPreview.experimentRun({ ...found, summaryOnly: true })
    const status =
      item.observedSource === "Scheduler" && item.observedStatus !== "RUNNING"
        ? item.observedStatus
        : summary.status || item.status
    const key = JSON.stringify([root, item.id, input.run, item.server, summary.startedAt])
    const samples = histories.get(key) ?? []
    if (status !== "RUNNING") return { active: false, samples }
    const machine = (item.server || summary.server).trim().toLowerCase()
    const local =
      (!machine && found.observedAt === undefined) ||
      machine === "local" ||
      machine.includes("(local)") ||
      machine === hostname().toLowerCase() ||
      machine === hostname().split(".")[0]?.toLowerCase()
    // Only use a configured host named in the index. Copied run metadata cannot authorise SSH.
    const remote = local || !item.server ? null : await remoteLocation(root, resultsFolder, item)
    const ssh = remote?.host.ssh ?? null
    const slurm = remote?.host.scheduler === "slurm"
    if ((!local && !ssh) || (slurm && (!remote?.job || item.observedStatus !== "RUNNING")))
      return { active: false, samples }
    if ((samples.at(-1)?.at ?? 0) + 15000 <= Date.now()) {
      const gpus = await sample(ssh, slurm ? (remote?.job ?? null) : null)
      if (gpus.length) {
        samples.push({ at: Date.now(), gpus })
        if (samples.length > 120) samples.shift()
        histories.set(key, samples)
        if (histories.size > 100) histories.delete(histories.keys().next().value ?? "")
      }
    }
    return { active: true, samples }
  }),
}
