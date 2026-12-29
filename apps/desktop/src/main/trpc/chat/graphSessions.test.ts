import { execFileSync } from "node:child_process"
import { join } from "node:path"
import {
  agentSessions,
  resolveChatMigrationsDir,
  runChatMigrations,
  workspaces,
} from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import { expect, test } from "vitest"
import { saveEvents } from "../../chat/chatStore"
import { createHarness } from "../testHarness"

test("chat.graphSessions names live sessions by their saved chat, with the task and the checked-out branch", async ({
  onTestFinished,
}) => {
  const h = await createHarness([], {})
  onTestFinished(() => h.dispose())
  const { id: projectId } = await h.caller.projects.open({ path: h.repoDir })
  const db = runChatMigrations(join(h.dataDir, "chats.db"), resolveChatMigrationsDir(), null).sqlite
  onTestFinished(() => {
    db.close()
  })
  h.context.chat = { database: db, currentConversation: () => null } as never
  h.db
    .insert(workspaces)
    .values({ id: "w", projectId, kind: "branch", name: "main", branch: "stale" })
    .run()
  h.db
    .insert(agentSessions)
    .values([
      { sessionId: "named", projectId, agentId: "codex", conversationId: "c1", workspaceId: "w" },
      { sessionId: "blank", projectId, agentId: "codex", taskRelPath: "TODO.md", taskId: "7" },
      { sessionId: "over", projectId, agentId: "codex", state: "exited" },
    ])
    .run()
  saveEvents(
    db,
    {
      agentId: "codex",
      conversationId: "c1",
      projectId,
      projectPath: h.repoDir,
      sessionId: "named",
      taskId: null,
      taskRelPath: null,
      workingDir: h.repoDir,
      transcriptPath: join(h.dataDir, "c1.jsonl"),
      source: "pi-lab",
      sourceApp: null,
    },
    [{ type: "user", id: "one", text: "Plot the synthetic data", at: 1 }],
  )
  execFileSync("git", ["-C", h.repoDir, "checkout", "-q", "-b", "study"])

  const rows = await h.caller.chat.graphSessions({ branches: true })
  expect(rows.sort((a, b) => a.sessionId.localeCompare(b.sessionId))).toEqual([
    { sessionId: "blank", title: null, taskRelPath: "TODO.md", taskId: "7", branch: null },
    {
      sessionId: "named",
      title: "Plot the synthetic data",
      taskRelPath: null,
      taskId: null,
      branch: "study",
    },
  ])
  // Git runs only when the branches are shown.
  const plain = await h.caller.chat.graphSessions({ branches: false })
  expect(plain.map((row) => row.branch)).toEqual([null, null])

  // Names are optional: a server without saved chats still lists its sessions.
  h.context.chat = undefined as never
  h.db.delete(agentSessions).where(eq(agentSessions.sessionId, "blank")).run()
  expect(await h.caller.chat.graphSessions({ branches: false })).toEqual([
    { sessionId: "named", title: null, taskRelPath: null, taskId: null, branch: null },
  ])
})
