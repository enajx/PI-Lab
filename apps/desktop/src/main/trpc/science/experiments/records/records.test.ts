import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import Database from "better-sqlite3"
import { afterEach, beforeEach, expect, test } from "vitest"
import { findRuns, readRun } from "./index"

let root: string
let results: string
let run: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-panel-records-"))
  results = join(root, "results")
  run = join(results, "group", "trial", "runs", "red")
  await mkdir(run, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

test("experiment records use Markdown ids or a custom structure and ignore symlinks", async () => {
  await writeFile(join(run, "metrics.csv"), "step,loss\n1,0.4\n")
  await writeFile(join(root, "other.csv"), "step,loss\n1,9\n")
  await symlink(join(root, "other.csv"), join(run, "linked.csv"))
  await symlink(root, join(results, "link"))
  expect(await findRuns(results, "auto", ["trial"])).toMatchObject([
    { experiment: "trial", run: "red", records: ["metrics.csv"] },
  ])
  expect(await findRuns(results, "*/{experiment}/runs/{run}", [])).toMatchObject([
    { experiment: "trial", run: "red", records: ["metrics.csv"] },
  ])
  expect(await findRuns(results, "other/{experiment}/runs/{run}", [])).toEqual([])
})

/** Read the real run folder again to reflect writes while the panel is open. */
async function latest() {
  const [found] = await findRuns(results, "auto", ["trial"])
  if (!found) throw new Error("Expected a run")
  return readRun(found)
}

test("experiment records follow a growing CSV and preserve run details and the latest point", async () => {
  const csv = join(run, "metrics.csv")
  await writeFile(csv, "step,loss\n1,0.9\n2,0.45\n")
  await writeFile(
    join(run, "run.json"),
    JSON.stringify({
      status: "running",
      startedAt: "2026-01-01T12:00:00Z",
      server: "local",
      phases: ["train", "eval"],
      commit: "abc123",
      branch: "main",
      command: "python train.py",
      code: "train.py",
    }),
  )
  expect(await latest()).toMatchObject({
    name: "red",
    status: "RUNNING",
    startedAt: Date.parse("2026-01-01T12:00:00Z"),
    server: "local",
    phases: ["train", "eval"],
    commit: "abc123",
    branch: "main",
    command: "python train.py",
    code: "train.py",
    metrics: [{ name: "loss", steps: [1, 2], values: [0.9, 0.45] }],
  })
  await appendFile(csv, Array.from({ length: 5000 }, (_, i) => `${i + 3},${i}\n`).join(""))
  const metric = (await latest()).metrics[0]
  expect(metric?.values.length).toBeLessThanOrEqual(512)
  expect(metric?.values.at(-1)).toEqual(4999)
  expect(metric?.steps.at(-1)).toEqual(5002)
})

test("experiment records read wide and long SQLite metrics including a live snapshot", async () => {
  const db = new Database(join(run, "run.db"))
  db.exec("CREATE TABLE train(step, loss); INSERT INTO train VALUES(1,0.9),(2,0.6);")
  db.close()
  expect((await latest()).metrics).toMatchObject([
    { name: "loss", steps: [1, 2], values: [0.9, 0.6] },
  ])
  const snapshot = new Database(join(run, "run.snapshot.db"))
  snapshot.exec(`CREATE TABLE events(x,n,v);
    INSERT INTO events VALUES(2,'loss',0.4),(3,'loss',0.3);
    CREATE VIEW tracker_metrics AS SELECT x AS step,n AS name,v AS value FROM events;
    CREATE VIEW tracker_status AS SELECT 'completed' AS status,100 AS started_at,140 AS finished_at;
    CREATE VIEW tracker_config AS SELECT 'commit' AS key,'abc123' AS value;`)
  snapshot.close()
  await writeFile(join(run, "run.heartbeat"), "")
  expect(await latest()).toMatchObject({
    status: "COMPLETED",
    duration: 40,
    commit: "abc123",
    metrics: [{ name: "loss", steps: [2, 3], values: [0.4, 0.3] }],
  })
})

test("experiment records read NumPy, TSV and whitespace files and report unreadable data", async () => {
  const npy = Buffer.alloc(96)
  npy.write("\x93NUMPY\x01\x00", "latin1")
  npy.writeUInt16LE(70, 8)
  npy.write(`${"{'descr': '<f8', 'fortran_order': False, 'shape': (2,), }".padEnd(69)}\n`, 10)
  npy.writeDoubleLE(0.5, 80)
  npy.writeDoubleLE(0.2, 88)
  await writeFile(join(run, "loss.npy"), npy)
  await writeFile(join(run, "data.tsv"), "epoch\tacc\n0\t50\n1\t60\n")
  await writeFile(join(run, "raw.dat"), "0 2\n1 3\n")
  await writeFile(join(run, "bad.db"), "not a database")
  const sample = await latest()
  expect(sample.metrics).toEqual(
    expect.arrayContaining([
      { name: "loss", steps: [0, 1], values: [0.5, 0.2] },
      { name: "acc", steps: [0, 1], values: [50, 60] },
      expect.objectContaining({ steps: [0, 1], values: [2, 3] }),
    ]),
  )
  expect(sample.warnings?.join(" ")).toContain("bad.db")
})

test("experiment records include a wrapper run before and after the first metric", async () => {
  await writeFile(join(run, "pi-lab-run.json"), JSON.stringify({ status: "RUNNING" }))
  expect(await latest()).toMatchObject({ name: "red", status: "RUNNING", metrics: [] })
  await writeFile(
    join(run, "pi-lab-metrics.csv"),
    "step,key,value\n1,loss,0.5\n1,acc,0.4\n2,loss,0.1\n",
  )
  expect((await latest()).metrics).toMatchObject([
    { name: "loss", values: [0.5, 0.1] },
    { name: "acc", values: [0.4] },
  ])
})

test("experiment records run in the Analysis worker and flag stale wrappers", async () => {
  const { runPreviewJob } = await import("../../analysis/previewWorker")
  await writeFile(
    join(run, "pi-lab-run.json"),
    JSON.stringify({ status: "RUNNING", heartbeat: Date.now() - 150000 }),
  )
  const [request] = await findRuns(results, "auto", ["trial"])
  if (!request) throw new Error("Expected a run")
  expect(await runPreviewJob({ op: "experimentRun", request })).toMatchObject({
    name: "red",
    status: "STALLED",
  })
})

test("experiment records check status and recency without opening metrics", async () => {
  const { readRunSummary } = await import("./index")
  const startedAt = Date.now() - 300000
  await writeFile(
    join(run, "summary.json"),
    JSON.stringify({ status: "RUNNING", started_at: startedAt / 1000 }),
  )
  await writeFile(join(run, "run.heartbeat"), JSON.stringify({ interval: 30, t: startedAt / 1000 }))
  await writeFile(join(run, "bad.db"), "not a database")
  const [found] = await findRuns(results, "auto", ["trial"])
  if (!found) throw new Error("Expected a run")
  const summary = await readRunSummary(found)
  expect(summary).toMatchObject({ startedAt, status: "STALLED" })
  expect(summary.warnings ?? []).toEqual([])
  await writeFile(join(run, ".pilab-exit"), "1\n")
  expect(
    await readRunSummary({ ...found, records: [...found.records, ".pilab-exit"] }),
  ).toMatchObject({ status: "FAILED" })
})

test("experiment records keep wrapper timestamps and heartbeat despite malformed metadata", async () => {
  const { readRunSummary } = await import("./index")
  await writeFile(join(run, "summary.json"), "{")
  await writeFile(join(run, "run.heartbeat"), "invalid")
  await writeFile(join(run, "run.json"), "invalid")
  const startedAt = Date.now() - 300000
  await writeFile(
    join(run, "pi-lab-run.json"),
    JSON.stringify({
      status: "RUNNING",
      startedAt: new Date(startedAt).toISOString(),
      heartbeat: new Date(Date.now() - 150000).toISOString(),
    }),
  )
  const [found] = await findRuns(results, "auto", ["trial"])
  if (!found) throw new Error("Expected a run")
  const summary = await readRunSummary(found)
  expect(summary).toMatchObject({ startedAt, status: "STALLED" })
  expect(summary.warnings).toHaveLength(3)
})

test("experiment records retain wrapper status and metric in a folder with many records", async () => {
  const numerous = Array.from({ length: 65 }, (_, i) => `aux${i}.csv`)
  await Promise.all(numerous.map((file) => writeFile(join(run, file), "step,x\n1,0\n")))
  await writeFile(join(run, "pi-lab-run.json"), JSON.stringify({ status: "RUNNING" }))
  await writeFile(join(run, "pi-lab-metrics.csv"), "step,key,value\n1,loss,0.3\n")
  const sample = await latest()
  expect(sample.status).toBe("RUNNING")
  expect(sample.metrics[0]?.name).toBe("loss")
  expect(sample.warnings?.length).toBeGreaterThan(0)
})

test("experiment records still show metrics when the run has more than 32 series", async () => {
  const labels = Array.from({ length: 40 }, (_, i) => `score${i}`)
  await writeFile(
    join(run, "wide.csv"),
    `step,${labels.join(",")}\n1,${labels.map((_, i) => i).join(",")}\n`,
  )
  const sample = await latest()
  expect(sample.metrics).toHaveLength(32)
  expect(sample.metrics[0]).toEqual({ name: "score0", steps: [1], values: [0] })
  expect(sample.warnings?.join(" ")).toMatch(/32/)
})

test("experiment records measure remote heartbeat age at the last sync", async () => {
  const { readRunSummary } = await import("./index")
  const observedAt = Date.now() - 600000
  await writeFile(
    join(run, "pi-lab-run.json"),
    JSON.stringify({
      status: "RUNNING",
      heartbeat: new Date(observedAt - 10000).toISOString(),
    }),
  )
  const [found] = await findRuns(results, "auto", ["trial"])
  if (!found) throw new Error("Expected a run")
  expect((await readRunSummary({ ...found, observedAt })).status).toBe("RUNNING")
  expect((await readRun({ ...found, observedAt: observedAt + 121000 })).status).toBe("STALLED")
})
