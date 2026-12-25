import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agentSessions, resolveChatMigrationsDir, runChatMigrations } from "@pi-lab/local-db"
import { DaemonError } from "@pi-lab/pty-daemon"
import { eq } from "drizzle-orm"
import { expect, test, vi } from "vitest"
import { StructuredChats } from "../../chat/structured/service"
import { createHarness } from "../testHarness"
import { switchChatMode } from "./switchChat"

/** One synthetic agy binary with real ACP pipes, PTY daemon and both databases. */
test("switching chat resumes the same conversation once and keeps the task and workspace", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "switch-chat-"))
  const { sqlite } = runChatMigrations(join(cwd, "chats.db"), resolveChatMigrationsDir(), null)
  const service = new StructuredChats(sqlite, () => {})
  const command = join(cwd, "agy")
  writeFileSync(
    command,
    `#!/usr/bin/env node
 if(process.argv[2]==="acp"){
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id,params}=JSON.parse(line)
 const reply=result=>console.log(JSON.stringify({jsonrpc:"2.0",id,result}))
 if(method==="initialize")reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}})
 else if(method==="session/new")reply({sessionId:"thread"})
 else if(method==="session/resume"&&params.sessionId==="thread")reply({modes:{currentModeId:"default",availableModes:[{id:"default",name:"Default"}]}})
 else if(method==="session/prompt")return
 else throw Error(method)
 })
 }else setInterval(()=>{},1000)
 `,
    { mode: 0o700 },
  )
  const h = await createHarness([{ id: "gemini", label: "Antigravity", command, detect: "agy" }])
  const ctx = h.context
  ctx.structured = service
  onTestFinished(async () => {
    await service.shutdown()
    await h.dispose()
    sqlite.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const projectId = (await h.caller.projects.open({ path: h.repoDir })).id

  const { sessionId } = await h.caller.sessions.start({
    projectId,
    agentId: "gemini",
    origin: "project",
    sessionMode: "chat",
  })
  const get = (id: string) =>
    ctx.db.select().from(agentSessions).where(eq(agentSessions.sessionId, id)).get()
  const task = { taskId: "task", taskRelPath: "TODO.md", taskBaseCommit: "base" }
  ctx.db.update(agentSessions).set(task).where(eq(agentSessions.sessionId, sessionId)).run()
  const original = get(sessionId)
  const terminal = await switchChatMode(ctx, sessionId)
  expect(get(terminal.sessionId)).toMatchObject({
    ...task,
    workspaceId: original?.workspaceId,
    projectId,
    conversationId: "thread",
  })
  expect((await h.client.list()).find((s) => s.id === terminal.sessionId)?.args).toContain(
    "--conversation",
  )
  expect(await h.caller.sessions.restored({ sessionId })).toMatchObject({
    outcome: "resumed",
    sessionId: terminal.sessionId,
  })
  h.activityRegistry.observeHook(terminal.sessionId, { state: "waiting", reason: "permission" })
  await expect(switchChatMode(ctx, terminal.sessionId)).rejects.toThrow(/idle/)
  expect(await ctx.sessionState(terminal.sessionId)).toBe("alive")
  h.activityRegistry.observeHook(terminal.sessionId, { state: "done" })
  const terminalRow = eq(agentSessions.sessionId, terminal.sessionId)
  ctx.db
    .update(agentSessions)
    .set({ launchChoices: { permissionMode: "sandbox" } })
    .where(terminalRow)
    .run()
  await expect(switchChatMode(ctx, terminal.sessionId)).rejects.toThrow(/permission mode/)
  expect(await ctx.sessionState(terminal.sessionId)).toBe("alive")
  ctx.db.update(agentSessions).set({ launchChoices: null }).where(terminalRow).run()
  const resolve = ctx.resolveAgentExecutable
  ctx.resolveAgentExecutable = async (candidate) => {
    ctx.db.update(agentSessions).set({ conversationId: "changed" }).where(terminalRow).run()
    return resolve(candidate)
  }
  await expect(switchChatMode(ctx, terminal.sessionId)).rejects.toThrow(/changed/)
  expect(await ctx.sessionState(terminal.sessionId)).toBe("alive")
  ctx.resolveAgentExecutable = resolve
  ctx.db.update(agentSessions).set({ conversationId: "thread" }).where(terminalRow).run()
  // Simulate a daemon that reaped the idle terminal between list and kill.
  const kill = h.client.kill.bind(h.client)
  vi.spyOn(h.client, "kill").mockImplementationOnce(async (id) => {
    await kill(id)
    await vi.waitFor(async () => expect(await ctx.sessionState(id)).toBe("gone"))
    throw new DaemonError("unknown-session", `no session ${id}`)
  })
  const attempts = await Promise.allSettled([
    switchChatMode(ctx, terminal.sessionId),
    switchChatMode(ctx, terminal.sessionId),
  ])
  expect(h.client.kill).toHaveBeenCalledTimes(1)
  const successes = attempts.flatMap((a) => (a.status === "fulfilled" ? [a.value.sessionId] : []))
  expect(
    successes,
    attempts.map((a) => (a.status === "rejected" ? String(a.reason) : "ok")).join(", "),
  ).toHaveLength(1)
  const next = successes[0]
  if (!next) throw Error("Expected one replacement")
  expect(next).toMatch(/^structured:/)
  expect(get(next)).toMatchObject({
    ...task,
    workspaceId: original?.workspaceId,
    projectId,
    conversationId: "thread",
  })
  expect(await ctx.sessionState(terminal.sessionId)).toBe("gone")
  expect(await h.caller.sessions.restored({ sessionId: terminal.sessionId })).toMatchObject({
    outcome: "resumed",
    sessionId: next,
  })
  await service.command(next, {
    type: "send",
    delivery: "queue",
    message: { id: "1", text: "busy" },
  })
  await expect(switchChatMode(ctx, next)).rejects.toThrow(/idle/)
  expect(service.read(next, null).working).toBe(true)
})
