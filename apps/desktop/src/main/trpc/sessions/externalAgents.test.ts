import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import { detectAgents, sharedScan } from "./externalAgents"

test("external agents use live Claude records and one cwd batch, dropping helpers and managed trees", async () => {
  const start = "Tue Dec 22 13:04:09 2026"
  const processes = [
    "1 0 ?? init",
    "2 1 ?? claude",
    "3 1 ttys001 claude",
    "4 1 ttys002 codex",
    "5 4 ttys002 node",
    "6 5 ttys002 codex",
    "7 1 ?? codex",
    "8 1 ttys003 sh",
    "9 8 ttys003 codex",
    "10 1 ttys004 claude",
    "11 1 ttys005 claude",
    "12 1 ttys006 codex",
    "13 1 ttys007 codex",
    "14 1 ?? claude",
  ]
    .map((line) => line.replace(/ (\w+)$/, ` ${start} $1`))
    .join("\n")
  const record = vi.fn(async (pid: number) => ({
    pid,
    cwd: "/repo/sub",
    kind: "interactive",
    entrypoint: pid === 2 ? "claude-desktop" : "cli",
    status: pid === 2 ? "busy" : "idle",
    procStart: pid === 10 ? "old" : start,
  }))
  const cwd = vi.fn(
    async () =>
      new Map([
        [4, "/repo/sub"],
        [10, "/other"],
        [12, "/repo2"],
        [13, "/checkout"],
        [11, "/repo"],
      ]),
  )
  const found = await detectAgents(
    processes,
    new Set([8, 11]),
    async (pid) => (pid === 14 ? null : record(pid)),
    cwd,
    [
      { projectId: "parent", path: "/repo" },
      { projectId: "p", path: "/repo/sub" },
      { projectId: "p", path: "/checkout" },
    ],
  )
  expect(cwd.mock.calls).toEqual([[[4, 10, 12, 13]]])
  expect(found.get("p")?.map((row) => [row.pid, row.name, row.status])).toEqual([
    [2, "Claude Desktop", "busy"],
    [3, "Claude Code", "idle"],
    [4, "Codex", "running"],
    [13, "Codex", "running"],
  ])
  expect(found.size).toBe(1)
})
test("external agents share concurrent scans for five seconds and only scan on demand", async () => {
  const scan = vi.fn(async () => new Map())
  const read = sharedScan()
  expect(scan).not.toHaveBeenCalled()
  await Promise.all([read(0, scan), read(0, scan), read(4999, scan)])
  expect(scan).toHaveBeenCalledTimes(1)
  await read(5000, scan)
  expect(scan).toHaveBeenCalledTimes(2)
})

test("external agents in a worktree respect the selected repository subfolder", async () => {
  const project = await mkdtemp(join(tmpdir(), "project-"))
  try {
    await mkdir(join(project, ".git"))
    await mkdir(join(project, "a"))
    const roots = [{ projectId: "p", path: "/wt", projectPath: join(project, "a") }]
    const rows = await detectAgents(
      "901 1 tty1 Tue Dec 22 13:04:09 2026 codex\n902 1 tty2 Tue Dec 22 13:04:09 2026 codex",
      new Set(),
      async () => null,
      async () =>
        new Map([
          [901, "/wt/a/sub"],
          [902, "/wt/b"],
        ]),
      roots,
    )
    expect(rows.get("p")?.map((row) => row.pid)).toEqual([901])
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})
