import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { link, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"
import { z } from "zod"
import type { AppContext } from "../../context"
import { publicProcedure } from "../../trpc"
import { statOrNull } from "../analysis/analysis"
import { experimentInput, sources } from "./panel"
import { fetchLocation, sshArgs } from "./remote"

const key = experimentInput.extend({ id: z.string().min(1) })
const execute = promisify(execFile)
const maxFiles = 100_000

/** File names in the dry run are relative to one experiment. Exclude hidden and escaped names. */
function safe(path: string): boolean {
  return (
    !path.includes("\\") &&
    !path.includes("\uFFFD") &&
    !path
      .split("/")
      .some(
        (part) =>
          !part || part.startsWith(".") || Array.from(part).some((c) => c.charCodeAt(0) < 32),
      )
  )
}

/** Never traverse a linked directory. Creating one parent at a time also catches dangling links. */
async function directory(root: string, path: string, create: boolean): Promise<boolean> {
  let dir = root
  for (const segment of path.split("/")) {
    dir = join(dir, segment)
    if (create)
      await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error
      })
    const info = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    })
    if (!info) return false
    if (!info.isDirectory()) throw Error("Expected a results directory without links.")
  }
  return true
}

/** Get the source from the configured project and experiment, never an arbitrary host from the UI. */
async function plan(ctx: AppContext, input: z.infer<typeof key>) {
  const { root, index, resultsFolder, resultsDir } = await sources(ctx, input)
  const item = index.get(input.id)
  if (!item || !safe(resultsFolder) || !safe(input.id))
    throw Error("Choose a valid remote experiment.")
  const location = await fetchLocation(root, resultsFolder, item)
  if (!location) throw Error("Configure a matching remote host in Experiment settings.")
  const destination = `${resultsFolder}/${item.id}`
  const { src, senderArgs } = location
  const sourceKey = createHash("sha256")
    .update(JSON.stringify([src, senderArgs, root, destination]))
    .digest("hex")
  const empty = await mkdtemp(join(tmpdir(), "experiment-preview-"))
  const files: { path: string; bytes: number }[] = []
  let skipped = 0
  try {
    const { stdout } = await execute(
      "rsync",
      [
        "-nr8",
        "-e",
        ["ssh", ...sshArgs].join(" "),
        ...senderArgs,
        "--exclude=.*",
        "--out-format=%i|%l|%n",
        src,
        `${empty}/`,
      ],
      { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 },
    )
    const dirs = new Map<string, boolean>()
    for (const line of stdout.split("\n")) {
      const row = /^[<>]f[^|]*\|(\d+)\|(.+)$/.exec(line)
      if (!row) continue
      const path = row[2]
      if (!path || !safe(path)) throw Error("Remote file name cannot be previewed safely.")
      const local = `${item.id}/${path}`
      const parent = dirname(local)
      const exists = dirs.get(parent) ?? (await directory(resultsDir, parent, false))
      dirs.set(parent, exists)
      if (
        exists &&
        (await lstat(join(resultsDir, local)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null
          throw error
        }))
      ) {
        skipped++
        continue
      }
      if (files.length >= maxFiles) throw Error("Too many files to preview this experiment.")
      files.push({ path, bytes: Number(row[1]) })
    }
  } finally {
    await rm(empty, { recursive: true, force: true })
  }
  return {
    root,
    resultsFolder,
    resultsDir,
    src,
    senderArgs,
    preview: { destination, sourceKey, files, skipped },
  }
}

export const fetchProcedures = {
  fetchPreview: publicProcedure
    .input(key)
    .mutation(async ({ ctx, input }) => (await plan(ctx, input)).preview),
  fetchFiles: publicProcedure
    .input(
      key.extend({
        sourceKey: z.string().min(1),
        files: z.array(z.string().min(1)).min(1).max(maxFiles),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { root, resultsFolder, resultsDir, src, senderArgs, preview } = await plan(ctx, input)
      const available = new Set(preview.files.map((file) => file.path))
      const selected = [...new Set(input.files)]
      if (input.sourceKey !== preview.sourceKey || selected.some((path) => !available.has(path))) {
        throw Error("The selection or destination changed. Refresh the preview before fetching.")
      }
      // Stage on the project's filesystem. Hard links publish whole files exclusively,
      // so a concurrent local write cannot be overwritten even after the preview.
      const staging = await mkdtemp(join(root, ".pi-lab-fetch-"))
      const list = join(staging, "selected")
      const received = join(staging, "received")
      try {
        await mkdir(received)
        await writeFile(list, `${selected.join("\0")}\0`, { flag: "wx" })
        await execute(
          "rsync",
          [
            "-t",
            "-e",
            ["ssh", ...sshArgs].join(" "),
            ...senderArgs,
            "--from0",
            `--files-from=${list}`,
            src,
            `${received}/`,
          ],
          { timeout: 1_800_000 },
        )
        if (!(await statOrNull(resultsDir))) await directory(root, resultsFolder, true)
        let bytes = 0
        for (const path of selected) {
          const staged = join(received, path)
          const info = await lstat(staged)
          if (!info.isFile() || (await realpath(staged)) !== staged)
            throw Error("Expected a regular result file.")
          const local = `${input.id}/${path}`
          await directory(resultsDir, dirname(local), true)
          await link(staged, join(resultsDir, local))
          bytes += info.size
        }
        return { copied: selected.length, bytes }
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    }),
}
