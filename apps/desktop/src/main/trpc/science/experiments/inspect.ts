import { execFile } from "node:child_process"
import { constants } from "node:fs"
import { lstat, open, opendir } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { promisify } from "node:util"
import type { ExperimentItem, ExperimentRun } from "../../../../shared/experimentPanel"
import { redactUrlCredentials } from "../../../git/runGit"

const exec = promisify(execFile)
const LIMIT = 256 * 1024

/** Read only the displayed bytes. Refuse links, devices and pipes. */
async function preview(path: string, limit: number, tail: boolean): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error("Expected a regular file.")
    const offset = tail ? Math.max(0, stat.size - limit) : 0
    const buffer = Buffer.alloc(Math.min(limit, stat.size))
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
    const text = buffer.toString("utf8", 0, bytesRead)
    if (text.includes("\0")) return "Binary file. No text preview."
    if (stat.size <= limit) return text
    return tail ? `[Earlier output omitted]\n${text}` : `${text}\n[Preview truncated]`
  } finally {
    await file.close()
  }
}

/** Include job logs alongside the metrics and in the run's logs folder. */
async function logTails(dir: string): Promise<string> {
  const names: string[] = []
  for (const folder of ["", "logs"]) {
    const path = join(dir, folder)
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    })
    if (!info?.isDirectory()) break
    const files = await opendir(path)
    for await (const entry of files) {
      if (entry.isFile() && !entry.name.startsWith(".") && /\.(log|out|err)$/i.test(entry.name))
        names.push(join(folder, entry.name))
    }
  }
  if (!names.length) return "No log files found for this run."
  names.sort(
    (a, b) => Number(b === "pi-lab.log") - Number(a === "pi-lab.log") || a.localeCompare(b),
  )
  const shown = names.slice(0, 8)
  const logs = await Promise.all(
    shown.map(
      async (name) =>
        `${name}\n${await preview(join(dir, name), Math.floor(LIMIT / shown.length), true)}`,
    ),
  )
  if (shown.length < names.length)
    logs.push(`Showing ${shown.length} of ${names.length} log files.`)
  return logs.join("\n\n")
}

/** Read only local Git objects. Bound both output and time for large patches. */
async function gitPreview(repoPath: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", ["--git-dir=.git", "-c", "core.fsmonitor=false", ...args], {
    cwd: repoPath,
    timeout: 10000,
    maxBuffer: LIMIT,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
  }).catch((error: NodeJS.ErrnoException & { stdout: string; stderr: string }) => {
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      return { stdout: `${error.stdout}\n[Preview truncated]` }
    throw new Error(redactUrlCredentials(error.stderr?.trim() || error.message))
  })
  return stdout.includes("\0") ? "Binary file. No text preview." : stdout
}

/** Prefer the recorded code. Only show working files when the run lacks a commit. */
async function source(repoPath: string, code: string, commit: string): Promise<string> {
  if (!code) return "No code path recorded for this run."
  const parts = code.replace(/^\.\//, "").split("/")
  if (
    isAbsolute(code) ||
    code.includes("\\") ||
    parts.some((part) => !part || part.startsWith("."))
  )
    throw new Error("Expected a project-relative code path without hidden files.")
  if (commit)
    return `${code} at ${commit}\n\n${await gitPreview(repoPath, ["cat-file", "blob", `${commit}:${parts.join("/")}`])}`
  let path = repoPath
  for (const part of parts) {
    path = join(path, part)
    if ((await lstat(path)).isSymbolicLink()) throw new Error("Code previews cannot follow links.")
  }
  return `${code} (working copy, no commit recorded)\n\n${await preview(path, LIMIT, false)}`
}

/** Inspect the selected run without executing its command or Git diff helpers. */
export async function inspectRun(
  repoPath: string,
  item: ExperimentItem,
  run: ExperimentRun | undefined,
  runDir: string | null,
  kind: "Logs" | "Code" | "Diff",
): Promise<string> {
  if (kind === "Logs") return runDir ? logTails(runDir) : "No log folder found for this run."
  const commit = run?.commit || item.commit
  if (commit && !/^[a-f0-9]{4,64}$/i.test(commit)) throw new Error("Expected a Git commit hash.")
  if (kind === "Code") return source(repoPath, run?.code || item.code, commit)
  if (runDir && (await lstat(runDir)).isDirectory()) {
    const patch = await preview(join(runDir, "pi-lab-changes.diff"), LIMIT, false).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null
        throw error
      },
    )
    if (patch)
      return `Tracked source changes at launch${commit ? ` against ${commit}` : ""}\n\n${patch}`
  }
  if (!commit) return "No commit recorded for this run."
  const flags = ["--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=all"]
  const parent = item.parentBranch
  if (parent && (!/^[\w][\w./-]*$/.test(parent) || parent.includes("..")))
    throw new Error("Invalid parent branch.")
  const args = parent
    ? ["diff", ...flags, `refs/heads/${parent}...${commit}`, "--"]
    : ["show", "--format=", "--first-parent", ...flags, commit, "--"]
  return (await gitPreview(repoPath, args)) || "No changes found."
}
