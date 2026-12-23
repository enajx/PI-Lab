import { agentSessions } from "@pi-lab/local-db"
import { expect, test } from "vitest"
import { AgentRestarts } from "../trpc/sessions/restart"
import { createHarness } from "../trpc/testHarness"

test("structured sessions never trigger PTY restart or daemon status queries", async ({
  onTestFinished,
}) => {
  const h = await createHarness([])
  onTestFinished(() => h.dispose())
  const project = await h.caller.projects.open({ path: h.repoDir })
  const ctx = h.context
  const checked: string[] = []
  ctx.sessionState = async (id) => {
    checked.push(id)
    return "gone"
  }
  const sessionId = "structured:one"
  await ctx.activityMonitor.track({
    sessionId,
    origin: "project",
    projectId: project.id,
    workspaceId: null,
    agentId: "codex",
    workflowRunId: null,
    turnArmed: true,
    cols: 80,
    rows: 24,
  })
  const restarts = new AgentRestarts()
  expect(await restarts.outcome(ctx, sessionId)).toEqual({ outcome: "pending" })
  ctx.db.update(agentSessions).set({ state: "exited", endReason: "gone" }).run()
  await restarts.restartAll(ctx)
  expect(await restarts.outcome(ctx, sessionId)).toEqual({ outcome: "none" })
  expect(checked).toEqual([])
  expect(ctx.db.select().from(agentSessions).get()?.restoreOutcome).toBeNull()
})
