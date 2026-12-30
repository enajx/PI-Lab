import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness
let input: { projectId: string; id: string; relPath: string; defaultResultsFolder: string }
let source: string
let target: string

/** Exercise actual rsync using a local test host and a synthetic project. */
beforeEach(async () => {
  h = await createHarness()
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  input = { projectId, id: "trial", relPath: "EXPERIMENTS.md", defaultResultsFolder: "results" }
  const home = join(h.dataDir, "home")
  const config = join(h.dataDir, "tracker.yaml")
  vi.stubEnv("EXPTRACK_CONFIG", config)
  await writeFile(
    config,
    JSON.stringify({
      projects: [{ root: h.repoDir, repo: "demo" }],
      hosts: { box: { home, scheduler: "tmux" } },
    }),
  )
  await writeFile(
    join(h.repoDir, input.relPath),
    "| id | server | status |\n|---|---|---|\n|trial|box|COMPLETED|\n|local|local|RUNNING|\n",
  )
  source = join(home, "demo/results/trial/run")
  target = join(h.repoDir, "results/trial/run")
  await mkdir(source, { recursive: true })
  await writeFile(join(source, "run.log"), "training")
  await writeFile(join(source, "[π] model.pt"), "model")
  await writeFile(join(source, ".env"), "hidden")
  await symlink(config, join(source, "link.csv"))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await h.dispose()
})

test("experiment fetch previews missing files and bytes, then copies selected logs or all missing files without overwriting local results", async () => {
  const api = h.caller.science.experiments
  const plan = await api.fetchPreview(input)
  expect(plan.files).toEqual([
    { path: "run/[π] model.pt", bytes: 5 },
    { path: "run/run.log", bytes: 8 },
  ])
  await expect(readdir(target)).rejects.toMatchObject({ code: "ENOENT" })
  const selected = await api.fetchFiles({
    ...input,
    sourceKey: plan.sourceKey,
    files: ["run/run.log"],
  })
  expect(selected).toMatchObject({ copied: 1, bytes: 8 })
  expect(await readdir(target)).toEqual(["run.log"])
  expect(await readFile(join(target, "run.log"), "utf8")).toBe("training")
  await writeFile(join(target, "run.log"), "user note")
  const next = await api.fetchPreview(input)
  expect(next.files).toEqual([{ path: "run/[π] model.pt", bytes: 5 }])
  expect(next.skipped).toBe(1)
  await api.fetchFiles({
    ...input,
    sourceKey: next.sourceKey,
    files: next.files.map((row) => row.path),
  })
  expect(await readFile(join(target, "run.log"), "utf8")).toBe("user note")
  expect(await readFile(join(target, "[π] model.pt"), "utf8")).toBe("model")
  expect((await api.fetchPreview(input)).files).toEqual([])
})

test("experiment fetch rejects stale previews, arbitrary file requests, local rows and linked destination directories", async () => {
  const api = h.caller.science.experiments
  const plan = await api.fetchPreview(input)
  const args = { ...input, sourceKey: plan.sourceKey, files: ["run/run.log"] }
  await expect(api.fetchPreview({ ...input, id: "local" })).rejects.toThrow(/remote/i)
  await expect(api.fetchFiles({ ...args, sourceKey: "outdated" })).rejects.toThrow(/preview/i)
  for (const path of ["../unsafe", "run/.env", "run/link.csv", "run/missing"]) {
    await expect(api.fetchFiles({ ...args, files: [path] })).rejects.toThrow(/preview/i)
  }
  await mkdir(join(h.repoDir, "results/trial"), { recursive: true })
  await symlink(h.dataDir, target)
  await expect(api.fetchFiles(args)).rejects.toThrow(/directory|link/i)
  await expect(readFile(join(h.dataDir, "run.log"))).rejects.toMatchObject({ code: "ENOENT" })
})

test("experiment fetch uses the configured SSH host via local fixture transport and real rsync", async () => {
  const api = h.caller.science.experiments
  await writeFile(
    join(h.dataDir, "ssh"),
    `#!/bin/sh
while [ "$1" = "-o" ]; do shift 2; done
[ "$1" = "fixture-box" ] || exit 13
shift
[ "$1" = "rsync" ] || exit 14
cd "$TRACKER_TEST_HOME" && exec "$@"
`,
    { mode: 0o700 },
  )
  vi.stubEnv("PATH", `${h.dataDir}:${process.env.PATH}`)
  vi.stubEnv("TRACKER_TEST_HOME", join(h.dataDir, "home"))
  await api.saveRemoteSetup({
    projectId: input.projectId,
    hosts: [{ name: "box", ssh: "fixture-box", repo: "demo", scheduler: "tmux", scratch: "" }],
  })
  const plan = await api.fetchPreview(input)
  expect(plan.files).toHaveLength(2)
  const result = await api.fetchFiles({
    ...input,
    sourceKey: plan.sourceKey,
    files: plan.files.map((f) => f.path),
  })
  expect(result).toEqual({ copied: 2, bytes: 13 })
  expect(await readFile(join(target, "[π] model.pt"), "utf8")).toBe("model")
})

test("experiment fetch previews and copies live Slurm files from scratch, then switches to shared results after completion (fixture SSH)", async () => {
  const api = h.caller.science.experiments
  const scratch = join(h.dataDir, "scratch")
  const live = join(scratch, "345/demo/results/trial/run")
  await mkdir(live, { recursive: true })
  await writeFile(join(live, "progress.log"), "live")
  await writeFile(
    join(h.repoDir, input.relPath),
    "| id | server | status |\n|---|---|---|\n|trial|box (job 345)|RUNNING|\n",
  )
  await writeFile(
    join(h.dataDir, "ssh"),
    `#!/bin/sh
while [ "$1" = "-o" ]; do shift 2; done
[ "$1" = "fixture-box" ] || exit 13
shift
case "$*" in
 sacct*) echo "$TEST_JOB_STATE" ;;
 "srun --jobid=345 --overlap -N1 -n1 rsync "*) set -- $*; shift 5; exec "$@" ;;
 rsync*) cd "$TRACKER_TEST_HOME" && exec "$@" ;;
 *) exit 14 ;;
esac
`,
    { mode: 0o700 },
  )
  vi.stubEnv("PATH", `${h.dataDir}:${process.env.PATH}`)
  vi.stubEnv("TRACKER_TEST_HOME", join(h.dataDir, "home"))
  vi.stubEnv("TEST_JOB_STATE", "PENDING")
  await api.saveRemoteSetup({
    projectId: input.projectId,
    hosts: [
      {
        name: "box",
        ssh: "fixture-box",
        repo: "demo",
        scheduler: "slurm",
        scratch: `${scratch}/{job}/demo`,
      },
    ],
  })
  await expect(api.fetchPreview(input)).rejects.toThrow(/pending/i)
  vi.stubEnv("TEST_JOB_STATE", "RUNNING")
  const plan = await api.fetchPreview(input)
  expect(plan.files).toEqual([{ path: "run/progress.log", bytes: 4 }])
  const args = { ...input, sourceKey: plan.sourceKey, files: ["run/progress.log"] }
  await api.fetchFiles(args)
  expect(await readFile(join(target, "progress.log"), "utf8")).toBe("live")
  vi.stubEnv("TEST_JOB_STATE", "COMPLETED")
  await expect(api.fetchFiles({ ...args, files: ["run/run.log"] })).rejects.toThrow(/preview/i)
  const final = await api.fetchPreview(input)
  expect(final.files).toContainEqual({ path: "run/run.log", bytes: 8 })
  await api.fetchFiles({ ...input, sourceKey: final.sourceKey, files: ["run/run.log"] })
  expect(await readFile(join(target, "run.log"), "utf8")).toBe("training")
})
