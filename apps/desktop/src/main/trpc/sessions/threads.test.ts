import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { agentSessions } from "@pi-lab/local-db"
import { expect, test } from "vitest"
import { createHarness } from "../testHarness"

test("thread transcripts only show a verified child of this live project session", async ({
  onTestFinished,
}) => {
  const h = await createHarness([], {
    getAgentLaunchEnvironment: async (): Promise<Record<string, string>> => ({ HOME: h.dataDir }),
  })
  onTestFinished(() => h.dispose())
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  const sessionId = "parent"
  h.db
    .insert(agentSessions)
    .values({
      sessionId,
      projectId,
      agentId: "claude-code",
      conversationId: "root",
      launchChoices: { model: "parent-model" },
    })
    .run()
  const dir = join(h.dataDir, ".claude/projects/example/root/subagents")
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, "agent-blue.meta.json"),
    JSON.stringify({ description: "Blue", spawnDepth: 1, persistent: false }),
  )
  await writeFile(
    join(dir, "agent-blue.jsonl"),
    `${JSON.stringify({
      type: "assistant",
      isSidechain: true,
      message: { model: "child-model", content: [{ type: "text", text: "Child reply" }] },
    })}\n`,
  )
  expect(await h.caller.sessions.threadModel({ projectId, sessionId })).toBe("parent-model")
  const [child] = await h.caller.sessions.subagents({ projectId })
  if (!child) throw Error("Child missing")
  expect(child).toMatchObject({ savedHistory: true, persistent: false })
  const input = { projectId, sessionId, childId: child.id }
  expect(await h.caller.sessions.threadModel(input)).toBe("child-model")
  expect(await h.caller.sessions.threadTranscript(input)).toMatchObject([
    { type: "assistant", text: "Child reply" },
  ])
  for (const other of [
    { projectId: "elsewhere" },
    { sessionId: "unknown" },
    { childId: "../other" },
  ]) {
    await expect(h.caller.sessions.threadTranscript({ ...input, ...other })).rejects.toThrow(
      "Thread unavailable",
    )
  }
})
