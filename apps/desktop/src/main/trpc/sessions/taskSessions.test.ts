// Agent sessions started for a TODO item: createCaller over a temp SQLite DB
// with real migrations, a real temp git repo and an in-process pty-daemon with
// a fake long-lived agent. No real agent CLI starts.
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { agentSessions } from "@pi-lab/local-db"
import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { runGit } from "../../git"
import { createHarness, type Harness, LONG_FAKE_AGENT, makeRepo } from "../testHarness"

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

  test("a renamed task file keeps its linked agent in this project only", async () => {
    const { id: workspaceId } = await h.caller.workspaces.ensureMain({ projectId })
    await writeFile(join(h.repoDir, "Tasks.md"), "- [ ] Example #id/abc123\n")
    await h.caller.projects.setDocumentPath({ id: projectId, kind: "tasks", relPath: "Tasks.md" })
    const other = await h.caller.projects.open({ path: await makeRepo(h.dataDir) })
    const launch = {
      agentId: LONG_FAKE_AGENT.id,
      origin: "project",
      task: { relPath: "Tasks.md", id: "abc123" },
    } as const
    // Worktree sessions also track their task in the project's main checkout.
    const linked = await h.caller.sessions.start({
      ...launch,
      projectId,
      workspaceMode: "worktree",
    })
    const separate = await h.caller.sessions.start({
      ...launch,
      projectId: other.id,
      workspaceMode: "main",
    })

    await h.caller.files.rename({ workspaceId, relPath: "Tasks.md", newRelPath: "Work.md" })
    expect(await h.caller.sessions.taskSessions()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: linked.sessionId,
          taskRelPath: "Work.md",
          live: true,
        }),
        expect.objectContaining({ sessionId: separate.sessionId, taskRelPath: "Tasks.md" }),
      ]),
    )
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

describe("sessions.linkTask", () => {
  async function startPlain(project: string): Promise<string> {
    const started = await h.caller.sessions.start({
      projectId: project,
      agentId: LONG_FAKE_AGENT.id,
      origin: "project",
      workspaceMode: "main",
    })
    return started.sessionId
  }

  test("links a running session to a task, with the checkout's HEAD as base commit", async () => {
    const head = (await runGit(h.repoDir, ["rev-parse", "HEAD"])).stdout.trim()
    const sessionId = await startPlain(projectId)
    expect(await h.caller.sessions.taskSessions()).toEqual([])
    await h.caller.sessions.linkTask({
      projectId,
      sessionId,
      task: { relPath: "TODO.md", id: "abc123" },
    })
    expect(await h.caller.sessions.taskSessions()).toEqual([
      expect.objectContaining({
        sessionId,
        taskRelPath: "TODO.md",
        taskId: "abc123",
        baseCommit: head,
        live: true,
      }),
    ])
  })

  test("keeps the base commit the session already has", async () => {
    const sessionId = await startPlain(projectId)
    h.db
      .update(agentSessions)
      .set({ taskBaseCommit: "old-base" })
      .where(eq(agentSessions.sessionId, sessionId))
      .run()
    await h.caller.sessions.linkTask({
      projectId,
      sessionId,
      task: { relPath: "TODO.md", id: "x" },
    })
    const [listed] = await h.caller.sessions.taskSessions()
    expect(listed?.baseCommit).toBe("old-base")
  })

  test("refuses an exited session, an unknown session and another project's session", async () => {
    const sessionId = await startPlain(projectId)
    const task = { relPath: "TODO.md", id: "abc123" }
    h.db
      .update(agentSessions)
      .set({ state: "exited" })
      .where(eq(agentSessions.sessionId, sessionId))
      .run()
    await expect(h.caller.sessions.linkTask({ projectId, sessionId, task })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
    await expect(
      h.caller.sessions.linkTask({ projectId, sessionId: "nope", task }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })

    const otherRepo = await makeRepo(h.dataDir)
    const other = await h.caller.projects.open({ path: otherRepo })
    const otherSession = await startPlain(other.id)
    await expect(
      h.caller.sessions.linkTask({ projectId, sessionId: otherSession, task }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(await h.caller.sessions.taskSessions()).toEqual([])
  })
})
