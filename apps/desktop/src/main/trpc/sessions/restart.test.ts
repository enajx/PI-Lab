// Integration tests for restarting agents at server start: createCaller over a
// temp SQLite DB with real migrations, a real temp git repo and an in-process
// pty-daemon. The agent with Claude Code's catalog id is a stand-in Node script
// (never the real `claude` binary): it prints its argv and working folder,
// saves its conversation file the way Claude does once something was typed
// (`$CLAUDE_CONFIG_DIR/projects/<folder>/<id>.jsonl`), stays alive, exits by
// itself on "quit", exits 143 on "term" (as Claude does on SIGTERM), and fails a
// resume of the conversation "missing-conversation" with Claude's own message.
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agentSessions } from "@pi-lab/local-db"
import type { SessionInfo } from "@pi-lab/pty-daemon"
import type { TerminalAgent } from "@pi-lab/shared"
import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, onTestFinished, test } from "vitest"
import {
  ActivityRegistry,
  createActivityMonitor,
  systemActivityClock,
  systemActivityScheduler,
} from "../../activity"
import { classifyMissingAgent, recordUserStop } from "../../agents/conversations"
import { ChatService } from "../../chat/chatService"
import { appRouter } from "../appRouter"
import type { AppContext } from "../context"
import { OldSessionRestarts } from "../terminal/oldSessions"
import { createHarness, type Harness, TEST_SHUTDOWN_WINDOW_MS } from "../testHarness"
import { createCallerFactory } from "../trpc"
import { agentRestarts } from "./restart"

const CLAUDE_STAND_IN: TerminalAgent = {
  id: "claude-code",
  label: "Claude Code",
  command: process.execPath,
  detect: "node",
  defaultArgs: [
    "-e",
    [
      "const fs=require('fs'),path=require('path')",
      "const a=process.argv.slice(1)",
      "if(a.includes('--resume')&&a.includes('missing-conversation')){process.stdout.write('No conversation found with session ID: missing-conversation\\n');process.exit(1)}",
      "const i=a.indexOf('--session-id')",
      "if(i>=0){const d=path.join(process.env.CLAUDE_CONFIG_DIR,'projects','stand-in');fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,a[i+1]+'.jsonl'),'{}\\n')}",
      "process.stdout.write('ARGV:'+JSON.stringify(a)+':END CWD:'+process.cwd()+':CWD')",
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
let claudeConfigDir: string
/** The stand-in's OpenCode database (a synthetic one with OpenCode's `session_v2` table). */
let opencodeDb: string

/**
 * A stand-in for OpenCode (never the real `opencode`): a script that answers
 * `debug paths db` with {@link opencodeDb} and otherwise prints its argv as
 * the other stand-ins do.
 */
async function opencodeStandIn(dir: string): Promise<TerminalAgent> {
  const script = join(dir, "opencode-stand-in")
  await writeFile(
    script,
    `#!/bin/sh
if [ "$1 $2 $3" = "debug paths db" ]; then echo '${opencodeDb}'; exit 0; fi
printf '%s' "$OPENCODE_CONFIG_CONTENT" > '${dir}/config-'"$2".json
exec '${process.execPath}' -e "process.stdout.write('ARGV:'+JSON.stringify(process.argv.slice(1))+':END CWD:'+process.cwd()+':CWD');process.stdin.resume()" -- "$@"
`,
  )
  await chmod(script, 0o755)
  return { id: "opencode", label: "OpenCode", command: script, detect: "opencode-stand-in" }
}

beforeEach(async () => {
  claudeConfigDir = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-claude-config-")))
  opencodeDb = join(claudeConfigDir, "opencode.db")
  const OPENCODE_STAND_IN = await opencodeStandIn(claudeConfigDir)
  h = await createHarness(
    [
      CLAUDE_STAND_IN,
      NO_ID_AGENT,
      OPENCODE_STAND_IN,
      { ...OPENCODE_STAND_IN, id: "pi" },
      { ...OPENCODE_STAND_IN, id: "omp" },
    ],
    {
      getAgentLaunchEnvironment: async () =>
        ({ ...process.env, CLAUDE_CONFIG_DIR: claudeConfigDir }) as Record<string, string>,
    },
  )
  projectId = (await h.caller.projects.open({ path: h.repoDir })).id
})

afterEach(async () => {
  for (const session of await h.client.list()) {
    if (session.alive) await h.client.kill(session.id, "SIGKILL")
  }
  await h.dispose()
  await rm(claudeConfigDir, { recursive: true, force: true })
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

/** A caller whose context differs from the harness's in `overrides`. */
function createCallerWith(overrides: Partial<AppContext>) {
  return createCallerFactory(appRouter)({ ...h.context, ...overrides })
}

function row(sessionId: string) {
  return h.db.select().from(agentSessions).where(eq(agentSessions.sessionId, sessionId)).get()
}

async function liveSessions(): Promise<SessionInfo[]> {
  return (await h.client.list()).filter((session) => session.alive)
}

async function startClaude() {
  return h.caller.sessions.start({ projectId, agentId: CLAUDE_STAND_IN.id, origin: "project" })
}

/**
 * A server restart after the daemon and its agents are gone (crash, or a reboot
 * while the server ran): the old server stops (no exit is seen), the agents'
 * processes end, and the new server reconciles against a daemon without them,
 * then runs the start pass.
 */
async function restartServer(sessionIds: string[]): Promise<void> {
  h.activityMonitor.dispose()
  for (const sessionId of sessionIds) await h.client.kill(sessionId, "SIGKILL")
  await waitFor(async () => !(await liveSessions()).some((s) => sessionIds.includes(s.id)))
  daemonGone(sessionIds)
  await serverStart(async () => [])
}

/** The daemon that started these sessions is gone (crashed, or the Mac restarted). */
function daemonGone(sessionIds: string[]): void {
  for (const sessionId of sessionIds) {
    h.db
      .update(agentSessions)
      .set({ daemonInstance: join(claudeConfigDir, "crashed.sock#1") })
      .where(eq(agentSessions.sessionId, sessionId))
      .run()
  }
}

/** A server monitor reconciling against a daemon listing `list()`. */
function newMonitor(
  list: () => Promise<SessionInfo[]>,
  sessionState: (sessionId: string) => Promise<"alive" | "gone" | "unknown">,
  onReconciled: () => void,
) {
  const registry = new ActivityRegistry({
    clock: systemActivityClock,
    scheduler: systemActivityScheduler,
  })
  const monitor = createActivityMonitor({
    db: h.db,
    registry,
    getMonitorClient: async () => ({
      list,
      attach: async () => {
        throw new Error("no sessions")
      },
      on: () => undefined,
    }),
    notifications: h.notificationService,
    scheduler: systemActivityScheduler,
    logger: { warn: () => {} },
    missingSession: (sessionId) =>
      classifyMissingAgent(h.db, sessionId, sessionState, h.context.bootId),
    onReconciled,
  })
  return {
    monitor,
    dispose: () => {
      monitor.dispose()
      registry.dispose()
    },
  }
}

/** The new server: reconcile with a daemon listing `list()`, then the start pass. */
async function serverStart(list: () => Promise<SessionInfo[]>): Promise<void> {
  const server = newMonitor(list, h.context.sessionState, () => undefined)
  await server.monitor.reconcile()
  await agentRestarts.restartAll(h.context)
  server.dispose()
}

describe("conversation id at launch", { timeout: 20_000 }, () => {
  test("a Claude Code start gets its own conversation id, stored apart from the PTY session id, with the boot id", async () => {
    const started = await startClaude()
    const { args } = await launched(started.sessionId)
    expect(args[0]).toBe("--session-id")
    const conversationId = args[1]
    expect(conversationId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(row(started.sessionId)).toMatchObject({ conversationId, bootId: "test-boot" })
    expect(conversationId).not.toBe(started.sessionId)
  })

  test("an agent without a known conversation id gets none", async () => {
    const started = await h.caller.sessions.start({
      projectId,
      agentId: NO_ID_AGENT.id,
      origin: "project",
    })
    expect((await launched(started.sessionId)).args).toEqual([])
    expect(row(started.sessionId)?.conversationId).toBeNull()
  })
})

describe("restart at server start", { timeout: 30_000 }, () => {
  test("an agent running before the restart is resumed on its conversation, in the same folder and view, and its tab finds it", async () => {
    const started = await h.caller.sessions.start({
      projectId,
      agentId: CLAUDE_STAND_IN.id,
      origin: "latex",
    })
    const first = await launched(started.sessionId)
    await restartServer([started.sessionId])
    expect(row(started.sessionId)?.endReason).toBe("gone")

    const restored = await h.caller.sessions.restored({ sessionId: started.sessionId })
    if (restored.outcome !== "resumed") throw new Error(`Not resumed: ${JSON.stringify(restored)}`)
    expect(restored.kind).toBe(started.kind)
    const again = await launched(restored.sessionId)
    expect(again.args).toEqual(["--resume", first.args[1]])
    expect(again.cwd).toBe(first.cwd)
    expect(row(restored.sessionId)).toMatchObject({
      conversationId: first.args[1],
      origin: "latex",
      workspaceId: started.workspaceId,
      bootId: "test-boot",
    })
  })

  test("a Claude Code tab where nothing was saved starts fresh with the same conversation id", async () => {
    const started = await startClaude()
    const first = await launched(started.sessionId)
    const conversationId = String(first.args[1])
    await rm(join(claudeConfigDir, "projects", "stand-in", `${conversationId}.jsonl`))
    await restartServer([started.sessionId])

    const restored = await h.caller.sessions.restored({ sessionId: started.sessionId })
    if (restored.outcome !== "fresh") throw new Error(`Not fresh: ${JSON.stringify(restored)}`)
    expect((await launched(restored.sessionId)).args).toEqual(["--session-id", conversationId])
  })

  test.each([
    "pi",
    "omp",
  ])("%s restart resumes its saved terminal conversation with the same model", async (agentId) => {
    const started = await h.caller.sessions.start({
      projectId,
      agentId,
      origin: "project",
      model: "fixture/synthetic",
      effort: "high",
    })
    const conversationId = row(started.sessionId)?.conversationId
    expect(conversationId).toBeTruthy()
    const sessions = join(claudeConfigDir, "sessions")
    await mkdir(join(sessions, "project"), { recursive: true })
    await writeFile(
      join(sessions, "project", `2026-12-26T12-00-00-000Z_${conversationId}.jsonl`),
      '{"type":"session"}\n',
    )
    const chat = new ChatService({
      db: h.db,
      registry: h.activityRegistry,
      hookRoot: join(claudeConfigDir, "hooks"),
      getDaemonClient: h.context.getDaemonClient,
      claudeConfigDir: async () => claudeConfigDir,
      agyHomeDir: async () => claudeConfigDir,
      opencodeDatabase: async () => opencodeDb,
      piSessionsDir: async () => sessions,
      logger: console,
    })
    h.context.chat = chat
    onTestFinished(() => chat.dispose())
    await restartServer([started.sessionId])
    const result = await h.caller.sessions.restored({ sessionId: started.sessionId })
    if (result.outcome !== "resumed") throw Error(`Expected resume, got ${result.outcome}`)
    const args = (await h.client.list()).find((s) => s.id === result.sessionId)?.args
    expect(args).toEqual(
      expect.arrayContaining([
        "--session-id",
        conversationId,
        "--model",
        "fixture/synthetic",
        "--thinking",
        "high",
      ]),
    )
  })

  test("OpenCode resumes its session (--session) when OpenCode saved it, else starts fresh with the same id", async () => {
    const Database = createRequire(import.meta.url)(
      "better-sqlite3",
    ) as typeof import("better-sqlite3")
    const db = new Database(opencodeDb)
    db.exec("CREATE TABLE session_v2 (id text PRIMARY KEY)")
    const saved = await h.caller.sessions.start({
      projectId,
      agentId: "opencode",
      origin: "project",
      task: { relPath: "TODO.md", id: "t1" },
    })
    const fresh = await h.caller.sessions.start({
      projectId,
      agentId: "opencode",
      origin: "project",
    })
    const savedId = (await launched(saved.sessionId)).args[1]
    const freshId = (await launched(fresh.sessionId)).args[1]
    expect(savedId).toMatch(/^ses_/)
    db.prepare("insert into session_v2 values (?)").run(savedId)
    db.close()
    await h.caller.settings.updateAgents({
      launchDefaults: { opencode: { model: "example/new-model" } },
    })
    await restartServer([saved.sessionId, fresh.sessionId])

    const resumed = await h.caller.sessions.restored({ sessionId: saved.sessionId })
    if (resumed.outcome !== "resumed") throw new Error(`Not resumed: ${JSON.stringify(resumed)}`)
    expect((await launched(resumed.sessionId)).args).toEqual(["--session", savedId])
    const started = await h.caller.sessions.restored({ sessionId: fresh.sessionId })
    if (started.outcome !== "fresh") throw new Error(`Not fresh: ${JSON.stringify(started)}`)
    expect((await launched(started.sessionId)).args).toEqual(["--session", freshId])
    // OpenCode reads its model from the environment. Only the task keeps the CLI default.
    const taskConfig = await readFile(join(claudeConfigDir, `config-${savedId}.json`), "utf8")
    const freshConfig = await readFile(join(claudeConfigDir, `config-${freshId}.json`), "utf8")
    expect(JSON.parse(taskConfig)).not.toHaveProperty("model")
    expect(JSON.parse(freshConfig)).toHaveProperty("model", "example/new-model")
  })

  test("an agent without a conversation id is started fresh in the same folder", async () => {
    const started = await h.caller.sessions.start({
      projectId,
      agentId: NO_ID_AGENT.id,
      origin: "project",
    })
    const first = await launched(started.sessionId)
    await restartServer([started.sessionId])

    const restored = await h.caller.sessions.restored({ sessionId: started.sessionId })
    if (restored.outcome !== "fresh") throw new Error(`Not fresh: ${JSON.stringify(restored)}`)
    expect(await launched(restored.sessionId)).toEqual({ args: [], cwd: first.cwd })
  })

  test("task agents keep their original model and effort, including CLI defaults", async () => {
    const task = {
      projectId,
      agentId: CLAUDE_STAND_IN.id,
      origin: "project",
      task: { relPath: "TODO.md", id: "t1" },
    } as const
    const first = await h.caller.sessions.start(task)
    await h.caller.settings.updateAgents({
      launchDefaults: { "claude-code": { model: "settings-model", effort: "low" } },
    })
    const second = await h.caller.sessions.start({
      ...task,
      task: { relPath: "TODO.md", id: "t2" },
      effort: "high",
    })
    const sessions = [first.sessionId, second.sessionId]
    const original = await Promise.all(sessions.map(launched))
    expect(original[0]?.args).toEqual(["--session-id", expect.any(String)])
    expect(original[1]?.args).toContain("settings-model")
    expect(original[1]?.args).toContain("high")

    await h.caller.settings.updateAgents({
      launchDefaults: { "claude-code": { model: "new-model", effort: "medium" } },
    })
    await restartServer(sessions)
    for (const [index, sessionId] of sessions.entries()) {
      const restored = await h.caller.sessions.restored({ sessionId })
      if (restored.outcome !== "resumed")
        throw new Error(`Not resumed: ${JSON.stringify(restored)}`)
      const resumed = await launched(restored.sessionId)
      expect(resumed.args).toEqual(
        original[index]?.args.map((arg) => (arg === "--session-id" ? "--resume" : arg)),
      )
    }
  })

  test("an agent started for a task keeps its task after it is started again", async () => {
    const started = await h.caller.sessions.start({
      projectId,
      agentId: NO_ID_AGENT.id,
      origin: "project",
      task: { relPath: "TODO.md", id: "t1" },
    })
    const base = row(started.sessionId)?.taskBaseCommit ?? null
    await restartServer([started.sessionId])
    const restored = await h.caller.sessions.restored({ sessionId: started.sessionId })
    if (restored.outcome !== "fresh") throw new Error(`Not fresh: ${JSON.stringify(restored)}`)
    expect(row(restored.sessionId)).toMatchObject({
      taskRelPath: "TODO.md",
      taskId: "t1",
      taskBaseCommit: base,
    })
  })

  test("a signal exit near a system shutdown notice resumes after the reboot; one without a notice is killed", async () => {
    const before = await startClaude()
    const after = await startClaude()
    const killed = await startClaude()
    const beforeConversation = (await launched(before.sessionId)).args[1]
    const afterConversation = (await launched(after.sessionId)).args[1]
    await launched(killed.sessionId)
    // Ended by a signal with no shutdown notice: killed once the window has passed.
    await h.client.write(killed.sessionId, "term\r")
    await waitFor(() => row(killed.sessionId)?.state === "exited")
    expect(row(killed.sessionId)?.endReason).toBeNull()
    await waitFor(() => row(killed.sessionId)?.endReason === "killed")
    // Claude exits 143 on the SIGTERM the system sends; the notice comes just after.
    await h.client.write(before.sessionId, "term\r")
    await waitFor(() => row(before.sessionId)?.state === "exited")
    h.shutdownWatch.markShutdown()
    // After the notice.
    await h.client.write(after.sessionId, "term\r")
    await waitFor(() => row(after.sessionId)?.state === "exited")
    await new Promise((resolve) => setTimeout(resolve, TEST_SHUTDOWN_WINDOW_MS + 200))
    expect(row(before.sessionId)?.endReason).toBeNull()
    expect(row(after.sessionId)?.endReason).toBeNull()

    // The Mac restarted: they ran in the boot before this one.
    h.db.update(agentSessions).set({ bootId: "previous-boot" }).run()
    await serverStart(() => h.client.list())
    for (const [{ sessionId }, conversation] of [
      [before, beforeConversation],
      [after, afterConversation],
    ] as const) {
      const restored = await h.caller.sessions.restored({ sessionId })
      if (restored.outcome !== "resumed")
        throw new Error(`Not resumed: ${JSON.stringify(restored)}`)
      expect((await launched(restored.sessionId)).args).toEqual(["--resume", conversation])
    }
    expect(await h.caller.sessions.restored({ sessionId: killed.sessionId })).toEqual({
      outcome: "none",
    })
    expect(await liveSessions()).toHaveLength(2)
  })

  test("a signal exit near a shutdown notice that did not restart the Mac (same boot) is killed at the next start", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    h.shutdownWatch.markShutdown()
    await h.client.write(started.sessionId, "term\r")
    await waitFor(() => row(started.sessionId)?.state === "exited")
    await serverStart(() => h.client.list())
    expect(row(started.sessionId)?.endReason).toBe("killed")
    expect(await liveSessions()).toEqual([])
  })

  test("an agent stopped by the user's Quit is not started, even after a Mac restart", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    // What Quit and stop agents does: record the stop, then SIGKILL.
    recordUserStop(h.db)
    await h.client.kill(started.sessionId, "SIGKILL")
    await waitFor(() => row(started.sessionId)?.state === "exited")
    h.db
      .update(agentSessions)
      .set({ bootId: "previous-boot" })
      .where(eq(agentSessions.sessionId, started.sessionId))
      .run()
    await serverStart(() => h.client.list())

    expect(row(started.sessionId)?.endReason).toBe("quit")
    expect(await h.caller.sessions.restored({ sessionId: started.sessionId })).toEqual({
      outcome: "none",
    })
    expect(await liveSessions()).toEqual([])
  })

  test("after the user's Quit, agents that had already ended by a signal or were gone are not started after a Mac restart", async () => {
    const signalled = await startClaude()
    const gone = await startClaude()
    await launched(signalled.sessionId)
    await launched(gone.sessionId)
    // Ended by a signal PI Lab did not send, before the Quit; its tab stays open.
    await h.client.write(signalled.sessionId, "term\r")
    await waitFor(() => row(signalled.sessionId)?.state === "exited")
    // Its daemon went away while the server ran.
    await h.client.kill(gone.sessionId, "SIGKILL")
    await waitFor(() => row(gone.sessionId)?.state === "exited")
    h.db
      .update(agentSessions)
      .set({ endReason: "gone" })
      .where(eq(agentSessions.sessionId, gone.sessionId))
      .run()
    // What Quit and stop agents does, with no agent left running.
    recordUserStop(h.db)
    h.db.update(agentSessions).set({ bootId: "previous-boot" }).run()
    await serverStart(() => h.client.list())

    for (const { sessionId } of [signalled, gone]) {
      expect(row(sessionId)?.endReason).toBe("quit")
      expect(await h.caller.sessions.restored({ sessionId })).toEqual({ outcome: "none" })
    }
    expect(await liveSessions()).toEqual([])
  })

  test("an agent that exited by itself, or whose tab the user closed, is not started", async () => {
    const exited = await startClaude()
    const closed = await startClaude()
    await launched(exited.sessionId)
    await launched(closed.sessionId)
    await h.client.write(exited.sessionId, "quit\r")
    await waitFor(() => row(exited.sessionId)?.endReason === "exited")
    await h.caller.terminal.kill({ sessionId: closed.sessionId })
    await waitFor(async () => (await liveSessions()).length === 0)
    expect(row(closed.sessionId)?.endReason).toBe("closed")
    await restartServer([])

    for (const { sessionId } of [exited, closed]) {
      expect(await h.caller.sessions.restored({ sessionId })).toEqual({ outcome: "none" })
    }
    expect(await liveSessions()).toEqual([])
  })

  test("closing the dead tab of an agent that is gone keeps it from being started", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    h.activityMonitor.dispose()
    await h.client.kill(started.sessionId, "SIGKILL")
    await waitFor(async () => (await liveSessions()).length === 0)
    // The daemon may already have forgotten the session.
    await h.caller.terminal.kill({ sessionId: started.sessionId }).catch(() => undefined)
    await serverStart(async () => [])
    expect(row(started.sessionId)?.endReason).toBe("closed")
    expect(await liveSessions()).toEqual([])
  })

  test("an agent still running is never started a second time", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    // A reconcile that could not see it (an older daemon still runs it).
    await serverStart(async () => [])
    expect(row(started.sessionId)?.endReason).toBeNull()
    expect(await h.caller.sessions.restored({ sessionId: started.sessionId })).toEqual({
      outcome: "running",
      sessionId: started.sessionId,
    })
    expect((await liveSessions()).map((session) => session.id)).toEqual([started.sessionId])
  })

  test("an agent that ended while no server watched, on a daemon that still runs, is not started", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    h.activityMonitor.dispose()
    await h.client.write(started.sessionId, "quit\r")
    await waitFor(async () => (await liveSessions()).length === 0)
    // The daemon has already forgotten the session, but it is the daemon that started it.
    await serverStart(async () => [])
    expect(row(started.sessionId)?.endReason).toBe("exited")
    expect(await h.caller.sessions.restored({ sessionId: started.sessionId })).toEqual({
      outcome: "none",
    })
    expect(await liveSessions()).toEqual([])
  })

  test("a session from another boot counts as gone even when a daemon with the same socket file runs", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    h.activityMonitor.dispose()
    await h.client.kill(started.sessionId, "SIGKILL")
    await waitFor(async () => (await liveSessions()).length === 0)
    // It ran in the boot before this one: its daemon cannot be the one that runs now.
    h.db
      .update(agentSessions)
      .set({ bootId: "previous-boot" })
      .where(eq(agentSessions.sessionId, started.sessionId))
      .run()
    await serverStart(async () => [])
    expect(row(started.sessionId)?.endReason).toBe("gone")
  })

  test("while a daemon does not answer, a session is neither gone nor started; its tab waits", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    h.activityMonitor.dispose()
    await h.client.kill(started.sessionId, "SIGKILL")
    await waitFor(async () => (await liveSessions()).length === 0)
    daemonGone([started.sessionId])
    const unknown = async () => "unknown" as const
    const blind = newMonitor(
      async () => [],
      unknown,
      () => undefined,
    )
    await blind.monitor.reconcile()
    await agentRestarts.restartAll({ ...h.context, sessionState: unknown })
    blind.dispose()
    expect(row(started.sessionId)).toMatchObject({ endReason: null, restoreOutcome: null })
    expect(
      await createCallerWith({ sessionState: unknown }).sessions.restored({
        sessionId: started.sessionId,
      }),
    ).toEqual({ outcome: "pending" })
    expect(await liveSessions()).toEqual([])

    // The daemon answers again: the next reconcile restarts it.
    await serverStart(async () => [])
    expect((await h.caller.sessions.restored({ sessionId: started.sessionId })).outcome).toBe(
      "resumed",
    )
  })

  test("a daemon crash while the server runs: the reconnect reconcile restarts the agent, and a tab asking before that waits", async () => {
    const started = await startClaude()
    const first = await launched(started.sessionId)
    h.activityMonitor.dispose()
    await h.client.kill(started.sessionId, "SIGKILL")
    await waitFor(async () => (await liveSessions()).length === 0)
    daemonGone([started.sessionId])
    // A tab opened before the server reconnected is not dropped.
    expect(await h.caller.sessions.restored({ sessionId: started.sessionId })).toEqual({
      outcome: "pending",
    })
    let server: ReturnType<typeof newMonitor> | null = null
    server = newMonitor(
      async () => [],
      h.context.sessionState,
      () => {
        void agentRestarts.restartAll(h.context)
      },
    )
    await server.monitor.reconcile()
    let restored = await h.caller.sessions.restored({ sessionId: started.sessionId })
    while (restored.outcome === "pending") {
      await new Promise((resolve) => setTimeout(resolve, 100))
      restored = await h.caller.sessions.restored({ sessionId: started.sessionId })
    }
    if (restored.outcome !== "resumed") throw new Error(`Not resumed: ${JSON.stringify(restored)}`)
    expect((await launched(restored.sessionId)).args).toEqual(["--resume", first.args[1]])
    server.dispose()
  })

  test("an agent restarted at start is listed in the project's Agents box, with or without a tab", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    await restartServer([started.sessionId])
    const restored = await h.caller.sessions.restored({ sessionId: started.sessionId })
    if (restored.outcome !== "resumed") throw new Error(`Not resumed: ${JSON.stringify(restored)}`)
    const rows = await h.caller.sessions.projectAgents({ projectId })
    expect(
      rows.flatMap((entry) => (entry.kind === "agent" ? [[entry.sessionId, entry.origin]] : [])),
    ).toEqual([[restored.sessionId, "project"]])
  })

  test("each agent is restarted once, and several restart side by side", async () => {
    const first = await startClaude()
    const second = await startClaude()
    await launched(first.sessionId)
    await launched(second.sessionId)
    const began = Date.now()
    await restartServer([first.sessionId, second.sessionId])
    // Each restart watches its agent for 3 s; one after another would take at least 6 s.
    expect(Date.now() - began).toBeLessThan(6_000)
    await serverStart(() => h.client.list())
    expect(await liveSessions()).toHaveLength(2)
    for (const { sessionId } of [first, second]) {
      expect((await h.caller.sessions.restored({ sessionId })).outcome).toBe("resumed")
    }
  })

  test("a resume that stops right away is failed, with the agent's own message", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    h.db
      .update(agentSessions)
      .set({ conversationId: "missing-conversation" })
      .where(eq(agentSessions.sessionId, started.sessionId))
      .run()
    // Its conversation file exists, so a resume is tried.
    await writeFile(join(claudeConfigDir, "projects", "stand-in", "missing-conversation.jsonl"), "")
    await restartServer([started.sessionId])

    const result = await h.caller.sessions.restored({ sessionId: started.sessionId })
    expect(result.outcome).toBe("failed")
    expect(result.outcome === "failed" && result.reason).toContain(
      "No conversation found with session ID: missing-conversation",
    )
  })
})

describe("end reasons", { timeout: 20_000 }, () => {
  test("a process killed by a signal PI Lab did not send keeps no end reason until the shutdown window passes", async () => {
    const started = await startClaude()
    await launched(started.sessionId)
    await h.client.kill(started.sessionId, "SIGKILL")
    await waitFor(() => row(started.sessionId)?.state === "exited")
    expect(row(started.sessionId)?.endReason).toBeNull()
    await waitFor(() => row(started.sessionId)?.endReason === "killed")
  })
})

// Mechanics only: the harness has one daemon, so "on an older daemon" is
// stood in by `drainingSessions` naming sessions on it. The real drain is in
// tests/e2e/old-sessions.spec.ts.
describe("Restart them (sessions on an older daemon)", { timeout: 30_000 }, () => {
  test("an agent resumes its conversation and a plain shell reopens in the same folder; a run keeps going on the older daemon; the moves outlive the server", async () => {
    const agent = await startClaude()
    const first = await launched(agent.sessionId)
    const conversationId = first.args[first.args.indexOf("--session-id") + 1]
    const spawn = (command: string, args: string[]) =>
      h.client.spawn({
        command,
        args,
        cwd: h.repoDir,
        env: { ...process.env } as Record<string, string>,
        cols: 80,
        rows: 24,
      })
    const shell = await spawn("/bin/sh", [])
    const run = await spawn("/bin/sleep", ["600"])
    // At its prompt (macOS /bin/sh reports `bash`).
    await waitFor(async () =>
      (await liveSessions()).some(
        (session) =>
          session.id === shell.id && ["sh", "bash"].includes(String(session.foregroundProcess)),
      ),
    )
    const oldIds = [agent.sessionId, shell.id, run.id]
    const caller = createCallerWith({
      drainingSessions: async () =>
        (await liveSessions()).filter((session) => oldIds.includes(session.id)),
    })
    const before = await caller.terminal.oldSessions()
    expect(before.restartable.sort()).toEqual([agent.sessionId, shell.id].sort())
    expect(before.staying).toEqual([run.id])

    const result = await caller.terminal.restartOldSessions()

    expect(result.failed).toEqual([])
    expect(result.moved).toHaveLength(2)
    const agentMove = result.moved.find((move) => move.from === agent.sessionId)
    const shellMove = result.moved.find((move) => move.from === shell.id)
    expect(agentMove?.outcome).toBe("resumed")
    expect(shellMove?.outcome).toBeNull()
    const resumed = await launched(String(agentMove?.to))
    expect(resumed.args[resumed.args.indexOf("--resume") + 1]).toBe(conversationId)
    expect(resumed.cwd).toBe(first.cwd)
    const live = await liveSessions()
    expect(live.map((session) => session.id).sort()).toEqual(
      [String(agentMove?.to), String(shellMove?.to), run.id].sort(),
    )
    expect(live.find((session) => session.id === shellMove?.to)).toMatchObject({
      command: "/bin/sh",
      args: [],
      cwd: h.repoDir,
    })
    expect(row(agent.sessionId)).toMatchObject({
      endReason: "restarted",
      restoreOutcome: "resumed",
      restoredSessionId: agentMove?.to,
    })
    expect(await h.caller.sessions.restored({ sessionId: agent.sessionId })).toMatchObject({
      outcome: "resumed",
      sessionId: agentMove?.to,
    })
    // A new server (a new OldSessionRestarts over the same database) still knows the moves.
    const afterRestart = await new OldSessionRestarts().state({
      ...h.context,
      drainingSessions: async () => [],
    })
    expect(afterRestart.moved).toEqual(expect.arrayContaining(result.moved))
    await agentRestarts.restartAll(h.context)
    expect((await liveSessions()).length).toBe(3)
  })

  test("a shell running a command (typed at its prompt) is a run: it stays, and the command keeps running", async () => {
    const shell = await h.client.spawn({
      command: "/bin/sh",
      args: [],
      cwd: h.repoDir,
      env: { ...process.env } as Record<string, string>,
      cols: 80,
      rows: 24,
    })
    await h.client.write(shell.id, "sleep 600\n")
    await waitFor(async () =>
      (await liveSessions()).some(
        (session) => session.id === shell.id && session.foregroundProcess === "sleep",
      ),
    )
    const caller = createCallerWith({
      drainingSessions: async () =>
        (await liveSessions()).filter((session) => session.id === shell.id),
    })
    expect(await caller.terminal.oldSessions()).toMatchObject({
      restartable: [],
      staying: [shell.id],
    })

    const result = await caller.terminal.restartOldSessions()

    expect(result).toEqual({ moved: [], failed: [] })
    expect((await liveSessions()).map((session) => session.id)).toEqual([shell.id])
  })
})

test("picker permissions and model survive a server restart", { timeout: 30000 }, async () => {
  const started = await h.caller.sessions.start({
    projectId,
    agentId: CLAUDE_STAND_IN.id,
    origin: "project",
    permissionMode: "plan",
    model: "test-model",
  })
  await launched(started.sessionId)
  await restartServer([started.sessionId])
  const restored = await h.caller.sessions.restored({ sessionId: started.sessionId })
  if (restored.outcome !== "resumed") throw new Error(JSON.stringify(restored))
  expect((await launched(restored.sessionId)).args).toEqual(
    expect.arrayContaining(["--permission-mode", "plan", "--model", "test-model"]),
  )
})

test("restart drops the implicit full access saved by older pickers", {
  timeout: 30000,
}, async () => {
  const started = await h.caller.sessions.start({
    projectId,
    agentId: CLAUDE_STAND_IN.id,
    origin: "project",
  })
  await launched(started.sessionId)
  h.db
    .update(agentSessions)
    .set({ launchChoices: { permissionMode: "full" } })
    .where(eq(agentSessions.sessionId, started.sessionId))
    .run()
  await restartServer([started.sessionId])
  const restored = await h.caller.sessions.restored({ sessionId: started.sessionId })
  if (restored.outcome !== "resumed") throw new Error(JSON.stringify(restored))
  expect((await launched(restored.sessionId)).args).not.toContain("--dangerously-skip-permissions")
})
