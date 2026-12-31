import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { createHarness, type Harness } from "../../testHarness"
import { remoteExperiments } from "./remote"

let h: Harness
let projectId: string
const host = {
  name: "cluster",
  ssh: "test-host",
  scheduler: "slurm",
  repo: "remote",
  scratch: "/scratch/{job}/project",
} as const
const row = { id: "trial", status: "RUNNING", server: "cluster (job 345)" }

beforeEach(async () => {
  h = await createHarness()
  vi.stubEnv("EXPTRACK_CONFIG", join(h.dataDir, "missing"))
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
})
afterEach(async () => {
  await h.dispose()
  vi.unstubAllEnvs()
})

test("PI Lab experiment hosts are opt-in without any other tracker", async () => {
  const api = h.caller.science.experiments
  // Without programs on the PATH, nothing can connect to the host.
  vi.stubEnv("PATH", h.dataDir)
  const followed = async () => [...(await remoteExperiments(h.repoDir, "outputs", [row])).keys()]
  expect(await followed()).toEqual([])
  await api.saveRemoteSetup({ projectId, hosts: [host] })
  expect(await api.remoteSetup({ projectId })).toMatchObject({ hosts: [host] })
  expect(await followed()).toEqual([row.id])
  await api.saveRemoteSetup({ projectId, hosts: [] })
  expect(await followed()).toEqual([])
})

test("PI Lab experiment hosts reject command fragments and outside locations", async () => {
  const api = h.caller.science.experiments
  for (const bad of [
    { ssh: "-oProxyCommand=test" },
    { ssh: "user@site:bad" },
    { repo: "../.ssh" },
    { repo: "$PWD" },
    { scratch: "/tmp/{job};exit" },
    { scheduler: "tmux" as const, scratch: "/test" },
  ]) {
    await expect(api.saveRemoteSetup({ projectId, hosts: [{ ...host, ...bad }] })).rejects.toThrow()
  }
  await api.saveRemoteSetup({ projectId, hosts: [{ ...host, repo: "/shared/project" }] })
  const ssh = join(h.dataDir, "ssh")
  await writeFile(
    ssh,
    `#!/bin/sh\necho "$*" >> "${h.dataDir}/calls"\ncase "$*" in *sacct*) echo COMPLETED ;; *) exit 1 ;; esac\n`,
  )
  await chmod(ssh, 0o700)
  vi.stubEnv("PATH", `${h.dataDir}:${process.env.PATH}`)
  const outside = await remoteExperiments(h.repoDir, "../danger", [row])
  expect(outside.get(row.id)?.warning).toMatch(/unsafe/i)
  const id = "abc/../test"
  const nested = await remoteExperiments(h.repoDir, "outputs", [{ ...row, id }])
  expect(nested.get(id)?.warning).toMatch(/unsafe/i)
  await expect(readFile(join(h.dataDir, "calls"))).rejects.toThrow(/ENOENT/)
  await remoteExperiments(h.repoDir, "outputs", [row])
  await vi.waitFor(async () =>
    expect(await readFile(join(h.dataDir, "calls"), "utf8")).toContain(
      "/shared/project/outputs/trial/",
    ),
  )
})

test("PI Lab experiment hosts read live Slurm scratch records inside the job and the final copy from home with fake SSH and real rsync", async () => {
  const home = join(h.dataDir, "home")
  const scratch = join(h.dataDir, "scratch")
  const csv = "results/trial/seed/metrics.csv"
  for (const [folder, loss] of [
    [join(scratch, "345/project"), 1],
    [join(home, "remote"), 0.25],
  ] as const) {
    await mkdir(join(folder, "results/trial/seed"), { recursive: true })
    await writeFile(join(folder, csv), `step,loss\n1,${loss}\n`)
  }
  const ssh = join(h.dataDir, "ssh")
  await writeFile(
    ssh,
    `#!/bin/sh
while [ "$1" = "-o" ]; do shift 2; done
[ "$1" = "test-host" ] || exit 14
shift
echo "$*" >> "$TEST_HOME/calls"
case "$*" in
  sacct*) echo "$TEST_STATE" ;;
  "srun --jobid=345 --overlap -N1 -n1 rsync "*) set -- $*; shift 5; exec "$@" ;;
  rsync*) cd "$TEST_HOME" && exec "$@" ;;
  *) exit 15 ;;
esac
`,
  )
  await chmod(ssh, 0o700)
  vi.stubEnv("PATH", `${h.dataDir}:${process.env.PATH}`)
  vi.stubEnv("TEST_HOME", home)
  vi.stubEnv("TEST_STATE", "RUNNING")
  const api = h.caller.science.experiments
  await api.saveRemoteSetup({
    projectId,
    hosts: [{ ...host, scratch: `${scratch}/{job}/project` }],
  })
  const check = async (status: string, loss: number) => {
    const result = (await remoteExperiments(h.repoDir, "results", [{ ...row, status }])).get(row.id)
    expect(result?.warning).toBeNull()
    expect(result?.resultsDir).toBeTruthy()
    expect(
      await readFile(join(result?.resultsDir ?? "", "trial/seed/metrics.csv"), "utf8"),
    ).toContain(`1,${loss}`)
  }
  await vi.waitFor(() => check("RUNNING", 1), { timeout: 3000 })
  expect(await readFile(join(home, "calls"), "utf8")).toContain(
    "srun --jobid=345 --overlap -N1 -n1 rsync",
  )
  vi.stubEnv("TEST_STATE", "COMPLETED")
  await vi.waitFor(() => check("COMPLETED", 0.25), { timeout: 3000 })
})

test("PI Lab experiment hosts skip stale shared results when an active scratch job has no ID", async () => {
  await h.caller.science.experiments.saveRemoteSetup({ projectId, hosts: [host] })
  vi.stubEnv("PATH", h.dataDir)
  const result = await remoteExperiments(h.repoDir, "results", [{ ...row, server: "cluster" }])
  expect(result.get(row.id)?.warning).toMatch(/job ID/)
})
