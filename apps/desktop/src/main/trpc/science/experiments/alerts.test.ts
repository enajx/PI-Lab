import { getSettingsOrDefaults } from "@pi-lab/local-db"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  NotificationFeed,
  type NotificationStreamMessage,
} from "../../../../server/notificationFeed"
import { notificationStreamMessageSchema } from "../../../../shared/clientApi"
import type { ExperimentItem } from "../../../../shared/experimentPanel"
import { createHarness, type Harness } from "../../testHarness"
import { notifyExperimentAlerts } from "./alerts"

let h: Harness
let projectId: string
let messages: NotificationStreamMessage[]
let feed: NotificationFeed
let muted: boolean

/** Start a real notification feed with a synthetic client and the original data directory. */
function connect() {
  feed = new NotificationFeed(
    h.dataDir,
    () => ({ ...getSettingsOrDefaults(h.db).notifications, muted }),
    false,
  )
  feed.subscribe((msg) => messages.push(notificationStreamMessageSchema.parse(msg)))
  h.context.notificationService = feed
}

beforeEach(async () => {
  h = await createHarness()
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  messages = []
  muted = false
  connect()
})
afterEach(async () => {
  feed.dispose()
  await h.dispose()
})

const options = { completed: true, failed: true, stalled: true, rules: [] }
function sample(status: string, value: number): ExperimentItem {
  return {
    id: "trial",
    title: "Trial",
    status: "RUNNING",
    description: "",
    server: "local",
    parents: [],
    branch: "",
    commit: "",
    parentBranch: "",
    created: "",
    command: "",
    code: "",
    runs: [
      {
        name: "seed",
        status,
        server: "local",
        startedAt: 1,
        finishedAt: null,
        mtime: 1,
        duration: null,
        phases: [],
        result: "",
        branch: "",
        commit: "",
        code: "",
        command: "",
        metrics: [{ name: "loss", steps: [1], values: [value] }],
      },
    ],
  }
}

test("project alerts ignore history and stale Markdown, group changes and remember them over a restart", async () => {
  const api = h.caller.science.experiments
  const load = vi.fn(async () => undefined)
  const poll = (item: ExperimentItem) => notifyExperimentAlerts(h.context, projectId, [item], load)
  const run = sample("RUNNING", 1)
  expect(await api.alerts({ projectId })).toEqual({
    completed: false,
    failed: false,
    stalled: false,
    rules: [],
  })
  await poll(run)
  await poll(sample("COMPLETED", 1))
  expect(messages).toEqual([])
  await api.saveAlerts({ projectId, settings: options })
  const past = sample("COMPLETED", 1)
  past.id = "old"
  await poll(past)
  await poll({ ...run, status: "FAILED" })
  expect(messages).toEqual([])
  await poll(sample("STALLED", 1))
  await poll(sample("RUNNING", 1))
  await poll(sample("STALLED", 1))
  expect(messages).toHaveLength(1)
  feed.dispose()
  connect()
  await poll(sample("STALLED", 1))
  expect(messages).toHaveLength(1)
  muted = true
  const completed = sample("COMPLETED", 1)
  const source = run.runs[0]
  if (!source) throw Error("Missing fixture run")
  completed.runs.push({ ...source, status: "FAILED", name: "new", mtime: Date.now() + 1 })
  await poll(completed)
  expect(messages).toHaveLength(2)
  expect(messages[1]).toMatchObject({
    banner: false,
    event: {
      kind: "info",
      request: { eventType: "experiment", target: { type: "experiment", projectId } },
    },
  })
  expect(feed.history()[0]?.request.body).toMatch(/completed.*failed/is)
  expect(load).not.toHaveBeenCalled()
})

test("project alerts check latest metric values once per rule, including NaN, and stop when disabled", async () => {
  const api = h.caller.science.experiments
  const rules = [
    { metric: "loss", op: "below", value: 0.1 },
    { metric: "loss", op: "above", value: 5 },
    { metric: "loss", op: "nan", value: null },
  ] as const
  await api.saveAlerts({ projectId, settings: { ...options, rules: [...rules] } })
  expect((await api.alerts({ projectId })).rules).toEqual(rules)
  for (const [i, value] of [1, 0.01, 0.02, 6, 9, null, null].entries()) {
    const active = sample("RUNNING", value ?? 1)
    const run = active.runs[0]
    const metric = run?.metrics[0]
    if (!run || !metric) throw Error("Missing fixture metric")
    run.mtime = i + 1
    if (value === null) metric.hasNaN = true
    await notifyExperimentAlerts(h.context, projectId, [active], async () => active)
  }
  expect(messages).toHaveLength(3)
  expect(feed.history()[0]?.request.body).toContain("NaN")
  await api.saveAlerts({
    projectId,
    settings: { completed: false, failed: false, stalled: false, rules: [] },
  })
  await notifyExperimentAlerts(
    h.context,
    projectId,
    [sample("COMPLETED", 0.1)],
    async () => undefined,
  )
  expect(messages).toHaveLength(3)
})

test("project alerts follow scheduler transitions before remote records arrive", async () => {
  await h.caller.science.experiments.saveAlerts({ projectId, settings: options })
  for (const observedStatus of ["PENDING", "RUNNING", "FAILED", "FAILED"]) {
    const item: ExperimentItem = {
      ...sample("RUNNING", 1),
      server: "cluster (job 123)",
      observedStatus,
      observedSource: "Scheduler",
      runs: [],
    }
    await notifyExperimentAlerts(h.context, projectId, [item], async () => item)
  }
  expect(messages).toHaveLength(1)
  expect(feed.history()[0]?.request.body).toContain("failed")
})

test("project alerts collapse Slurm failures and delayed matching run failures into one notice, with a run fallback", async () => {
  await h.caller.science.experiments.saveAlerts({ projectId, settings: options })
  const poll = (item: ExperimentItem) =>
    notifyExperimentAlerts(h.context, projectId, [item], async () => item)
  for (const reason of [
    "OUT_OF_MEMORY",
    "TIMEOUT",
    "NODE_FAIL",
    "BOOT_FAIL",
    "DEADLINE",
    "FAILED",
  ]) {
    const job: ExperimentItem = {
      ...sample("RUNNING", 1),
      id: reason,
      server: "cluster (job 123)",
      observedStatus: "RUNNING",
      observedSource: "Scheduler",
    }
    const finished = { ...job, observedStatus: reason }
    const final = { ...finished, runs: sample("FAILED", 1).runs }
    const before = messages.length
    await poll(job)
    await poll(finished)
    await poll(final)
    await poll({ ...final, observedStatus: "FAILED" })
    await poll({
      ...final,
      observedSource: "Latest run",
      runs: final.runs.map((run) => ({ ...run, mtime: 3 })),
    })
    expect(messages.length - before, reason).toBe(1)
    expect(feed.history()[0]?.request.body).toContain(reason.toLowerCase())
  }
  const before = messages.length
  await poll(sample("RUNNING", 1))
  await poll(sample("FAILED", 1))
  await poll(sample("FAILED", 1))
  expect(messages.length - before).toBe(1)
})

test("project alerts notify once if a short job and its records both finished between polls", async () => {
  await h.caller.science.experiments.saveAlerts({ projectId, settings: options })
  const item: ExperimentItem = {
    ...sample("FAILED", 1),
    server: "cluster (job 123)",
    observedStatus: "OUT_OF_MEMORY",
    observedSource: "Scheduler",
  }
  item.runs = item.runs.map((run) => ({ ...run, mtime: Date.now() + 1 }))
  for (const run of [item, item])
    await notifyExperimentAlerts(h.context, projectId, [run], async () => undefined)
  expect(messages).toHaveLength(1)
  expect(feed.history()[0]?.request.body).toContain("out_of_memory")
})
