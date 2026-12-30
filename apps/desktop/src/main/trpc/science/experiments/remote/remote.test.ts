import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { remoteExperiments, trackerDefaults } from "./index"

let dir: string
let project: string
let config: string
let source: string

const row = { id: "trial", server: "Box (tmux demo)", status: "RUNNING" }

/** Synthetic project and local host matching the tracker's home-backed test transport. */
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "panel-sync-")))
  project = join(dir, "project")
  config = join(dir, "config.yaml")
  source = join(dir, "home", "remote", "runs", "trial", "seed1")
  await mkdir(project)
  await mkdir(source, { recursive: true })
  vi.stubEnv("EXPTRACK_CONFIG", config)
  vi.stubEnv("PI_LAB_DATA_DIR", join(dir, "data"))
  await writeFile(
    config,
    JSON.stringify({
      projects: [{ name: "fixture", root: project, repo: "remote" }],
      hosts: { box: { home: join(dir, "home"), scheduler: "tmux" } },
      results_folder: "results",
      project_settings: { fixture: { results_folder: "runs", structure: "{experiment}/{run}" } },
    }),
  )
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

test("Experiment sync pulls records and logs with real rsync from a configured local test host only into a private cache", async () => {
  await writeFile(join(source, "metrics.csv"), "step,loss\n0,1\n")
  await writeFile(join(source, "pi-lab.log"), "starting")
  await writeFile(join(source, "metrics.jsonl"), '{"step":1,"loss":0.8}\n')
  await writeFile(join(source, "params.yaml"), "lr: 0.01\n")
  await writeFile(join(source, "pi-lab-run.json"), JSON.stringify({ status: "RUNNING" }))
  await writeFile(join(source, "data.bin"), "not included")
  await symlink(config, join(source, "linked.csv"))
  expect(await trackerDefaults(project)).toEqual({
    resultsFolder: "runs",
    structure: "{experiment}/{run}",
  })
  const query = async () => (await remoteExperiments(project, "runs", [row])).get("trial")
  await vi.waitFor(
    async () => {
      const current = await query()
      expect(current?.warning).toBeNull()
      expect(current?.resultsDir).toBeTruthy()
    },
    { timeout: 5000 },
  )
  const cache = (await query())?.resultsDir
  if (!cache) throw Error("Missing cache")
  expect(cache.startsWith(`${join(dir, "data")}/`)).toBe(true)
  expect(await readdir(project)).toEqual([])
  const copied = join(cache, "trial", "seed1")
  expect((await readdir(copied)).sort()).toEqual([
    "metrics.csv",
    "metrics.jsonl",
    "params.yaml",
    "pi-lab-run.json",
    "pi-lab.log",
  ])
  expect(await readFile(join(copied, "metrics.csv"), "utf8")).toBe("step,loss\n0,1\n")
})

test("Experiment sync ignores unconfigured projects and hosts and blocks unsafe paths", async () => {
  expect(await trackerDefaults(dir)).toBeNull()
  expect((await remoteExperiments(dir, "runs", [row])).size).toBe(0)
  expect((await remoteExperiments(project, "runs", [{ ...row, server: "unknown" }])).size).toBe(0)
  for (const id of ["../other", "-e", ";touch BAD", "nested/child"]) {
    expect((await remoteExperiments(project, "runs", [{ ...row, id }])).get(id)?.warning).toMatch(
      /unsafe/i,
    )
  }
  expect((await remoteExperiments(project, "../other", [row])).get(row.id)?.warning).toMatch(
    /unsafe/i,
  )
})

test("Experiment sync reports a pending Slurm job from a fixture ssh executable without fetching nonexistent results", async () => {
  await writeFile(
    config,
    JSON.stringify({
      projects_root: dir,
      hosts: { cluster: { ssh: "test-host", scheduler: "slurm" } },
    }),
  )
  await writeFile(join(project, "EXPERIMENTS.md"), "")
  await writeFile(
    join(dir, "ssh"),
    '#!/bin/sh\necho "$@" >> "$EXPTRACK_CONFIG.calls"\necho PENDING\n',
  )
  await chmod(join(dir, "ssh"), 0o700)
  vi.stubEnv("PATH", dir)
  const pending = { ...row, server: "cluster (job 321)" }
  await vi.waitFor(
    async () => {
      const current = (await remoteExperiments(project, "runs", [pending])).get(row.id)
      expect(current?.status).toBe("PENDING")
      expect(current?.warning).toBeNull()
      expect(current?.resultsDir).toBeNull()
    },
    { timeout: 5000 },
  )
  const calls = await readFile(`${config}.calls`, "utf8")
  expect(calls.trim().split("\n")).toHaveLength(1)
  expect(calls).toContain("test-host sacct -j 321 ")
})

test("Experiment sync keeps the last good cache when a database is copied mid-write", async () => {
  await writeFile(join(source, "metrics.csv"), "step,loss\n1,1\n")
  const query = async (status: string) =>
    (await remoteExperiments(project, "runs", [{ ...row, status }])).get(row.id)
  await vi.waitFor(async () => expect((await query("RUNNING"))?.resultsDir).toBeTruthy())
  const current = (await query("RUNNING"))?.resultsDir
  await writeFile(join(source, "run.db"), "torn database")
  await vi.waitFor(async () => expect((await query("COMPLETED"))?.warning).toMatch(/database/i))
  expect((await query("COMPLETED"))?.resultsDir).toBe(current)
})

/** Run real rsync using a local shell as the SSH transport. */
async function slurmFixture(): Promise<void> {
  vi.stubEnv("TEST_SLURM_STATE", "RUNNING")
  await writeFile(
    config,
    JSON.stringify({
      projects: [{ root: project, repo: "remote" }],
      hosts: { cluster: { ssh: "test-host", scheduler: "slurm" } },
    }),
  )
  await writeFile(
    join(dir, "ssh"),
    `#!/bin/sh
while [ "$1" = "-o" ]; do shift 2; done
[ "$1" = "test-host" ] || exit 13
shift
case "$*" in
  sacct*) echo "$*" >> "$EXPTRACK_CONFIG.calls"; echo "$TEST_SLURM_STATE" ;;
  rsync*) cd "$TRACKER_TEST_HOME" && exec "$@" ;;
  *) exit 14 ;;
esac
`,
  )
  await chmod(join(dir, "ssh"), 0o700)
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`)
  vi.stubEnv("TRACKER_TEST_HOME", join(dir, "home"))
}

test("Experiment sync updates a running Slurm job via a local ssh fixture and real rsync", async () => {
  await slurmFixture()
  const testRow = { ...row, server: "cluster (job 987)" }
  const query = async () => (await remoteExperiments(project, "runs", [testRow])).get(row.id)
  await writeFile(join(source, "metrics.csv"), "step,loss\n1,2\n")
  await vi.waitFor(async () => {
    const current = await query()
    expect(current?.warning).toBeNull()
    expect(current?.status).toEqual("RUNNING")
    expect(current?.resultsDir).toBeTruthy()
  })
  await writeFile(join(source, "metrics.csv"), "step,loss\n1,2\n2,1\n")
  testRow.status = "COMPLETED"
  await vi.waitFor(async () => {
    const latest = await query()
    expect(latest?.warning).toBeNull()
    expect(
      await readFile(join(latest?.resultsDir ?? "", row.id, "seed1", "metrics.csv"), "utf8"),
    ).toContain("2,1")
  })
})

test("Experiment sync displays a wrapped run and its logs in the panel without local project results", async () => {
  const { createHarness } = await import("../../../testHarness")
  const h = await createHarness()
  try {
    const opened = await h.caller.projects.open({ path: h.repoDir })
    await writeFile(
      config,
      JSON.stringify({
        projects: [{ root: h.repoDir, repo: "remote" }],
        hosts: { box: { home: join(dir, "home"), scheduler: "tmux" } },
        results_folder: "runs",
      }),
    )
    await writeFile(
      join(h.repoDir, "EXPERIMENTS.md"),
      "| ID | Server | Status |\n|---|---|---|\n|trial|Box|RUNNING|\n",
    )
    await writeFile(
      join(source, "pi-lab-run.json"),
      JSON.stringify({ status: "RUNNING", command: "train" }),
    )
    await writeFile(join(source, "pi-lab.log"), "starting training")
    await writeFile(join(source, "metrics.csv"), "step,loss\n1,0.8\n")
    const input = {
      projectId: opened.id,
      id: "trial",
      relPath: "EXPERIMENTS.md",
      defaultResultsFolder: "results",
    }
    const api = h.caller.science.experiments
    await vi.waitFor(
      async () => {
        const panel = await api.panel(input)
        expect(panel.warnings).toEqual([])
        expect(panel.experiments[0]?.runs[0]).toMatchObject({
          name: "seed1",
          command: "train",
          status: "RUNNING",
          metrics: [{ name: "loss", values: [0.8] }],
        })
      },
      { timeout: 3000 },
    )
    expect(await api.inspect({ ...input, run: "seed1", kind: "Logs" })).toContain(
      "starting training",
    )
    const local = join(h.repoDir, "runs/trial/seed1")
    await mkdir(local, { recursive: true })
    await writeFile(join(local, "plot.png"), "image")
    expect((await api.media({ ...input, run: "seed1" })).files).toMatchObject([
      { name: "plot.png" },
    ])
    await writeFile(join(local, "local.csv"), "step,accuracy\n1,0.7\n")
    const old = new Date("2001-01-01")
    await utimes(join(local, "local.csv"), old, old)
    const view = (await api.panel(input)).experiments[0]?.runs[0]
    expect(view?.files).toEqual(["runs/trial/seed1/local.csv"])
    expect(view?.metrics[0]?.name).toBe("loss")
  } finally {
    await h.dispose()
  }
})

test("Experiment sync retries a failed Slurm final transfer, then stops until the job id changes", async () => {
  await slurmFixture()
  const testRow = { ...row, server: "cluster (job 987)" }
  const query = async () => (await remoteExperiments(project, "runs", [testRow])).get(row.id)
  const clock = vi.spyOn(Date, "now")
  try {
    await writeFile(join(source, "metrics.csv"), "step,loss\n1,1\n")
    await vi.waitFor(async () => expect((await query())?.resultsDir).toBeTruthy())
    const first = await query()
    expect(first?.fetchedAt).toBeGreaterThan(0)
    vi.stubEnv("TEST_SLURM_STATE", "COMPLETED")
    await writeFile(join(source, "run.db"), "torn database")
    clock.mockReturnValue(Date.now() + 125000)
    await vi.waitFor(async () => expect((await query())?.warning).toMatch(/database/i))
    expect((await query())?.fetchedAt).toEqual(first?.fetchedAt)
    await rm(join(source, "run.db"))
    clock.mockReturnValue(Date.now() + 125000)
    await vi.waitFor(async () => {
      const final = await query()
      expect(final?.warning).toBeNull()
      expect(final?.status).toBe("COMPLETED")
      expect(final?.fetchedAt).toBeGreaterThan(first?.fetchedAt ?? 0)
    })
    clock.mockReturnValue(Date.now() + 125000)
    vi.stubEnv("TEST_SLURM_STATE", "PENDING")
    expect((await query())?.status).toBe("COMPLETED")
    testRow.server = "cluster (job 988)"
    await vi.waitFor(async () => expect((await query())?.status).toBe("PENDING"))
    const calls = await readFile(`${config}.calls`, "utf8")
    expect(calls.match(/-j 987/g)).toHaveLength(3)
    expect(calls.match(/-j 988/g)).toHaveLength(1)
  } finally {
    clock.mockRestore()
  }
})
