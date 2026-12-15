// Agent sessions started for a TODO item: createCaller over a temp SQLite DB
// with real migrations, a real temp git repo and an in-process pty-daemon with
// a fake long-lived agent. No real agent CLI starts.
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { runGit } from "../../git"
import { createHarness, type Harness, LONG_FAKE_AGENT } from "../testHarness"

let h: Harness
let projectId: string

beforeEach(async () => {
  h = await createHarness([LONG_FAKE_AGENT], {})
  const project = await h.caller.projects.open({ path: h.repoDir })
  projectId = project.id
})

afterEach(async () => {
  await h.dispose()
})

describe("sessions started for a TODO item", () => {
  test("the session stores its task and the commit it started from, and is listed for that task", async () => {
    const head = (await runGit(h.repoDir, ["rev-parse", "HEAD"])).stdout.trim()
    const started = await h.caller.sessions.start({
      projectId,
      agentId: LONG_FAKE_AGENT.id,
      origin: "project",
      workspaceMode: "main",
      prompt: "Work on the task",
      task: { relPath: "TODO.md", id: "abc123" },
    })
    const listed = await h.caller.sessions.taskSessions()
    expect(listed).toEqual([
      expect.objectContaining({
        sessionId: started.sessionId,
        projectId,
        workspaceId: started.workspaceId,
        agentId: LONG_FAKE_AGENT.id,
        taskRelPath: "TODO.md",
        taskId: "abc123",
        baseCommit: head,
        live: true,
      }),
    ])
  })

  test("a session started without a task is not listed", async () => {
    await h.caller.sessions.start({
      projectId,
      agentId: LONG_FAKE_AGENT.id,
      origin: "project",
      workspaceMode: "main",
    })
    expect(await h.caller.sessions.taskSessions()).toEqual([])
  })
})
