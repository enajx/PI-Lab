import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import type { Project } from "@pi-lab/local-db"
import { afterEach, expect, test } from "vitest"
import { readTaskActivity } from "./activity"

/** Task activity read from a real git history in synthetic temp repos. */
const execFileAsync = promisify(execFile)
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function projectAt(root: string): Project {
  return {
    id: "project-alpha",
    name: "Alpha",
    repoPath: root,
    defaultBranch: "main",
    color: null,
    thumbnail: null,
    gradient: null,
    digitalRain: false,
    metadata: null,
    taskRelPath: null,
    mainRelPath: null,
    typeId: "general",
    agentConfig: null,
    sortIndex: 0,
    sortOrder: null,
    archivedAt: null,
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: 1,
  }
}

async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-lab-activity-"))
  roots.push(root)
  return root
}

/** Write TODO.md and commit it as `author` at `date`. */
async function commit(root: string, lines: string[], author: string, date: string) {
  await writeFile(join(root, "TODO.md"), `${lines.join("\n")}\n`)
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
  await execFileAsync("git", ["-C", root, "add", "TODO.md"], { env })
  await execFileAsync(
    "git",
    [
      "-C",
      root,
      "-c",
      "commit.gpgsign=false",
      "-c",
      "user.email=t@pi-lab.local",
      "-c",
      `user.name=${author}`,
      "commit",
      "-qm",
      "edit",
    ],
    { env },
  )
}

test("lists the commits that changed the task, newest first, with what changed", async () => {
  const root = await tempDir()
  await execFileAsync("git", ["init", "-q", "-b", "main", root])
  await commit(
    root,
    ["## Work", "- [ ] Sweep #id/sw #status/planned"],
    "Ada",
    "2026-01-01T10:00:00Z",
  )
  await commit(
    root,
    ["## Work", "- [~] Sweep #id/sw #status/wip #priority/high #owner/test-echo"],
    "Bob",
    "2026-01-02T10:00:00Z",
  )
  await commit(
    root,
    [
      "## Work",
      "- [ ] Other #id/ot #status/planned",
      "## Done",
      "- [~] Sweep rates #id/sw #status/wip #priority/high #owner/test-echo",
    ],
    "Ada",
    "2026-01-03T10:00:00Z",
  )
  await commit(
    root,
    [
      "## Work",
      "- [ ] Other changed #id/ot #status/planned",
      "## Done",
      "- [~] Sweep rates #id/sw #status/wip #priority/high #owner/test-echo",
    ],
    "Ada",
    "2026-01-04T10:00:00Z",
  )
  await commit(
    root,
    [
      "## Work",
      "- [ ] Other changed #id/ot #status/planned",
      "## Done",
      "- [~] Sweep rates #id/sw #status/wip #priority/high #owner/test-echo",
      "  Use a log scale.",
    ],
    "Ada",
    "2026-01-05T10:00:00Z",
  )

  const activity = await readTaskActivity(projectAt(root), "TODO.md", "sw")

  expect(activity.state).toBe("ready")
  expect(
    activity.entries.map(({ date, author, changes }) => ({
      date: date.slice(0, 10),
      author,
      changes,
    })),
  ).toEqual([
    { date: "2026-01-05", author: "Ada", changes: [{ kind: "edited" }] },
    {
      date: "2026-01-03",
      author: "Ada",
      changes: [
        { kind: "title", from: "Sweep", to: "Sweep rates" },
        { kind: "moved", from: "Work", to: "Done" },
      ],
    },
    {
      date: "2026-01-02",
      author: "Bob",
      changes: [
        { kind: "status", from: "planned", to: "wip" },
        { kind: "priority", from: null, to: "high" },
        { kind: "owner", from: null, to: "test-echo" },
      ],
    },
    { date: "2026-01-01", author: "Ada", changes: [{ kind: "created" }] },
  ])
})

test("a folder that is not a git repo, or a task with no history, has no activity", async () => {
  const plain = await tempDir()
  await writeFile(join(plain, "TODO.md"), "- [ ] Sweep #id/sw #status/planned\n")
  expect(await readTaskActivity(projectAt(plain), "TODO.md", "sw")).toEqual({
    state: "not-git",
    entries: [],
  })

  const repo = await tempDir()
  await execFileAsync("git", ["init", "-q", "-b", "main", repo])
  await commit(repo, ["- [ ] Other #id/ot #status/planned"], "Ada", "2026-01-01T10:00:00Z")
  await writeFile(join(repo, "TODO.md"), "- [ ] Sweep #id/sw #status/planned\n")
  expect(await readTaskActivity(projectAt(repo), "TODO.md", "sw")).toEqual({
    state: "ready",
    entries: [],
  })
})

test("a task tagged after it was created is followed back to its untagged commits", async () => {
  const root = await tempDir()
  await execFileAsync("git", ["init", "-q", "-b", "main", root])
  await commit(root, ["- [ ] Sweep #priority/high"], "Ada", "2026-01-01T10:00:00Z")
  await commit(
    root,
    ["- [ ] Sweep #id/sw #status/planned #priority/urgent"],
    "Bob",
    "2026-01-02T10:00:00Z",
  )

  const activity = await readTaskActivity(projectAt(root), "TODO.md", "sw")

  expect(activity.entries.map(({ author, changes }) => ({ author, changes }))).toEqual([
    { author: "Bob", changes: [{ kind: "priority", from: "high", to: "urgent" }] },
    { author: "Ada", changes: [{ kind: "created" }] },
  ])
})

test("a task tagged only in the working tree is followed through its untagged commits", async () => {
  const root = await tempDir()
  await execFileAsync("git", ["init", "-q", "-b", "main", root])
  await commit(root, ["- [ ] Sweep"], "Ada", "2026-01-01T10:00:00Z")
  await commit(root, ["- [x] Sweep"], "Bob", "2026-01-02T10:00:00Z")
  await writeFile(join(root, "TODO.md"), "- [x] Sweep #id/sw #status/done\n")

  const activity = await readTaskActivity(projectAt(root), "TODO.md", "sw")

  expect(activity.entries.map(({ author, changes }) => ({ author, changes }))).toEqual([
    { author: "Bob", changes: [{ kind: "status", from: "planned", to: "done" }] },
    { author: "Ada", changes: [{ kind: "created" }] },
  ])
})

test("renaming a heading or the parent is not a move, and an older task with the same title is not this one", async () => {
  const root = await tempDir()
  await execFileAsync("git", ["init", "-q", "-b", "main", root])
  await commit(root, ["## A", "- [ ] Write tests"], "Old", "2026-01-01T10:00:00Z")
  await commit(root, ["## A"], "Old", "2026-01-02T10:00:00Z")
  await commit(
    root,
    ["## A", "- [ ] Parent #id/pa #status/planned", "  - [ ] Write tests #id/wt #status/planned"],
    "Ada",
    "2026-01-03T10:00:00Z",
  )
  await commit(
    root,
    [
      "## B",
      "- [ ] Parent renamed #id/pa #status/planned",
      "  - [ ] Write tests #id/wt #status/planned",
    ],
    "Bob",
    "2026-01-04T10:00:00Z",
  )

  const activity = await readTaskActivity(projectAt(root), "TODO.md", "wt")

  expect(activity.entries.map(({ author, changes }) => ({ author, changes }))).toEqual([
    { author: "Ada", changes: [{ kind: "created" }] },
  ])
})

test("a merge does not repeat the change its branch made", async () => {
  const root = await tempDir()
  await execFileAsync("git", ["init", "-q", "-b", "main", root])
  await commit(
    root,
    ["- [ ] Sweep #id/sw #status/planned", "", "end"],
    "Ada",
    "2026-01-01T10:00:00Z",
  )
  await execFileAsync("git", ["-C", root, "checkout", "-q", "-b", "side"])
  await commit(root, ["- [x] Sweep #id/sw #status/done", "", "end"], "Bob", "2026-01-02T10:00:00Z")
  await execFileAsync("git", ["-C", root, "checkout", "-q", "main"])
  await commit(
    root,
    ["- [ ] Sweep #id/sw #status/planned", "", "end", "- [ ] Other #id/ot #status/planned"],
    "Ada",
    "2026-01-03T10:00:00Z",
  )
  await execFileAsync("git", [
    "-C",
    root,
    "-c",
    "user.email=t@pi-lab.local",
    "-c",
    "user.name=Ada",
    "-c",
    "commit.gpgsign=false",
    "merge",
    "-q",
    "--no-edit",
    "side",
  ])

  const activity = await readTaskActivity(projectAt(root), "TODO.md", "sw")

  expect(activity.entries.map(({ author, changes }) => ({ author, changes }))).toEqual([
    { author: "Bob", changes: [{ kind: "status", from: "planned", to: "done" }] },
    { author: "Ada", changes: [{ kind: "created" }] },
  ])
})
