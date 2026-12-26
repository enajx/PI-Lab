// Review of an agent's work on a TODO item: createCaller over a temp SQLite DB
// with real migrations, a real temp git repo and an in-process pty-daemon with
// a fake long-lived agent. The agent's turn ending is given to the activity
// registry as the Stop hook would give it; no real agent CLI starts.
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { runGit } from "../../../git"
import { createHarness, type Harness, LONG_FAKE_AGENT } from "../../testHarness"
import { workspaceWorkingDir } from "../../workspaces"
import { watchTaskReviews } from "./review"

let h: Harness
let projectId: string
let stopWatch: () => void

const TODO = ["# TODO", "", "- [~] Sweep learning rates #id/t1 #status/wip #owner/x", ""].join("\n")

beforeEach(async () => {
  h = await createHarness([LONG_FAKE_AGENT], {})
  await writeFile(join(h.repoDir, "TODO.md"), TODO)
  await writeFile(join(h.repoDir, "train.py"), "print('v1')\n")
  await runGit(h.repoDir, ["add", "."])
  await runGit(h.repoDir, [
    "-c",
    "user.name=PI Lab Test",
    "-c",
    "user.email=test@pi-lab.local",
    "commit",
    "-qm",
    "fixture",
  ])
  const project = await h.caller.projects.open({ path: h.repoDir })
  projectId = project.id
  lastMessage = "Plotted the loss curves in loss.png."
  stopWatch = watch()
})

/** The agent's last text message, as the chat view reads it from its transcript. */
let lastMessage: string | null

function watch(): () => void {
  return watchTaskReviews({
    registry: h.activityRegistry,
    db: h.db,
    lastMessage: async () => lastMessage,
    logger: { warn: (message) => console.warn(message) },
  })
}

afterEach(async () => {
  stopWatch()
  await h.dispose()
})

async function startOnTask(): Promise<string> {
  const started = await h.caller.sessions.start({
    projectId,
    agentId: LONG_FAKE_AGENT.id,
    origin: "project",
    workspaceMode: "main",
    prompt: "Work on the task",
    task: { relPath: "TODO.md", id: "t1" },
  })
  return started.sessionId
}

/** The agent's turn ends as Done, as its Stop hook reports it. */
function endTurn(sessionId: string): void {
  h.activityRegistry.observeHook(sessionId, { state: "working" })
  h.activityRegistry.observeHook(sessionId, { state: "done" })
}

async function poll(read: () => Promise<string>, expected: RegExp): Promise<void> {
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    if (expected.test(await read())) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Never matched ${expected}: ${await read()}`)
}

const todoText = () => readFile(join(h.repoDir, "TODO.md"), "utf8")

describe("waiting for review", () => {
  test("a task session that ends its turn as Done puts the task in review", async () => {
    const sessionId = await startOnTask()
    endTurn(sessionId)
    await poll(todoText, /- \[~\] Sweep learning rates #id\/t1 #status\/review #owner\/x\n/)
  })

  test("a server start does not put a task back in review for a turn that ended before it", async () => {
    const sessionId = await startOnTask()
    endTurn(sessionId)
    await poll(todoText, /#status\/review/)
    // The user sends the work back without a note to the agent, then the server restarts.
    await writeFile(join(h.repoDir, "TODO.md"), TODO)
    stopWatch()
    stopWatch = watch()
    h.activityRegistry.observeHook(sessionId, { state: "done" })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await todoText()).toBe(TODO)
  })

  test("a turn that ends with the agent asking a question leaves the task as it is", async () => {
    lastMessage = "I found two datasets.\n\nShould I use the **larger one**?"
    const sessionId = await startOnTask()
    endTurn(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await todoText()).toBe(TODO)

    lastMessage = "Blocked.\n\n> 🟡 NEED FROM YOU — the cluster account name."
    endTurn(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await todoText()).toBe(TODO)

    // The next turn ends with a plain summary: now the task waits for review.
    lastMessage = "Used the larger dataset; the plot is in loss.png."
    endTurn(sessionId)
    await poll(todoText, /#status\/review/)
  })

  test("an agent waiting for permission or an answer leaves the task as it is", async () => {
    const sessionId = await startOnTask()
    h.activityRegistry.observeHook(sessionId, { state: "working" })
    h.activityRegistry.observeHook(sessionId, { state: "waiting", reason: "permission" })
    h.activityRegistry.observeHook(sessionId, { state: "working" })
    h.activityRegistry.observeHook(sessionId, { state: "waiting", reason: "question" })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await todoText()).toBe(TODO)
  })

  test("only the task's newest agent session puts it in review", async () => {
    const older = await startOnTask()
    await startOnTask()
    endTurn(older)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await todoText()).toBe(TODO)
  })

  test("with no approver in Settings the task stays as it is", async () => {
    await h.caller.settings.updateEditor({ reviewApprover: "none" })
    const sessionId = await startOnTask()
    endTurn(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await todoText()).toBe(TODO)
  })

  test("a task already done stays done", async () => {
    const done = TODO.replace("[~]", "[x]").replace("#status/wip", "#status/done")
    await writeFile(join(h.repoDir, "TODO.md"), done)
    const sessionId = await startOnTask()
    endTurn(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await todoText()).toBe(done)
  })
})

describe("science.tasks.reviewChanges", () => {
  test("lists the files changed since the session started, its artefacts and the full diff", async () => {
    const sessionId = await startOnTask()
    // The agent's work: a commit, an uncommitted change and new files.
    await writeFile(join(h.repoDir, "train.py"), "print('v2')\n")
    await runGit(h.repoDir, [
      "-c",
      "user.name=Agent",
      "-c",
      "user.email=agent@pi-lab.local",
      "commit",
      "-qam",
      "v2",
    ])
    await writeFile(join(h.repoDir, "train.py"), "print('v3')\n")
    await writeFile(join(h.repoDir, "loss.png"), "png")
    await writeFile(join(h.repoDir, "report.html"), "<p>report</p>")

    const review = await h.caller.science.tasks.reviewChanges({ sessionId })
    expect(review.files).toEqual(
      expect.arrayContaining([
        { path: "train.py", change: "modified" },
        { path: "loss.png", change: "added" },
        { path: "report.html", change: "added" },
      ]),
    )
    expect(review.files).toHaveLength(3)
    expect(review.artefacts).toEqual(["loss.png", "report.html"])
    expect(review.diff).toContain("-print('v1')")
    expect(review.diff).toContain("+print('v3')")
    expect(review.checkout).toBe(h.repoDir)
    expect(review.prNote).toBe("Add a GitHub remote to connect this project to GitHub.")
    // The main checkout: artefact paths are the same inside the project.
    expect(review.checkoutInProject).toBe("")
  })

  test("returns an image artefact of the session's checkout as a data URL", async () => {
    const sessionId = await startOnTask()
    await writeFile(join(h.repoDir, "loss.png"), Buffer.from([1, 2, 3]))
    expect(await h.caller.science.tasks.reviewImage({ sessionId, path: "loss.png" })).toBe(
      "data:image/png;base64,AQID",
    )
    await expect(
      h.caller.science.tasks.reviewImage({ sessionId, path: "../outside.png" }),
    ).rejects.toThrow()
  })

  test("a session started without a task is an error", async () => {
    const started = await h.caller.sessions.start({
      projectId,
      agentId: LONG_FAKE_AGENT.id,
      origin: "project",
      workspaceMode: "main",
    })
    await expect(
      h.caller.science.tasks.reviewChanges({ sessionId: started.sessionId }),
    ).rejects.toThrow("not started for a task")
  })
})

describe("science.tasks.pullRequests", () => {
  let savedPath: string | undefined
  let ghCalls: string

  /** A stand-in `gh` on PATH: `gh pr view <branch>` answers PR #54 and logs each call. */
  async function standInGh(): Promise<void> {
    const dir = join(h.dataDir, "gh-bin")
    ghCalls = join(dir, "calls.log")
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, "gh"),
      `#!/bin/sh\necho "$*" >> '${ghCalls}'\necho '{"number":54,"url":"https://github.com/example/repo/pull/54"}'\n`,
    )
    await chmod(join(dir, "gh"), 0o755)
    savedPath = process.env.PATH
    process.env.PATH = `${dir}:${process.env.PATH}`
  }

  afterEach(() => {
    if (savedPath !== undefined) process.env.PATH = savedPath
    savedPath = undefined
  })

  test("lists the pull request of each task session's branch, not of the default branch", async () => {
    await standInGh()
    const inMain = await startOnTask()
    const inWorktree = await h.caller.sessions.start({
      projectId,
      agentId: LONG_FAKE_AGENT.id,
      origin: "project",
      workspaceMode: "worktree",
      prompt: "Work on the task",
      task: { relPath: "TODO.md", id: "t2" },
    })

    const prs = await h.caller.science.tasks.pullRequests()
    expect(prs).toEqual([
      {
        sessionId: inWorktree.sessionId,
        number: 54,
        url: "https://github.com/example/repo/pull/54",
      },
    ])
    expect(prs.some((pr) => pr.sessionId === inMain)).toBe(false)
    // One gh call, for the worktree's branch.
    const calls = (await readFile(ghCalls, "utf8")).trim().split("\n")
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(/^pr view \S+ --json number,url$/)
  })

  test("returns thread connections for a session outside Tasks in its own project", async () => {
    await standInGh()
    const mainSessionId = await startOnTask()
    const { sessionId, workspaceId } = await h.caller.sessions.start({
      projectId,
      agentId: LONG_FAKE_AGENT.id,
      origin: "project",
      workspaceMode: "worktree",
      prompt: "Work on a branch",
    })

    await expect(h.caller.sessions.threadConnections({ projectId, sessionId })).resolves.toEqual({
      task: null,
      pullRequest: { number: 54, url: "https://github.com/example/repo/pull/54" },
    })
    await expect(
      h.caller.sessions.threadConnections({ projectId, sessionId: mainSessionId }),
    ).resolves.toEqual({
      task: { relPath: "TODO.md", id: "t1" },
      pullRequest: null,
    })
    await expect(
      h.caller.sessions.threadConnections({ projectId: "another-project", sessionId }),
    ).resolves.toBeNull()
    const calls = (await readFile(ghCalls, "utf8")).trim().split("\n")
    const workspace = (await h.caller.workspaces.list({ projectId })).find(
      (entry) => entry.id === workspaceId,
    )
    expect(calls).toEqual([`pr view ${workspace?.branch} --json number,url`])
  })

  test.each([
    "main",
    "worktree",
  ] as const)("thread connections follow the %s checkout branch and skip detached HEAD", async (workspaceMode) => {
    await standInGh()
    const { sessionId, workspaceId } = await h.caller.sessions.start({
      projectId,
      agentId: LONG_FAKE_AGENT.id,
      origin: "project",
      workspaceMode,
      task: { relPath: "TODO.md", id: "t1" },
    })
    const checkout = workspaceWorkingDir(h.db, await h.caller.workspaces.get({ id: workspaceId }))
    const connections = () => h.caller.sessions.threadConnections({ projectId, sessionId })
    await runGit(checkout, ["switch", "-c", "feature/example"])
    await expect(connections()).resolves.toEqual({
      task: { relPath: "TODO.md", id: "t1" },
      pullRequest: { number: 54, url: "https://github.com/example/repo/pull/54" },
    })
    await runGit(checkout, ["switch", "--detach"])
    await expect(connections()).resolves.toEqual({
      task: { relPath: "TODO.md", id: "t1" },
      pullRequest: null,
    })
    expect((await readFile(ghCalls, "utf8")).trim()).toBe(
      "pr view feature/example --json number,url",
    )
  })

  test("without gh there are no pull requests and no error", async () => {
    await h.caller.sessions.start({
      projectId,
      agentId: LONG_FAKE_AGENT.id,
      origin: "project",
      workspaceMode: "worktree",
      task: { relPath: "TODO.md", id: "t2" },
    })
    savedPath = process.env.PATH
    process.env.PATH = join(h.dataDir, "empty-bin")
    expect(await h.caller.science.tasks.pullRequests()).toEqual([])
  })
})
