import { copyFile, mkdir, readFile, symlink } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness
let projectId: string
const relPath = "results/trial/run/runs.db"
const fixture = join(__dirname, "__fixtures__/data/runs.db")
beforeEach(async () => {
  h = await createHarness()
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  await mkdir(join(h.repoDir, "results/trial/run"), { recursive: true })
  await copyFile(fixture, join(h.repoDir, relPath))
})
afterEach(async () => {
  await h.dispose()
})

test("Analysis SQL executes one read-only query and shows a bounded sample", async () => {
  const query = (sql: string) => h.caller.science.analysis.sqlQuery({ projectId, relPath, sql })
  expect(
    await query(
      "WITH best AS (SELECT min(loss) loss FROM metrics) SELECT loss, 'a;b' AS label FROM best;",
    ),
  ).toMatchObject({
    headers: ["loss", "label"],
    rows: [["0.02", "a;b"]],
    truncated: false,
  })
  const large = await query("SELECT a.step,b.step FROM metrics a CROSS JOIN metrics b")
  expect(large.truncated).toBe(true)
  expect(large.rows.length).toBeLessThanOrEqual(500)
  expect(large.rows[0]).toHaveLength(2)
  expect((await query("SELECT * FROM metrics WHERE 0")).headers).toEqual(["step", "loss", "acc"])
})

test("Analysis SQL refuses writes, multiple statements, extensions, side files and linked databases", async () => {
  const query = (sql: string) => h.caller.science.analysis.sqlQuery({ projectId, relPath, sql })
  for (const sql of [
    "DELETE FROM metrics RETURNING *",
    "WITH x AS (SELECT 1) UPDATE metrics SET loss=2",
    "PRAGMA query_only=OFF",
    "SELECT 1; SELECT 2",
    "SELECT load_extension('sample')",
    "ATTACH DATABASE ':memory:' AS other",
    "SELECT * FROM pragma_database_list",
  ]) {
    await expect(query(sql)).rejects.toThrow(/read-only|authoriz|permitted|one statement/i)
  }
  expect(await readFile(join(h.repoDir, relPath))).toEqual(await readFile(fixture))
  await symlink(fixture, join(h.repoDir, "results/trial/run/runs.db-wal"))
  await expect(query("SELECT * FROM metrics")).rejects.toThrow(/regular SQLite files/)
  await symlink(fixture, join(h.repoDir, "linked.db"))
  await expect(
    h.caller.science.analysis.sqlQuery({
      projectId,
      relPath: "linked.db",
      sql: "SELECT * FROM metrics",
    }),
  ).rejects.toThrow()
})

test("Analysis SQL stops runaway queries and can query again afterwards", async () => {
  const query = (sql: string) => h.caller.science.analysis.sqlQuery({ projectId, relPath, sql })
  await expect(
    query(
      "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq) SELECT sum(n) FROM seq",
    ),
  ).rejects.toThrow(/time limit/)
  expect((await query("SELECT count(*) FROM metrics")).rows).toEqual([["50"]])
}, 10000)
