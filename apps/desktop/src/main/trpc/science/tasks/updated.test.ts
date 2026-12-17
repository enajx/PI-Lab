import { execFile } from "node:child_process"
import { mkdtemp, rm, stat, symlink, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { afterEach, expect, test } from "vitest"
import type { ScienceTask } from "./model"
import { taskUpdatedTimes } from "./updated"

/** Task "updated" times from git blame in real, synthetic temp repos. */
const execFileAsync = promisify(execFile)
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-lab-updated-"))
  roots.push(root)
  return root
}

async function initRepo(): Promise<string> {
  const root = await tempDir()
  await execFileAsync("git", ["init", "-q", "-b", "main", root])
  return root
}

/** Write `file` in `root` and commit it with author date `date`. */
async function commit(root: string, file: string, text: string, date: string) {
  await writeFile(join(root, file), text)
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
  await execFileAsync("git", ["-C", root, "add", file], { env })
  await execFileAsync(
    "git",
    [
      "-C",
      root,
      "-c",
      "commit.gpgsign=false",
      "-c",
      "user.email=t@x",
      "-c",
      "user.name=A",
      "commit",
      "-qm",
      "e",
    ],
    { env },
  )
}

/** A task shaped like the parser's: `line` is one-based; start and end are offsets. */
function taskAt(content: string, key: string, firstLine: number, lastLine: number): ScienceTask {
  const lines = content.split("\n")
  const start = lines.slice(0, firstLine - 1).reduce((sum, l) => sum + l.length + 1, 0)
  const end = lines.slice(0, lastLine).reduce((sum, l) => sum + l.length + 1, 0)
  return {
    key,
    revision: `rev-${content.length}`,
    source: { start, end, line: firstLine },
  } as ScienceTask
}

test("a committed task gets its commit time; edited uncommitted lines get the file mtime", async () => {
  const root = await initRepo()
  const first = "## Work\n- [ ] Old task\n  old details\n- [ ] Other task\n"
  await commit(root, "TODO.md", first, "2026-01-01T10:00:00Z")
  const next = "## Work\n- [ ] Old task\n  old details edited\n- [ ] Other task\n"
  await writeFile(join(root, "TODO.md"), next)
  const mtime = new Date("2026-03-03T00:00:00Z")
  await utimes(join(root, "TODO.md"), mtime, mtime)

  const old = taskAt(next, "old", 2, 3)
  const other = taskAt(next, "other", 4, 4)
  const times = await taskUpdatedTimes(join(root, "TODO.md"), next, `rev-${next.length}`, [
    old,
    other,
  ])
  expect(times.get("old")).toBe(mtime.getTime())
  expect(times.get("other")).toBe(Date.parse("2026-01-01T10:00:00Z"))
})

test("a TODO.md that is a symbolic link takes its times from the repo of the real file", async () => {
  const repo = await initRepo()
  const content = "## Work\n- [ ] A task\n"
  await commit(repo, "TODO.md", content, "2026-02-02T08:00:00Z")
  const project = await tempDir()
  await symlink(join(repo, "TODO.md"), join(project, "TODO.md"))
  const times = await taskUpdatedTimes(join(project, "TODO.md"), content, `rev-${content.length}`, [
    taskAt(content, "a", 2, 2),
  ])
  expect(times.get("a")).toBe(Date.parse("2026-02-02T08:00:00Z"))
  expect((await stat(join(project, "TODO.md"))).isFile()).toBe(true)
})

test("a project that is not a git repo gives null", async () => {
  const root = await tempDir()
  const content = "## Work\n- [ ] A task\n"
  await writeFile(join(root, "TODO.md"), content)
  const times = await taskUpdatedTimes(join(root, "TODO.md"), content, `rev-${content.length}`, [
    taskAt(content, "a", 2, 2),
  ])
  expect(times.get("a")).toBeNull()
})
