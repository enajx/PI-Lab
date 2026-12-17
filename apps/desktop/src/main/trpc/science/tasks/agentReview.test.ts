// Agent approvers of a task's review ("agent" and "other-agent" in Settings >
// Review): createCaller over a temp SQLite DB with real migrations, a real temp
// git repo and an in-process pty-daemon with a fake long-lived agent. The
// agent's turns end as its Stop hook would report them; the session's chat is a
// fake that records what is sent and gives a scripted last message; the
// reviewer's one-shot run is a stubbed runner with a fixed verdict. No real
// agent CLI starts.
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { TerminalAgent } from "@pi-lab/shared"
import { afterEach, describe, expect, test } from "vitest"
import type {
  NonInteractiveProcessInput,
  NonInteractiveProcessResult,
} from "../../../automations/nonInteractiveRunner"
import { runGit } from "../../../git"
import { createHarness, type Harness, LONG_FAKE_AGENT } from "../../testHarness"
import { AgentReviewer } from "./agentReview"
import { watchTaskReviews } from "./review"

const AGENT: TerminalAgent = { ...LONG_FAKE_AGENT, oneShotArgs: ["-e", ""] }
const TODO = ["# TODO", "", "- [~] Sweep learning rates #id/t1 #status/wip #owner/x", ""].join("\n")

let h: Harness | null = null
let stopWatch: (() => void) | null = null

afterEach(async () => {
  stopWatch?.()
  stopWatch = null
  await h?.dispose()
  h = null
})

const ok = (stdout: string): NonInteractiveProcessResult => ({
  code: 0,
  signal: null,
  error: null,
  stdout,
  stderr: "",
})

function today(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
}

/** A harness with the review watch, a fake chat and a reviewer run that prints `reviewer`. */
async function setUp(approver: "agent" | "other-agent", reviewer: NonInteractiveProcessResult) {
  const runs: NonInteractiveProcessInput[] = []
  const sent: Array<{ sessionId: string; text: string }> = []
  const chat = {
    lastMessage: null as string | null,
    /** Answer a review question before the send returns, as a fast agent does. */
    answerAtOnce: null as string | null,
  }
  const harness = await createHarness([AGENT], {
    runNonInteractiveProcess: async (input) => {
      runs.push(input)
      return { completion: Promise.resolve(reviewer) }
    },
  })
  h = harness
  await writeFile(join(harness.repoDir, "TODO.md"), TODO)
  await runGit(harness.repoDir, ["add", "."])
  await runGit(harness.repoDir, [
    "-c",
    "user.name=PI Lab Test",
    "-c",
    "user.email=test@pi-lab.local",
    "commit",
    "-qm",
    "fixture",
  ])
  const project = await harness.caller.projects.open({ path: harness.repoDir })
  await harness.caller.agents.setProjectChoice({ projectId: project.id, agentId: AGENT.id })
  await harness.caller.settings.updateEditor({ reviewApprover: approver })
  stopWatch = watchTaskReviews({
    registry: harness.activityRegistry,
    db: harness.db,
    lastMessage: async () => chat.lastMessage,
    logger: { warn: (message) => console.warn(message) },
    agentReviewer: new AgentReviewer({
      context: () => harness.context,
      chat: {
        send: async (sessionId, text) => {
          sent.push({ sessionId, text })
          if (chat.answerAtOnce && text.includes("VERDICT")) {
            chat.lastMessage = chat.answerAtOnce
            endTurn(harness, sessionId)
            await new Promise((resolve) => setTimeout(resolve, 100))
          }
          return "sent"
        },
        lastMessage: async () => chat.lastMessage,
      },
      logger: { warn: (message) => console.warn(message) },
    }),
  })
  const started = await harness.caller.sessions.start({
    projectId: project.id,
    agentId: AGENT.id,
    origin: "project",
    workspaceMode: "main",
    prompt: "Work on the task",
    task: { relPath: "TODO.md", id: "t1" },
  })
  // The agent's work.
  await writeFile(join(harness.repoDir, "sweep.py"), "print('sweep')\n")
  return { harness, sessionId: started.sessionId, runs, sent, chat }
}

function endTurn(harness: Harness, sessionId: string): void {
  harness.activityRegistry.observeHook(sessionId, { state: "working" })
  harness.activityRegistry.observeHook(sessionId, { state: "done" })
}

async function poll(read: () => Promise<string>, expected: RegExp): Promise<void> {
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    if (expected.test(await read())) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Never matched ${expected}: ${await read()}`)
}

const todoText = (harness: Harness) => () => readFile(join(harness.repoDir, "TODO.md"), "utf8")

describe("another agent approves", () => {
  test("a reviewer run that approves marks the task done and approved, with its note", async () => {
    const { harness, sessionId, runs } = await setUp(
      "other-agent",
      ok('{"approve": true, "note": "The sweep is there."}'),
    )
    endTurn(harness, sessionId)
    await poll(
      todoText(harness),
      new RegExp(
        `- \\[x\\] Sweep learning rates #id/t1 #status/done #owner/x #review/approved\\n  Review \\(${today()}, another agent\\): Approved\\. The sweep is there\\.\\n`,
      ),
    )
    expect(runs).toHaveLength(1)
    expect(runs[0]?.cwd).toBe(harness.repoDir)
    const prompt = runs[0]?.args.at(-1) ?? ""
    expect(prompt).toContain("Sweep learning rates")
    expect(prompt).toContain("sweep.py")
  })

  test("a reviewer run that sends the work back adds its note and sends it to the agent", async () => {
    const { harness, sessionId, sent } = await setUp(
      "other-agent",
      ok('{"approve": false, "note": "Add a plot of the sweep."}'),
    )
    endTurn(harness, sessionId)
    await poll(
      todoText(harness),
      new RegExp(
        `- \\[~\\] Sweep learning rates #id/t1 #status/wip #owner/x #review/changes\\n  Review \\(${today()}, another agent\\): Add a plot of the sweep\\.\\n`,
      ),
    )
    await poll(async () => JSON.stringify(sent), /Add a plot of the sweep/)
    expect(sent[0]?.sessionId).toBe(sessionId)
  })

  test("a turn that ends with a question is not reviewed", async () => {
    const { harness, sessionId, runs, chat } = await setUp(
      "other-agent",
      ok('{"approve": true, "note": "The sweep is there."}'),
    )
    chat.lastMessage = "Which learning rates should I sweep?"
    endTurn(harness, sessionId)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(await todoText(harness)()).toBe(TODO)
    expect(runs).toHaveLength(0)
  })

  test("a reviewer run that fails leaves the task in review for the user, with the reason", async () => {
    const { harness, sessionId } = await setUp("other-agent", {
      code: 1,
      signal: null,
      error: null,
      stdout: "",
      stderr: "rate limited",
    })
    endTurn(harness, sessionId)
    await poll(
      todoText(harness),
      new RegExp(
        `- \\[~\\] Sweep learning rates #id/t1 #status/review #owner/x\\n  Review \\(${today()}, another agent\\): the review failed \\(.*rate limited.*\\)\\. Waiting for your review\\.\\n`,
      ),
    )
  })
})

describe("the agent that did the work approves", () => {
  test("the session is asked to check its work; its APPROVE verdict marks the task done", async () => {
    const { harness, sessionId, sent, chat } = await setUp("agent", ok(""))
    endTurn(harness, sessionId)
    await poll(todoText(harness), /#status\/review/)
    await poll(async () => JSON.stringify(sent), /VERDICT/)
    expect(sent[0]?.text).toContain("Sweep learning rates")
    chat.lastMessage = "All points are met.\nVERDICT: APPROVE"
    endTurn(harness, sessionId)
    await poll(
      todoText(harness),
      new RegExp(
        `- \\[x\\] Sweep learning rates #id/t1 #status/done #owner/x #review/approved\\n  Review \\(${today()}, the agent that did the work\\): Approved\\.\\n`,
      ),
    )
  })

  test("an answer that comes before the send returns is read too", async () => {
    const { harness, sessionId, chat } = await setUp("agent", ok(""))
    chat.answerAtOnce = "VERDICT: APPROVE"
    endTurn(harness, sessionId)
    await poll(todoText(harness), /- \[x\] Sweep learning rates .*#review\/approved\n/)
  })

  test("its SEND BACK verdict sends the task back with its note, and the agent goes on", async () => {
    const { harness, sessionId, sent, chat } = await setUp("agent", ok(""))
    endTurn(harness, sessionId)
    await poll(async () => JSON.stringify(sent), /VERDICT/)
    chat.lastMessage = "VERDICT: SEND BACK: the sweep has no plot"
    endTurn(harness, sessionId)
    await poll(
      todoText(harness),
      new RegExp(
        `- \\[~\\] Sweep learning rates #id/t1 #status/wip #owner/x #review/changes\\n  Review \\(${today()}, the agent that did the work\\): the sweep has no plot\\n`,
      ),
    )
    await poll(async () => JSON.stringify(sent.slice(1)), /the sweep has no plot/)
  })
})
