import { chmod, mkdir, rename, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { createHarness, type Harness } from "../../testHarness"
import { analysisMedia } from "../analysis/mediaGrants"

let h: Harness
let run: string
let projectId: string

beforeEach(async () => {
  h = await createHarness()
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  vi.stubEnv("EXPTRACK_CONFIG", join(h.dataDir, "tracker.yaml"))
  run = join(h.repoDir, "results/example/run1")
  await mkdir(run, { recursive: true })
  await writeFile(join(run, "pi-lab-run.json"), JSON.stringify({ status: "RUNNING" }))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  analysisMedia.clear()
  await h.dispose()
})

function input() {
  return {
    projectId,
    id: "example",
    relPath: "EXPERIMENTS.md",
    defaultResultsFolder: "results",
    run: "run1",
  }
}

test("experiment media lists only safe run files and streams selected image or video through Analysis", async () => {
  const api = h.caller.science.experiments
  await mkdir(join(run, "plots"))
  await writeFile(join(run, "plots/chart.png"), "image")
  await writeFile(join(run, "render.webm"), "video")
  await writeFile(join(run, ".hidden.png"), "private")
  await writeFile(join(run, "note.html"), "html")
  await symlink(join(run, ".hidden.png"), join(run, "secret.png"))
  await symlink(h.repoDir, join(run, "outside"))
  const result = await api.media(input())
  expect(result.files.map((file) => file.name)).toEqual(["plots/chart.png", "render.webm"])
  for (const [name, type, text] of [
    ["plots/chart.png", "image/png", "image"],
    ["render.webm", "video/webm", "video"],
  ] as const) {
    const { url } = await api.openRunMedia({ ...input(), name })
    const response = await analysisMedia.handle(new Request(url))
    expect(response.headers.get("content-type")).toBe(type)
    expect(await response.text()).toBe(text)
    await h.caller.science.analysis.closeMedia({ url })
    expect((await analysisMedia.handle(new Request(url))).status).toBe(404)
  }
  for (const name of ["../hidden.png", "secret.png", ".hidden.png", "outside/a.jpg", "note.html"]) {
    await expect(api.openRunMedia({ ...input(), name })).rejects.toThrow()
  }
  await expect(api.media({ ...input(), run: ".." })).rejects.toThrow()
})

test("experiment GPU monitoring samples a fixture executable, preserves history and stops after completion", async () => {
  const nvidia = join(h.dataDir, "nvidia-smi")
  await writeFile(nvidia, '#!/bin/sh\necho "0, test gpu, 71, 128, 512"\n')
  await chmod(nvidia, 0o700)
  vi.stubEnv("PATH", h.dataDir)
  const query = () => h.caller.science.experiments.runGpus(input())
  const first = await query()
  expect(first.samples).toMatchObject([
    { gpus: [{ name: "test gpu", index: 0, utilization: 71, memUsed: 128, memTotal: 512 }] },
  ])
  expect((await query()).samples).toEqual(first.samples)
  await writeFile(join(run, "pi-lab-run.json"), JSON.stringify({ status: "COMPLETED" }))
  const done = await query()
  expect(done.active).toBe(false)
  expect(done.samples).toEqual(first.samples)
})

test("experiment media refuses a file replaced by a symlink after selection", async () => {
  const path = join(run, "graph.jpg")
  await writeFile(path, "data")
  const { url } = await h.caller.science.experiments.openRunMedia({ ...input(), name: "graph.jpg" })
  await rename(path, join(run, ".private"))
  await symlink(join(run, ".private"), path)
  expect((await analysisMedia.handle(new Request(url))).status).toBe(404)
})

test("experiment GPU monitoring ignores a copied remote run without a configured machine", async () => {
  const nvidia = join(h.dataDir, "nvidia-smi")
  await writeFile(nvidia, '#!/bin/sh\necho "0, test gpu, 71, 128, 512"\n')
  await chmod(nvidia, 0o700)
  vi.stubEnv("PATH", h.dataDir)
  await writeFile(
    join(run, "pi-lab-run.json"),
    JSON.stringify({ status: "RUNNING", server: "copied-host" }),
  )
  expect(await h.caller.science.experiments.runGpus(input())).toEqual({
    active: false,
    samples: [],
  })
})

test("experiment GPU monitoring uses the confirmed Slurm allocation on a fixture SSH host", async () => {
  const ssh = join(h.dataDir, "ssh")
  const rsync = join(h.dataDir, "rsync")
  await writeFile(
    ssh,
    `#!/bin/sh
case "$*" in
 *"test-host sacct -j 321 "*) echo RUNNING;;
 *"test-host srun --jobid=321 --overlap -N1 -n1 nvidia-smi "*) echo "2, mock slurm, 50, 1, 2";;
 *) exit 1;;
esac
`,
  )
  await writeFile(rsync, "#!/bin/sh\nexit 0\n")
  await chmod(ssh, 0o700)
  await chmod(rsync, 0o700)
  vi.stubEnv("PATH", h.dataDir)
  await writeFile(
    join(h.dataDir, "tracker.yaml"),
    JSON.stringify({
      projects: [{ root: h.repoDir }],
      hosts: { box: { ssh: "test-host", scheduler: "slurm" } },
    }),
  )
  await writeFile(
    join(h.repoDir, "EXPERIMENTS.md"),
    "| id | server | status |\n|---|---|---|\n| example | box (job 321) | RUNNING |\n",
  )
  await vi.waitFor(
    async () => {
      const result = await h.caller.science.experiments.runGpus(input())
      expect(result.samples).toMatchObject([{ gpus: [{ index: 2, name: "mock slurm" }] }])
    },
    { timeout: 3000 },
  )
})
