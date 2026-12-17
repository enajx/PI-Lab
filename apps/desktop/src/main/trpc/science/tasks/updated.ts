import { realpath, stat } from "node:fs/promises"
import { basename, dirname } from "node:path"
import { runGit } from "../../../git/runGit"
import type { ScienceTask } from "./model"

/**
 * The "updated" time of each task: the newest git blame time among the lines of
 * the task's own block (its line and its details, not its sub-tasks). Lines not
 * committed yet use the file's modification time. The TODO file may be a symbolic
 * link into another repo, so git runs on the real file.
 */

/** Blame time (ms) of each line of one file revision; index 0 is line 1. */
const blameCache = new Map<string, { revision: string; times: number[] | null }>()

const ZERO_COMMIT = /^0+$/

/**
 * Time in ms of every line of the file at `realPath`, from `git blame --porcelain`,
 * or null when git cannot blame it (not a repo, not tracked, no git).
 */
async function blameLineTimes(realPath: string): Promise<number[] | null> {
  const { stdout, stderr } = await runGit(
    dirname(realPath),
    ["blame", "--porcelain", "--", basename(realPath)],
    { allowFailure: true },
  )
  if (stderr.trim() && !stdout) return null
  if (!stdout) return []
  const mtime = (await stat(realPath)).mtimeMs
  const commitTimes = new Map<string, number>()
  const times: number[] = []
  let sha = ""
  let finalLine = 0
  for (const line of stdout.split("\n")) {
    if (line.startsWith("\t")) {
      const time = ZERO_COMMIT.test(sha) ? mtime : commitTimes.get(sha)
      if (time === undefined) return null
      times[finalLine - 1] = time
      continue
    }
    const header = /^([0-9a-f]{40}) \d+ (\d+)/.exec(line)
    if (header) {
      sha = header[1] ?? ""
      finalLine = Number(header[2])
      continue
    }
    const author = /^author-time (\d+)$/.exec(line)
    if (author) commitTimes.set(sha, Number(author[1]) * 1000)
  }
  return times
}

/** Blame times for one file revision, from the cache when the revision is unchanged. */
async function cachedBlame(realPath: string, revision: string): Promise<number[] | null> {
  const kept = blameCache.get(realPath)
  if (kept && kept.revision === revision) return kept.times
  const times = await blameLineTimes(realPath)
  blameCache.set(realPath, { revision, times })
  return times
}

/**
 * The updated time (epoch ms) of each task, by task key; null when git cannot
 * blame the file. `content` is the file text that `revision` was computed from.
 */
export async function taskUpdatedTimes(
  filePath: string,
  content: string,
  revision: string,
  tasks: ScienceTask[],
): Promise<Map<string, number | null>> {
  const result = new Map<string, number | null>()
  const times = await cachedBlame(await realpath(filePath), revision)
  for (const task of tasks) {
    if (!times) {
      result.set(task.key, null)
      continue
    }
    const { start, end, line } = task.source
    const lastLine = line + content.slice(start, Math.max(start, end - 1)).split("\n").length - 1
    let newest: number | null = null
    for (let n = line; n <= lastLine; n++) {
      const time = times[n - 1]
      if (time !== undefined && (newest === null || time > newest)) newest = time
    }
    result.set(task.key, newest)
  }
  return result
}
