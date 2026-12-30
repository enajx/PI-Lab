import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import type { ExperimentItem } from "../../../../shared/experimentPanel"
import { runGit } from "../../../git/runGit"
import { inspectRun } from "./inspect"

let project: string
let runDir: string
const item: ExperimentItem = {
  id: "trial",
  title: "Trial",
  status: "RUNNING",
  description: "",
  parents: [],
  runs: [],
  server: "local",
  branch: "",
  commit: "",
  parentBranch: "",
  created: "",
  command: "",
  code: "train.py",
}

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "experiment-inspect-"))
  runDir = join(project, "run")
  await mkdir(runDir)
})
afterEach(async () => {
  await rm(project, { recursive: true, force: true })
})

test("Code and Diff use the recorded commit, not later edits, and compare the parent branch", async () => {
  const git = async (...args: string[]) => (await runGit(project, args)).stdout.trim()
  await git("init", "-b", "main")
  const path = join(project, item.code)
  await writeFile(path, "initial\n")
  await git("add", item.code)
  await git("commit", "-m", "Initial")
  const first = await git("rev-parse", "HEAD")
  expect(await inspectRun(project, { ...item, commit: first }, undefined, null, "Diff")).toContain(
    "+initial",
  )
  await git("switch", "-c", "trial")
  await writeFile(path, "intermediate\n")
  await git("commit", "-am", "First change")
  await writeFile(path, "recorded\n")
  await git("commit", "-am", "Second change")
  const experiment = { ...item, parentBranch: "main", commit: await git("rev-parse", "HEAD") }
  await writeFile(path, "edited\n")
  const code = await inspectRun(project, experiment, undefined, null, "Code")
  expect(code).toContain("recorded")
  expect(code).not.toContain("edited")
  expect(await inspectRun(project, item, undefined, null, "Code")).toContain("edited")
  const diff = await inspectRun(project, experiment, undefined, null, "Diff")
  expect(diff).toContain("-initial")
  expect(diff).toContain("+recorded")
})

test("Logs read bounded tails, including the logs subfolder, without following symlinks", async () => {
  await writeFile(join(runDir, "run.log"), `start${"a".repeat(300000)}last output`)
  await mkdir(join(runDir, "logs"))
  await writeFile(join(runDir, "logs", "job.err"), "warning")
  await writeFile(join(project, "private"), "secret")
  await symlink(join(project, "private"), join(runDir, "extra.log"))
  const logs = await inspectRun(project, item, undefined, runDir, "Logs")
  expect(logs).toContain("last output")
  expect(logs).toContain("warning")
  expect(logs).not.toContain("start")
  expect(logs).not.toContain("secret")
  const link = join(project, "linked-run")
  await symlink(runDir, link)
  expect(await inspectRun(project, item, undefined, link, "Logs")).not.toContain("warning")
})

test("Code refuses escapes, hidden files and Git options in experiment metadata", async () => {
  await symlink(tmpdir(), join(project, "link"))
  for (const code of ["../outside.py", ".env", "link/outside.py"]) {
    await expect(inspectRun(project, { ...item, code }, undefined, null, "Code")).rejects.toThrow()
  }
  await expect(
    inspectRun(project, { ...item, commit: "--help" }, undefined, null, "Diff"),
  ).rejects.toThrow()
})

test("Diff presents launch changes without a checkout and refuses linked captures", async () => {
  const changes = join(runDir, "pi-lab-changes.diff")
  await writeFile(changes, "+epochs=40\n")
  const diff = await inspectRun(project, item, undefined, runDir, "Diff")
  expect(diff).toContain("+epochs=40")
  expect(diff).toContain("launch")
  await rm(changes)
  await writeFile(join(project, "outside"), "private")
  await symlink(join(project, "outside"), changes)
  await expect(inspectRun(project, item, undefined, runDir, "Diff")).rejects.toThrow()
})
