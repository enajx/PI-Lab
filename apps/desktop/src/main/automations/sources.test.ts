import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  agentSessions,
  type PiLabDatabase,
  type Project,
  projects,
  runMigrations,
  SETTINGS_ROW_ID,
  settings,
  worktrees,
} from "@pi-lab/local-db"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { Source, Trigger } from "../../shared/triggers"
import { removeZoteroCopy } from "../trpc/science/library/zoteroDatabase"
import { addZoteroItem, writeZoteroLibrary } from "../trpc/science/library/zoteroTestLibrary"
import { observe } from "./sources"

let db: PiLabDatabase, project: Project, root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "routine-source-")))
  vi.stubEnv("CODEX_HOME", join(root, "codex"))
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "claude"))
  vi.stubEnv("PATH", `${root}:${process.env.PATH}`)
  db = runMigrations(join(root, "test.db")).db
  project = db.insert(projects).values({ repoPath: root, name: "Research" }).returning().get()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  db.$client.close()
  await rm(root, { recursive: true, force: true })
})
function read(
  source: Source,
  watch: string,
  pattern: string,
  onWarning?: (message: string) => void,
) {
  const config: Trigger = {
    source,
    watch,
    pattern,
    action: "notification",
    intervalMinutes: 5,
    maxRuns: 1,
    group: false,
    contains: "",
    exclude: "",
    cwd: "",
    target: "",
  }
  return observe(db, project, config, process.env, { "label:100": "" }, onWarning).then((result) =>
    Object.values(result),
  )
}
test("only new matching files below watched folder", async () => {
  await mkdir(join(root, "data"))
  await writeFile(join(root, "data", "one.csv"), "x")
  await writeFile(join(root, "data", "two.log"), "x")
  expect(await read("file", "data", "*.csv")).toMatchObject([{ path: "data/one.csv" }])
  await symlink(tmpdir(), join(root, "outside"))
  await expect(read("file", "outside", "*")).rejects.toThrow()
})
test("observes PI Lab task status from selected Markdown", async () => {
  await writeFile(join(root, "TODO.md"), "- [ ] Plan\n- [x] Finish #id/abc\n")
  expect(await read("task", "done", "")).toMatchObject([
    { title: "Plan" },
    { title: "Finish", status: "done" },
  ])
})
test("captures finished turn even if agent continues before poll", async () => {
  db.insert(agentSessions).values({ sessionId: "s", agentId: "codex", projectId: project.id }).run()
  db.update(agentSessions)
    .set({ state: "waiting", waitingReason: "turn-complete", waitingSince: 100 })
    .run()
  db.update(agentSessions).set({ state: "working", waitingReason: null, waitingSince: null }).run()
  expect(await read("agent", "codex", "")).toMatchObject([{ sessionId: "s" }])
})
test.each([
  ["COMPLETED", "finished"],
  ["FAILED: timeout", "failed"],
])("recognizes %s experiments", async (status, outcome) => {
  await writeFile(join(root, "EXPERIMENTS.md"), `|Run|Status|\n|---|---|\n|one|${status}|`)
  expect(await read("experiment", "", outcome)).toMatchObject([{ title: "one", status: outcome }])
})
test("tracks registered local process after launcher closes", async () => {
  const child = spawn("sleep", ["10"])
  const exited = once(child, "exit")
  execFileSync(resolve("scripts/pilab"), ["experiment", "local", `pid:${child.pid}`, "results"], {
    cwd: root,
  })
  expect(await read("experiment", "", "")).toEqual([])
  child.kill()
  await exited
  expect(await read("experiment", "", "")).toMatchObject([
    { results: "results", status: "finished" },
  ])
})
test("uses approved remote Slurm host from project CLI transcript only", async () => {
  const dir = join(root, "codex", "sessions", "2026")
  await mkdir(dir, { recursive: true })
  const lines = [
    { type: "session_meta", payload: { cwd: root } },
    {
      type: "response_item",
      payload: {
        type: "function_call",
        name: "exec_command",
        call_id: "abc",
        arguments: JSON.stringify({ cmd: "ssh cluster 'sbatch train.sh'" }),
      },
    },
    {
      type: "response_item",
      payload: { type: "function_call_output", call_id: "abc", output: "Submitted batch job 123" },
    },
  ]
  await writeFile(join(dir, "log.jsonl"), lines.map((line) => JSON.stringify(line)).join("\n"))
  await writeFile(
    join(root, "ssh"),
    '#!/bin/sh\ncase "$*" in *cluster*sacct*123*) echo FAILED;; *) exit 1;; esac\n',
    { mode: 0o755 },
  )
  expect(await read("experiment", "", "")).toEqual([])
  expect(await read("experiment", "cluster", "")).toMatchObject([
    { status: "failed", machine: "cluster" },
  ])
})
test("polls connected Zotero collection via local API", async () => {
  const server = createServer((req, res) => {
    if (!req.url?.startsWith("/users/0/collections/ABC/items/top?")) res.statusCode = 404
    res.end(
      JSON.stringify([
        { key: "EXAMPLE", data: { title: "Paper", DOI: "10.test", itemType: "journalArticle" } },
      ]),
    )
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  try {
    const address = server.address()
    if (typeof address !== "object" || !address) throw Error("Missing port")
    vi.stubEnv("PI_LAB_TEST_MODE", "1")
    vi.stubEnv("PI_LAB_TEST_ZOTERO_LOCAL_API", `http://127.0.0.1:${address.port}`)
    db.insert(settings)
      .values({
        id: SETTINGS_ROW_ID,
        zotero: { kind: "zotero", mode: "local", libraryType: "user", libraryId: "0" },
      })
      .run()
    expect(await read("zotero", "ABC", "")).toMatchObject([{ title: "Paper", doi: "10.test" }])
  } finally {
    server.close()
  }
})
test("sees a paper added to a Zotero collection while Zotero's local API is turned off", async () => {
  const server = createServer((_req, res) => {
    res.statusCode = 403
    res.end("Local API is not enabled")
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const library = writeZoteroLibrary(join(root, "Zotero"))
  try {
    const address = server.address()
    if (typeof address !== "object" || !address) throw Error("Missing port")
    vi.stubEnv("PI_LAB_TEST_MODE", "1")
    vi.stubEnv("PI_LAB_TEST_ZOTERO_LOCAL_API", `http://127.0.0.1:${address.port}/api`)
    vi.stubEnv("PI_LAB_TEST_ZOTERO_HOME", root)
    db.insert(settings)
      .values({
        id: SETTINGS_ROW_ID,
        zotero: { kind: "zotero", mode: "local", libraryType: "user", libraryId: "0" },
      })
      .run()
    expect(await read("zotero", "FIELDS22", "")).toMatchObject([{ title: "Coastal survey" }])
    addZoteroItem(library, {
      key: "ADDED222",
      modified: "2024-06-01 10:00:00",
      fields: { title: "New dunes" },
      collections: ["FIELDS22"],
    })
    expect(await read("zotero", "FIELDS22", "")).toMatchObject([
      { title: "New dunes" },
      { title: "Coastal survey" },
    ])
  } finally {
    server.close()
    library.close()
    removeZoteroCopy()
  }
})
test.each(["label", "ci"] as const)("reads GitHub %s through gh executable", async (source) => {
  const rows =
    source === "label"
      ? [
          [
            {
              id: 42,
              event: "labeled",
              issue: { number: 2, title: "Sample" },
              label: { name: "approved" },
            },
          ],
        ]
      : [{ workflow_runs: [{ id: 5, run_attempt: 2, name: "Sample", conclusion: "failure" }] }]
  await writeFile(join(root, "gh"), `#!/bin/sh\necho '${JSON.stringify(rows)}'\n`, {
    mode: 0o755,
  })
  expect(await read(source, "owner/repo", "approved")).toMatchObject([{ title: "Sample" }])
})
test("observes agent exit without first seeing a completed turn", async () => {
  db.insert(agentSessions)
    .values({
      sessionId: "s",
      agentId: "codex",
      projectId: project.id,
      state: "exited",
      exitedAt: 100,
    })
    .run()
  expect(await read("agent", "codex", "")).toMatchObject([{ sessionId: "s" }])
})
test("watches project root", async () => {
  await writeFile(join(root, "file.csv"), "x")
  expect(await read("file", ".", "*.csv")).toMatchObject([{ path: "file.csv" }])
})
test("tracks failed registered PID with absolute result path", async () => {
  const results = join(root, "results")
  await mkdir(results)
  await writeFile(join(results, ".pilab-exit"), "1\n")
  execFileSync(resolve("scripts/pilab"), ["experiment", "local", "pid:999999", `${results}`], {
    cwd: root,
  })
  expect(await read("experiment", "", "failed")).toMatchObject([{ status: "failed", results }])
})
test("reads CLI Claude background process from a successful Bash result", async () => {
  const dir = join(root, "claude", "projects", "test")
  await mkdir(dir, { recursive: true })
  const lines = [
    {
      cwd: root,
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            name: "Bash",
            id: "cmd",
            input: { command: "python train.py --output results & echo $!" },
          },
        ],
      },
    },
    {
      cwd: root,
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "cmd", content: "999999" }] },
    },
  ]
  await writeFile(join(dir, "log.jsonl"), lines.map((line) => JSON.stringify(line)).join("\n"))
  expect(await read("experiment", "", "")).toMatchObject([
    { status: "finished", results: "results" },
  ])
})
test("follows GitHub pages until a previous event appears", async () => {
  const rows = Array.from({ length: 101 }, (_, id) => ({
    id,
    event: "labeled",
    issue: { number: 1, title: "Sample" },
    label: { name: "approved" },
  }))
  await writeFile(
    join(root, "gh"),
    `#!/bin/sh\ncase "$*" in *page=2) echo '${JSON.stringify(rows.slice(100))}';; *) echo '${JSON.stringify(rows.slice(0, 100))}';; esac\n`,
    { mode: 0o755 },
  )
  expect(await read("label", "owner/repo", "approved")).toHaveLength(101)
})
test("failed SSH probe warns and retries without hiding other results", async () => {
  const warnings: string[] = []
  const host = join(root, "ssh")
  await writeFile(host, "#!/bin/sh\nexit 255\n", { mode: 0o755 })
  execFileSync(
    resolve("scripts/pilab"),
    ["experiment", "cluster", "slurm:1234", "/remote/results"],
    { cwd: root },
  )
  execFileSync(resolve("scripts/pilab"), ["experiment", "local", "pid:999999", "local-results"], {
    cwd: root,
  })
  await writeFile(join(root, "EXPERIMENTS.md"), "|Run|Status|\n|---|---|\n|one|COMPLETED|")
  const events = await read("experiment", "cluster", "", (message) => warnings.push(message))
  expect(events.map((item) => item.title)).toEqual(["one", "local-results"])
  expect(warnings.join(" ")).toContain("cluster")
  await writeFile(host, "#!/bin/sh\necho FAILED\n")
  expect(await read("experiment", "cluster", "failed")).toMatchObject([
    { machine: "cluster", status: "failed" },
  ])
})
test("rejects malformed, oversized and unsafe registrations independently", async () => {
  const dir = join(root, ".pi-lab/runs")
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, "bad.json"), "broken")
  await writeFile(
    join(dir, "huge.json"),
    " ".repeat(100000) +
      JSON.stringify({ id: "huge", job: "pid:999999", machine: "local", results: "path" }),
  )
  await writeFile(
    join(dir, "invalid.json"),
    JSON.stringify({ id: "bad", job: "pid:4294967296", machine: "local", results: "path" }),
  )
  execFileSync(resolve("scripts/pilab"), ["experiment", "local", "pid:999999", "valid"], {
    cwd: root,
  })
  const warnings: string[] = []
  expect(await read("experiment", "", "", (message) => warnings.push(message))).toMatchObject([
    { title: "valid" },
  ])
  expect(warnings).toHaveLength(3)
})
test("uses registration worktree for relative result paths and rejects oversized exit markers", async () => {
  const path = join(root, "tree")
  db.insert(worktrees).values({ projectId: project.id, path, branch: "example" }).run()
  await mkdir(join(path, "results"), { recursive: true })
  await writeFile(join(path, "results/.pilab-exit"), "1\n")
  execFileSync(resolve("scripts/pilab"), ["experiment", "local", "pid:999999", "results"], {
    cwd: path,
  })
  expect(await read("experiment", "", "failed")).toMatchObject([{ results: "results" }])
  await mkdir(join(path, "another"))
  await writeFile(join(path, "another/.pilab-exit"), "1".repeat(2000))
  execFileSync(resolve("scripts/pilab"), ["experiment", "local", "pid:999998", "another"], {
    cwd: path,
  })
  const warnings: string[] = []
  expect(await read("experiment", "", "", (message) => warnings.push(message))).toHaveLength(1)
  expect(warnings).toHaveLength(1)
})

test("experiment triggers use the project's experiments file and report its path", async () => {
  project = { ...project, metadata: { experimentRunsFile: "records.md" } }
  await writeFile(join(root, "records.md"), "|id|status|\n|---|---|\n|trial|COMPLETED|")
  expect(await read("experiment", "", "finished")).toMatchObject([
    { title: "trial", status: "finished", path: "records.md" },
  ])
})
