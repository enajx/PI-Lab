import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { agentSessions } from "@pi-lab/local-db"
import Database from "better-sqlite3"
import { expect, test } from "vitest"
import { agyTranscriptPath } from "../../chat/agyHooks"
import { createHarness } from "../testHarness"

test("sessions.subagents follows only confirmed, project-local spawn links across providers", async ({
  onTestFinished,
}) => {
  const h = await createHarness([], {
    getAgentLaunchEnvironment: async (): Promise<Record<string, string>> => ({ HOME: h.dataDir }),
  })
  onTestFinished(() => h.dispose())
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  for (const agentId of ["claude-code", "gemini", "codex"]) {
    h.db
      .insert(agentSessions)
      .values({ sessionId: agentId, projectId, agentId, conversationId: "root" })
      .run()
  }
  const dir = join(h.dataDir, ".claude/projects/example/root/subagents")
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, "agent-blue.meta.json"),
    JSON.stringify({ description: "Blue", spawnDepth: 1, model: "synthetic", finished: true }),
  )
  await writeFile(
    join(dir, "agent-green.meta.json"),
    JSON.stringify({ description: "Green", parentAgentId: "blue", spawnDepth: 2 }),
  )
  await writeFile(join(dir, "agent-unknown.meta.json"), JSON.stringify({ spawnDepth: 2 }))
  const home = join(h.dataDir, ".codex")
  await mkdir(home)
  const db = new Database(join(home, "state_5.sqlite"))
  db.exec(`CREATE TABLE threads (id TEXT,agent_nickname TEXT,model TEXT,rollout_path TEXT);
 CREATE TABLE thread_spawn_edges (parent_thread_id TEXT,child_thread_id TEXT,status TEXT);
 INSERT INTO thread_spawn_edges VALUES ('root','blue','open'),('blue','green','open'),('elsewhere','red','open')`)
  db.close()
  for (const [caller, tool, result] of [
    ["root", "invoke_subagent", 'Created the following subagent:\n{ "conversationId": "blue" }'],
    ["blue", "swarm", '{"status":"added","name":"green","conversation_id":"green"}'],
    ["green", "define_subagent", '{"status":"added","conversation_id":"red"}'],
  ] as const) {
    const path = agyTranscriptPath(join(h.dataDir, ".gemini"), caller)
    await mkdir(join(path, ".."), { recursive: true })
    const pair = [
      { type: "PLANNER_RESPONSE", tool_calls: [{ name: "write_to_file" }, { name: tool }] },
      { type: "CODE_ACTION", status: "ERROR" },
      { type: "GENERIC", status: "DONE", content: result },
    ]
    await writeFile(path, [...pair, ...pair].map((x) => JSON.stringify(x)).join("\n"))
  }
  const rows = await h.caller.sessions.subagents({ projectId })
  const { visibleSubagents } = await import("../../../shared/subagents")
  expect(visibleSubagents(rows, false)).toHaveLength(3)
  expect(visibleSubagents(rows, true)).toHaveLength(6)
  for (const sessionId of ["claude-code", "gemini", "codex"]) {
    const [first, second] = rows.filter((x) => x.sessionId === sessionId)
    expect(first).toMatchObject({ parentId: sessionId, depth: 1 })
    expect(second).toMatchObject({ parentId: first?.id, depth: 2 })
    expect(first).not.toHaveProperty("transcriptPath")
    if (sessionId === "claude-code")
      expect(first).toMatchObject({ name: "Blue", status: "idle", model: "synthetic" })
  }
  expect(await h.caller.sessions.subagents({ projectId: "other" })).toEqual([])
})
