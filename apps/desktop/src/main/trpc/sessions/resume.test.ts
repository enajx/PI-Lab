// Integration tests for agent conversation resume: createCaller over a temp
// SQLite DB with real migrations, a real temp git repo and an in-process
// pty-daemon. The agent with Claude Code's catalog id is a stand-in Node script
// (never the real `claude` binary): it prints its argv and working folder,
// stays alive, exits by itself on "quit", and fails a resume of the
// conversation "missing-conversation" with Claude's own message.
import { agentSessions } from "@pi-lab/local-db"
import type { SessionInfo } from "@pi-lab/pty-daemon"
import type { TerminalAgent } from "@pi-lab/shared"
import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import {
  ActivityRegistry,
  createActivityMonitor,
  systemActivityClock,
  systemActivityScheduler,
} from "../../activity"
import { createHarness, type Harness } from "../testHarness"

const CLAUDE_STAND_IN: TerminalAgent = {
  id: "claude-code",
  label: "Claude Code",
  command: process.execPath,
  detect: "node",
  defaultArgs: [
    "-e",
    [
      "const a=process.argv.slice(1)",
      "if(a.includes('--resume')&&a.includes('missing-conversation')){process.stdout.write('No conversation found with session ID: missing-conversation\\n');process.exit(1)}",
      "process.stdout.write('ARGV:'+JSON.stringify(a)+':END CWD:'+process.cwd()+':CWD')",
      // Claude Code catches SIGTERM and exits with code 143; "term" stands in for that.
      "process.stdin.on('data',d=>{if(String(d).includes('quit'))process.exit(0);if(String(d).includes('term'))process.exit(143)})",
      "process.stdin.resume()",
    ].join(";"),
    "--",
  ],
}

/** An agent PI Lab cannot give a conversation id (as Codex and Gemini today). */
const NO_ID_AGENT: TerminalAgent = {
  id: "no-id-agent",
  label: "No Id Agent",
  command: process.execPath,
  detect: "node",
  defaultArgs: [
    "-e",
    "process.stdout.write('ARGV:'+JSON.stringify(process.argv.slice(1))+':END CWD:'+process.cwd()+':CWD');process.stdin.resume()",
    "--",
  ],
}

let h: Harness
let projectId: string

beforeEach(async () => {
  h = await createHarness([CLAUDE_STAND_IN, NO_ID_AGENT])
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
})

afterEach(async () => {
  for (const session of await h.client.list()) {
    if (session.alive) await h.client.kill(session.id, "SIGKILL")
  }
  await h.dispose()
})

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error("waitFor timed out")
}

/** The argv and working folder a stand-in agent session printed. */
async function launched(sessionId: string): Promise<{ args: string[]; cwd: string }> {
  const chunks: string[] = []
  const stream = await h.caller.terminal.onData({ sessionId })
  const sub = stream.subscribe({
    next: (event) => {
      if (event.type === "data") chunks.push(event.chunk)
    },
  })
  await waitFor(() => chunks.join("").includes(":CWD"))
  sub.unsubscribe()
  const output = chunks.join("").replace(/\r?\n/g, "")
  const match = /ARGV:(.*):END CWD:(.*):CWD/s.exec(output)
  if (!match?.[1] || !match[2]) throw new Error(`No argv in output: ${output}`)
  return { args: JSON.parse(match[1]) as string[], cwd: match[2] }
}

function row(sessionId: string) {
  return h.db.select().from(agentSessions).where(eq(agentSessions.sessionId, sessionId)).get()
}

async function liveSessions(): Promise<SessionInfo[]> {
  return (await h.client.list()).filter((session) => session.alive)
}

async function processGone(sessionId: string): Promise<void> {
  await h.client.kill(sessionId, "SIGKILL")
  await waitFor(async () => !(await liveSessions()).some((session) => session.id === sessionId))
}

async function startClaude() {
  return h.caller.sessions.start({ projectId, agentId: CLAUDE_STAND_IN.id, origin: "project" })
}

describe("agent conversation id at launch", { timeout: 20_000 }, () => {
  test("a Claude Code start gets its own conversation id, stored apart from the PTY session id", async () => {
    const started = await startClaude()
    const { args } = await launched(started.sessionId)
    expect(args[0]).toBe("--session-id")
    const conversationId = args[1]
    expect(conversationId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(row(started.sessionId)?.conversationId).toBe(conversationId)
    expect(conversationId).not.toBe(started.sessionId)
  })

  test("an agent without a known conversation id gets none and is not resumed", async () => {
    const started = await h.caller.sessions.start({
      projectId,
      agentId: NO_ID_AGENT.id,
      origin: "project",
    })
    expect((await launched(started.sessionId)).args).toEqual([])
    expect(row(started.sessionId)?.conversationId).toBeNull()
    await processGone(started.sessionId)
    expect(await h.caller.sessions.resume({ sessionId: started.sessionId })).toEqual({
      outcome: "none",
    })
  })
})

describe("sessions.resume", { timeout: 20_000 }, () => {
  test("an agent whose process is gone resumes on its conversation, in the same folder and view", async () => {
    const started = await h.caller.sessions.start({
      projectId,
      agentId: CLAUDE_STAND_IN.id,
      origin: "latex",
    })
    const first = await launched(started.sessionId)
    await processGone(started.sessionId)

    const resumed = await h.caller.sessions.resume({ sessionId: started.sessionId })
    if (resumed.outcome !== "resumed") throw new Error(`Not resumed: ${JSON.stringify(resumed)}`)
    expect(resumed.sessionId).not.toBe(started.sessionId)
    expect(resumed.workspaceId).toBe(started.workspaceId)
    expect(resumed.kind).toBe(started.kind)
    const again = await launched(resumed.sessionId)
    expect(again.args).toEqual(["--resume", first.args[1]])
    expect(again.cwd).toBe(first.cwd)
    expect(row(resumed.sessionId)).toMatchObject({
      conversationId: first.args[1],
      origin: "latex",
      workspaceId: started.workspaceId,
    })
  })

  test("an agent the user closed is not resumed", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    await h.caller.terminal.kill({ sessionId: started.sessionId })
    await waitFor(async () => !(await liveSessions()).some((s) => s.id === started.sessionId))
    expect(row(started.sessionId)?.endReason).toBe("closed")

    expect(await h.caller.sessions.resume({ sessionId: started.sessionId })).toEqual({
      outcome: "none",
    })
    expect(await liveSessions()).toEqual([])
  })

  test("an agent that exited by itself is not resumed", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    await h.client.write(started.sessionId, "quit\r")
    await waitFor(() => row(started.sessionId)?.endReason === "exited")

    expect(await h.caller.sessions.resume({ sessionId: started.sessionId })).toEqual({
      outcome: "none",
    })
    expect(await liveSessions()).toEqual([])
  })

  test("an agent still running is never started a second time", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    expect(await h.caller.sessions.resume({ sessionId: started.sessionId })).toEqual({
      outcome: "running",
      sessionId: started.sessionId,
    })

    await processGone(started.sessionId)
    const [one, two] = await Promise.all([
      h.caller.sessions.resume({ sessionId: started.sessionId }),
      h.caller.sessions.resume({ sessionId: started.sessionId }),
    ])
    if (one?.outcome !== "resumed") throw new Error(`Not resumed: ${JSON.stringify(one)}`)
    expect(two).toEqual(one)
    // The conversation now runs in the resumed session: asking again attaches to it.
    expect(await h.caller.sessions.resume({ sessionId: started.sessionId })).toEqual({
      outcome: "running",
      sessionId: one.sessionId,
    })
    expect((await liveSessions()).map((session) => session.id)).toEqual([one.sessionId])
  })

  test("several gone agents of one project resume side by side, not one after another", async () => {
    const first = await startClaude()
    const second = await startClaude()
    await launched(first.sessionId)
    await launched(second.sessionId)
    await processGone(first.sessionId)
    await processGone(second.sessionId)
    const began = Date.now()
    const results = await Promise.all([
      h.caller.sessions.resume({ sessionId: first.sessionId }),
      h.caller.sessions.resume({ sessionId: second.sessionId }),
    ])
    expect(results.map((result) => result.outcome)).toEqual(["resumed", "resumed"])
    // Each resume watches its agent for 3 s; one after another would take at least 6 s.
    expect(Date.now() - began).toBeLessThan(6_000)
  })

  test("a resume that fails right away is reported as failed with the agent's own message", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    h.db
      .update(agentSessions)
      .set({ conversationId: "missing-conversation" })
      .where(eq(agentSessions.sessionId, started.sessionId))
      .run()
    await processGone(started.sessionId)

    const result = await h.caller.sessions.resume({ sessionId: started.sessionId })
    expect(result.outcome).toBe("failed")
    expect(result.outcome === "failed" && result.output).toContain(
      "No conversation found with session ID: missing-conversation",
    )
  })
})

describe("end reasons", { timeout: 20_000 }, () => {
  test("a session the daemon no longer has after a restart is recorded as gone", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    h.activityMonitor.dispose()
    const registry = new ActivityRegistry({
      clock: systemActivityClock,
      scheduler: systemActivityScheduler,
    })
    // A daemon started after the old one died: it lists none of the old sessions.
    const monitor = createActivityMonitor({
      db: h.db,
      registry,
      getMonitorClient: async () => ({
        list: async () => [],
        attach: async () => {
          throw new Error("no sessions")
        },
        on: () => undefined,
      }),
      notifications: h.notificationService,
      scheduler: systemActivityScheduler,
      logger: { warn: () => {} },
    })
    await monitor.reconcile()
    expect(row(started.sessionId)?.endReason).toBe("gone")
    monitor.dispose()
    registry.dispose()
  })

  test("an agent that exits on a signal with code 128+N (Claude on SIGTERM) keeps no end reason", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    await h.client.write(started.sessionId, "term\r")
    await waitFor(() => row(started.sessionId)?.state === "exited")
    expect(row(started.sessionId)?.endReason).toBeNull()
  })

  test("a process killed by a signal PI Lab did not send for a close keeps no end reason", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    await processGone(started.sessionId)
    await waitFor(() => row(started.sessionId)?.state === "exited")
    expect(row(started.sessionId)?.endReason).toBeNull()
  })
})
