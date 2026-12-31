import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"

import { findRuns, readRun } from "../trpc/science/experiments/records"

const cli = resolve("scripts/pilab")
const folder = "results/trial/new"
let cwd: string
let run: string
beforeEach(async () => {
  cwd = await realpath(await mkdtemp(join(tmpdir(), "pi-wrapper-")))
  run = join(cwd, folder)
})
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true })
})

/** Read the written files through the panel's actual reader. */
async function panelRun() {
  const [first] = await findRuns(join(cwd, "results"), "auto", ["trial"])
  if (!first) throw Error("No experiment visible in the panel")
  return readRun(first)
}

/** Launch the same executable an agent uses, with a real Node process. */
function launch(script: string) {
  return spawnSync(process.execPath, [cli, "track", folder, "--", process.execPath, "-e", script], {
    cwd,
    encoding: "utf8",
    timeout: 5000,
  })
}

test("experiment wrapper records git, metrics and both streams, preserving arguments and failure", async () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
  git("init", "-b", "main")
  await writeFile(
    join(cwd, "train.js"),
    `console.log(process.argv[2])
process.stdout.write("step=1 lo")
process.stdout.write("ss=0.25 accuracy: 1e-2\\n")
console.error("step: 2 loss: -0.12")
process.exitCode=7`,
  )
  git("add", "train.js")
  git("commit", "-m", "Fixture")
  const arg = "a b; $(touch unexpected)"
  const result = spawnSync(
    process.execPath,
    [cli, "track", folder, "--", process.execPath, "train.js", arg],
    { cwd, encoding: "utf8", timeout: 5000 },
  )
  expect(result.status).toBe(7)
  expect(result.stdout).toContain(arg)
  expect(result.stderr).toContain("step: 2")
  expect(existsSync(join(cwd, "unexpected"))).toBe(false)
  const log = await readFile(join(run, "pi-lab.log"), "utf8")
  expect(log).toContain("loss=0.25")
  expect(log).toContain("loss: -0.12")
  const metrics = (await readFile(join(run, "pi-lab-metrics.csv"), "utf8")).trim().split("\n")
  expect(metrics).toEqual(
    expect.arrayContaining(["step,key,value", "1,loss,0.25", "1,accuracy,0.01", "2,loss,-0.12"]),
  )
  expect(JSON.parse(await readFile(join(run, "pi-lab-run.json"), "utf8"))).toMatchObject({
    status: "FAILED",
    exitCode: 7,
    branch: "main",
    commit: git("rev-parse", "HEAD"),
    code: "train.js",
    command: expect.stringContaining("train.js"),
    startedAt: expect.any(String),
    finishedAt: expect.any(String),
    pid: expect.any(Number),
    server: expect.any(String),
  })
  expect(await panelRun()).toMatchObject({
    status: "FAILED",
    metrics: expect.arrayContaining([
      expect.objectContaining({ name: "accuracy", values: [0.01] }),
    ]),
  })
  expect(await readFile(join(run, ".pilab-exit"), "utf8")).toBe("7\n")
})

test("experiment wrapper exposes a running snapshot and forwards termination", async () => {
  const child = spawn(
    process.execPath,
    [
      cli,
      "track",
      folder,
      "--",
      process.execPath,
      "-e",
      'console.log("ready");setTimeout(()=>{},3000)',
    ],
    { cwd },
  )
  const closed = once(child, "close")
  const ready = await Promise.race([
    once(child.stdout, "data").then(() => true),
    closed.then(() => false),
  ])
  expect(ready).toBe(true)
  const snapshot = async () => JSON.parse(await readFile(join(run, "pi-lab-run.json"), "utf8"))
  const current = await snapshot()
  child.kill("SIGTERM")
  expect(await closed).toEqual([null, "SIGTERM"])
  expect(current).toMatchObject({
    status: "RUNNING",
    heartbeat: expect.any(String),
    finishedAt: null,
  })
  expect(await snapshot()).toMatchObject({ status: "ABORTED", signal: "SIGTERM" })
  expect((await panelRun()).status).toBe("ABORTED")
})

test("experiment wrapper protects prior runs and refuses linked parents before launch", async () => {
  const script = 'console.log("hello")'
  expect(launch(script).status).toBe(0)
  const file = join(run, "pi-lab-run.json")
  const original = await readFile(file, "utf8")
  expect(JSON.parse(original).status).toBe("COMPLETED")
  expect(launch(script).status).not.toBe(0)
  expect(await readFile(file, "utf8")).toBe(original)
  await rm(join(cwd, "results"), { recursive: true })
  await mkdir(join(cwd, "other"))
  await symlink(join(cwd, "other"), join(cwd, "results"))
  expect(launch(script).status).not.toBe(0)
  expect(existsSync(join(cwd, "other/trial"))).toBe(false)
})

test("experiment wrapper keeps logging after the agent disconnects both output pipes", async () => {
  const script = `console.log("step=1 loss=0.5")
setTimeout(() => {
  console.log("step=2 loss=0.25")
  console.error("finished training")
  setTimeout(() => console.log("step=3 loss=0.125"), 50)
}, 150)`
  const child = spawn(
    process.execPath,
    [cli, "track", folder, "--", process.execPath, "-e", script],
    { cwd },
  )
  const closed = once(child, "close")
  await once(child.stdout, "data")
  child.stdout.destroy()
  child.stderr.destroy()
  expect(await closed).toEqual([0, null])
  const log = await readFile(join(run, "pi-lab.log"), "utf8")
  expect(log).toContain("finished training")
  expect(log).toContain("step=3 loss=0.125")
  expect(await panelRun()).toMatchObject({
    status: "COMPLETED",
    metrics: [{ name: "loss", steps: [1, 2, 3], values: [0.5, 0.25, 0.125] }],
  })
})

test("experiment wrapper preserves tracked launch edits without copying secrets or later edits", async () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
  git("init", "-b", "main")
  for (const name of ["train.py", ".env", "config.py", "credentials.js", "other.py", "run.py"]) {
    await writeFile(join(cwd, name), "# initial\n")
  }
  git("add", ".")
  git("commit", "-m", "Initial")
  await writeFile(join(cwd, "train.py"), "rate=0.1\n")
  git("add", "train.py")
  await writeFile(join(cwd, "train.py"), "rate=0.1\nsteps=400\n")
  await writeFile(join(cwd, ".env"), "SHOULD_NOT_BE_RECORDED=yes\n")
  await writeFile(join(cwd, "credentials.js"), "const privateValue='SHOULD_NOT_BE_RECORDED'\n")
  await writeFile(join(cwd, "run.py"), "session_cookie='SHOULD_NOT_BE_RECORDED'\n")
  await writeFile(join(cwd, "config.py"), "API_KEY='SHOULD_NOT_BE_RECORDED'\n")
  await writeFile(join(cwd, "other.py"), "x=1\n".repeat(100000))
  await writeFile(join(cwd, "untracked.py"), "SHOULD_NOT_BE_RECORDED\n")
  const cmd = launch("require('node:fs').writeFileSync('train.py','after launch')")
  expect(cmd.status).toBe(0)
  const state = JSON.parse(await readFile(join(run, "pi-lab-run.json"), "utf8"))
  expect(state).toMatchObject({ cwd, commit: git("rev-parse", "HEAD"), dirty: true })
  const diff = await readFile(join(run, "pi-lab-changes.diff"), "utf8")
  expect(diff).toContain("+rate=0.1")
  expect(diff).toContain("+steps=400")
  expect(diff).not.toMatch(/SHOULD_NOT_BE_RECORDED|after launch|other.py/)
  expect(diff.length).toBeLessThan(256 * 1024)
})

test("experiment wrapper records a scratch job's submitted commit even without Git", async () => {
  const commit = "0123456789abcdef0123456789abcdef01234567"
  const launched = spawnSync(
    process.execPath,
    [cli, "track", folder, "--", process.execPath, "-e", "console.log(1)"],
    { cwd, encoding: "utf8", env: { ...process.env, PI_LAB_SOURCE_COMMIT: commit } },
  )
  expect(launched.status).toBe(0)
  expect(await panelRun()).toMatchObject({ commit, status: "COMPLETED" })
})

test("PI Lab can locate the optional experiment enhancement skill and parse its output example", async () => {
  const { findSkill } = await import("../trpc/workflows/planResearchSkill")
  const bundle = resolve("apps/desktop/resources/skills")
  const skill = await findSkill(
    "enhance-experiment-tracking",
    "Enhance experiment tracking",
    cwd,
    cwd,
    bundle,
  )
  const csv = skill.content.match(/```csv\n([\s\S]+?)```/)?.[1]
  if (!csv) throw Error("No sample experiment metrics")
  await mkdir(run, { recursive: true })
  await writeFile(join(run, "metrics.csv"), csv)
  expect((await panelRun()).metrics).toEqual([{ name: "loss", steps: [1, 2], values: [0.5, 0.25] }])
})

test("experiment wrapper forwards explicit NaN metrics at finite steps through the panel reader", async () => {
  const result = launch(`console.log("step=1 loss=0.5")
console.log("step=2 loss=nan accuracy=NaN")
console.log("epoch=3 validation=nAn")
console.log("step=NaN loss=1")
console.log("step=1e400 loss=2")`)
  expect(result.status).toBe(0)
  expect(await readFile(join(run, "pi-lab-metrics.csv"), "utf8")).toContain("2,loss,NaN")
  const sample = await panelRun()
  expect(sample.metrics).toEqual(
    expect.arrayContaining([
      { name: "loss", steps: [1], values: [0.5], hasNaN: true },
      { name: "accuracy", steps: [], values: [], hasNaN: true },
      { name: "validation", steps: [], values: [], hasNaN: true },
    ]),
  )
  expect(sample.result).toBe("loss NaN")
  const metrics = await readFile(join(run, "pi-lab-metrics.csv"), "utf8")
  expect(metrics.trim().split("\n")).toHaveLength(5)
})

test("experiment wrapper follows results linked from the private repo only, also in a worktree", async () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: main, encoding: "utf8" })
  const base = cwd
  const main = join(base, "demo")
  const own = join(base, "demo-private")
  await mkdir(main)
  await mkdir(join(own, "results"), { recursive: true })
  git("init", "-b", "main")
  git("commit", "--allow-empty", "-m", "Fixture")
  const tree = join(main, ".worktrees/x")
  git("worktree", "add", "-b", "x", tree)
  for (const [place, name] of [
    [main, "one"],
    [tree, "two"],
  ] as const) {
    await symlink(join(own, "results"), join(place, "results"))
    const result = spawnSync(
      process.execPath,
      [cli, "track", `results/trial/${name}`, "--", process.execPath, "-e", "console.log(1)"],
      { cwd: place, encoding: "utf8", timeout: 5000 },
    )
    expect(result.status, result.stderr).toBe(0)
    expect(
      JSON.parse(await readFile(join(own, "results/trial", name, "pi-lab-run.json"), "utf8")),
    ).toMatchObject({ status: "COMPLETED" })
  }
  await mkdir(join(base, "elsewhere"))
  await rm(join(main, "results"))
  await symlink(join(base, "elsewhere"), join(main, "results"))
  const refused = spawnSync(
    process.execPath,
    [cli, "track", folder, "--", process.execPath, "-e", "console.log(1)"],
    { cwd: main, encoding: "utf8", timeout: 5000 },
  )
  expect(refused.status).not.toBe(0)
  expect(refused.stderr).toContain("inside the project")
})
