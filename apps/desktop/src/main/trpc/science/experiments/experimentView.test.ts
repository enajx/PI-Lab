import { expect, test } from "vitest"
import {
  experimentMachine,
  experimentStatus,
  isActiveStatus,
  machineOf,
} from "../../../../shared/experimentView"
import { hostFor } from "./remote/config"

test.each([
  ["Local Codex and tripper4", "tripper4"],
  ["Codex on tripper4", "tripper4"],
  ["Claude Code (local), ex3 (job 123, gpu)", "ex3"],
  ["local codex; cluster-a", "cluster-a"],
  ["codex-box", "codex-box"],
  ["local", "local"],
  ["Mac Mini", "Mac Mini"],
  ["`ex3` job 42", "ex3"],
  ["tripper4 + ex3", "tripper4"],
  ["Local (codex) and tripper4", "tripper4"],
  ["Codex local and tripper4", "tripper4"],
  ["Local Codex / tripper4", "tripper4"],
  ["Local Codex", ""],
  ["", ""],
])("the machine of %j is %j", (server, machine) => {
  expect(machineOf(server)).toBe(machine)
})

test.each([
  ["box (job 1)", "n013", "box"],
  ["box + ex3", "ex3", "ex3"],
  ["Local Codex", "n013", "n013"],
  ["", "n013", "n013"],
])("index %j with a run recorded on %j shows %j", (server, recorded, shown) => {
  expect(experimentMachine({ server, runs: [{ server: recorded }] })).toBe(shown)
})

test("a job that is starting or ending counts as active", () => {
  expect(["CONFIGURING", "COMPLETING", "FAILED"].map(isActiveStatus)).toEqual([true, true, false])
})

test.each([
  ["MANUAL", "COMPLETED", "COMPLETED"],
  ["COMPLETED", "RUNNING", "COMPLETED"],
  ["OUT_OF_MEMORY", "RUNNING", "OUT_OF_MEMORY"],
  ["MANUAL", "", "MANUAL"],
  [undefined, "PLANNED", "PLANNED"],
])("run status %j with index status %j is shown as %j", (observedStatus, status, shown) => {
  expect(experimentStatus({ observedStatus, status })).toBe(shown)
})

test("the scheduler host is found behind the agent that launched the run", () => {
  const hosts = { "worker-1": { ssh: "worker-1", scheduler: "slurm" as const } }
  expect(hostFor("Local Codex and worker-1 (job 42)", hosts)).toMatchObject({
    host: { ssh: "worker-1" },
    job: "42",
  })
  expect(hostFor("Local Codex", hosts)).toBeNull()
  expect(hostFor("local, worker-1", hosts)).toBeNull()
})
