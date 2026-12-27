import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveChatMigrationsDir, runChatMigrations } from "@pi-lab/local-db"
import { expect, test } from "vitest"
import { restoreStructured } from "../../trpc/sessions/restoreStructured"
import { createHarness } from "../../trpc/testHarness"
import { StructuredChats, type Update } from "./service"

test("structured clients reconnect to shared history without a PTY or repeated items", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "chat-client-"))
  const { sqlite } = runChatMigrations(join(cwd, "chats.db"), resolveChatMigrationsDir(), null)
  const executable = standIn(cwd)
  const boundaries: string[] = []
  const service = new StructuredChats(
    sqlite,
    () => {},
    async (...args) => {
      boundaries.push(args.join("/"))
    },
  )
  onTestFinished(async () => {
    await service.shutdown()
    sqlite.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const id = "structured:test"
  const launch = {
    cwd,
    executable,
    env: { PATH: process.env.PATH },
    auth: "shell" as const,
    controls: {},
  }
  await service.open(id, "gemini", launch, {
    projectId: "p",
    projectPath: cwd,
    taskId: null,
    taskRelPath: null,
    workingDir: cwd,
  })
  expect(service.read(id, null).controls).toMatchObject({
    current: { model: "gemini-neon" },
    models: [
      { id: "gemini-neon", label: "Gemini Neon" },
      { id: "gemini-3-pro", label: "Gemini 3 Pro" },
    ],
  })
  const send = (text: string) =>
    service.command(id, { type: "send", delivery: "queue", message: { id: text, text } })
  await send("one")
  await expect.poll(() => service.read(id, null).working).toBe(false)
  const page = service.read(id, null).page
  expect(page.items).toHaveLength(2)
  await send("two")
  await expect.poll(() => service.read(id, null).working).toBe(false)
  const updates: Update[] = []
  const stop = service.subscribe(id, page.cursor, (e) => updates.push(e))
  expect(updates[0]?.page.items.flatMap((i) => i.events)).toMatchObject([
    { text: "two" },
    { text: "hello two" },
  ])
  await send("two")
  expect(service.read(id, null).page.items).toHaveLength(4)
  stop()
  expect(service.has(id)).toBe(true)
  expect(service.size).toBe(1)
  await service.finish(id, true)
  expect(service.size).toBe(0)
  expect(boundaries).toEqual(["structured:test/gemini/same"])
  expect(sqlite.prepare("SELECT count(*) FROM structured_sessions").pluck().get()).toBe(0)
  expect(sqlite.prepare("SELECT count(*) FROM chat_items").pluck().get()).toBe(4)
})

/** Synthetic ACP process. */
function standIn(cwd: string): string {
  const executable = join(cwd, "agent")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
 const send=data=>console.log(JSON.stringify({jsonrpc:"2.0",...data}))
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id,params}=JSON.parse(line)
 const reply=result=>send({id,result})
 if(method==="initialize")reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}})
 else if(method==="session/new")reply({sessionId:"same", models:{
   currentModelId:"gemini-neon",
   availableModels:[
     {modelId:"gemini-neon",name:"Gemini Neon"},
     {modelId:"other",name:"Claude Sonnet 5.5"},
     {modelId:"gemini-2.5-pro",name:"Gemini 2.5 Pro"},
     {modelId:"gemini-3-pro",name:"Gemini 3 Pro"}
   ]
 }})
 else if(method==="session/resume"&&params.sessionId==="same")reply({})
 else if(method==="session/set_model"&&params.sessionId==="same"&&params.modelId==="gemini-neon")reply({})
 else if(method==="session/prompt"){
 for(const text of ["hello ",params.prompt[0].text])send({method:"session/update",params:{sessionId:"same",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text}}}})
 reply({stopReason:"end_turn"})
 }else throw Error(method)
 })`,
    { mode: 0o700 },
  )
  return executable
}

test("sessions.start sends a structured launch and chat commands to the selected server without creating a PTY", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "chat-router-"))
  const { sqlite } = runChatMigrations(join(cwd, "chats.db"), resolveChatMigrationsDir(), null)
  const service = new StructuredChats(sqlite, () => {})
  const h = await createHarness([
    { id: "gemini", label: "Antigravity", command: standIn(cwd), detect: "agy" },
  ])
  h.context.structured = service
  onTestFinished(async () => {
    await service.shutdown()
    await h.dispose()
    sqlite.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  await h.caller.settings.updateEditor({ structuredChat: true })
  const { sessionId } = await h.caller.sessions.start({
    agentId: "gemini",
    projectId,
    origin: "project",
  })
  expect(sessionId).toMatch(/^structured:/)
  expect(await (await h.context.getDaemonClient()).list()).toHaveLength(0)
  await h.caller.chat.structuredCommand({
    sessionId,
    command: { type: "send", message: { id: "first", text: "world" }, delivery: "queue" },
  })
  await expect.poll(() => service.read(sessionId, null).working).toBe(false)
  expect(service.read(sessionId, null).page.items.at(-1)?.events[0]).toMatchObject({
    text: "hello world",
  })
  await service.shutdown()
  await restoreStructured(h.context)
  expect(service.read(sessionId, null).controls.current.model).toBe("gemini-neon")
  expect(service.read(sessionId, null).page.items).toHaveLength(2)
  expect(await (await h.context.getDaemonClient()).list()).toHaveLength(0)
  await h.caller.terminal.kill({ sessionId })
  expect(sqlite.prepare("SELECT count(*) FROM structured_sessions").pluck().get()).toBe(0)
})

test("an explicit Stop Server and Agents never reopens a structured chat", async ({
  onTestFinished,
}) => {
  const { recordUserStop } = await import("../../agents/conversations")
  const cwd = mkdtempSync(join(tmpdir(), "chat-stop-"))
  const { sqlite } = runChatMigrations(join(cwd, "chats.db"), resolveChatMigrationsDir(), null)
  const service = new StructuredChats(sqlite, () => {})
  const h = await createHarness([
    { id: "gemini", label: "Antigravity", command: standIn(cwd), detect: "agy" },
  ])
  h.context.structured = service
  onTestFinished(async () => {
    await service.shutdown()
    await h.dispose()
    sqlite.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const projectId = (await h.caller.projects.open({ path: h.repoDir })).id
  await h.caller.settings.updateEditor({ structuredChat: true })
  await h.caller.sessions.start({ agentId: "gemini", projectId, origin: "project" })
  recordUserStop(h.context.db)
  await service.stopAll()
  await restoreStructured(h.context)
  expect(sqlite.prepare("SELECT count(*) FROM structured_sessions").pluck().get()).toBe(0)
})

test("a structured plain question accepts one reply and rejects stale answers (synthetic ACP)", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "chat-question-"))
  const { sqlite } = runChatMigrations(join(cwd, "chats.db"), resolveChatMigrationsDir(), null)
  const service = new StructuredChats(sqlite, () => {})
  onTestFinished(async () => {
    await service.shutdown()
    sqlite.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const id = "structured:q"
  await service.open(
    id,
    "gemini",
    { cwd, executable: standIn(cwd), env: { PATH: process.env.PATH }, auth: "shell", controls: {} },
    { projectId: "p", projectPath: cwd, taskId: null, taskRelPath: null, workingDir: cwd },
  )
  await service.command(id, {
    type: "send",
    delivery: "queue",
    message: { id: "start", text: "ready?" },
  })
  await expect.poll(() => service.read(id, null).working).toBe(false)
  const question = service.read(id, null).plainQuestion
  expect(question?.questions?.[0]?.text).toBe("hello ready?")
  if (!question) throw Error("Missing question")
  const reply = () =>
    service.command(id, {
      type: "answer",
      id: question.id,
      answer: { answers: { reply: ["yes"] } },
    })
  await reply()
  await expect(reply()).rejects.toThrow("Question no longer open")
  await expect.poll(() => service.read(id, null).working).toBe(false)
  expect(service.read(id, null).plainQuestion).toBeNull()
  expect(service.read(id, null).page.items.at(-1)?.events[0]).toMatchObject({ text: "hello yes" })
})

test("Chat reacts immediately to the selected reply, retries once and quotes only older messages (synthetic ACP)", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "chat-react-"))
  const { sqlite } = runChatMigrations(join(cwd, "chats.db"), resolveChatMigrationsDir(), null)
  const service = new StructuredChats(sqlite, () => {})
  onTestFinished(async () => {
    await service.shutdown()
    sqlite.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const id = "structured:react"
  await service.open(
    id,
    "gemini",
    { cwd, executable: standIn(cwd), env: { PATH: process.env.PATH }, auth: "shell", controls: {} },
    { projectId: "p", projectPath: cwd, taskId: null, taskRelPath: null, workingDir: cwd },
  )
  const events = () => service.read(id, null).page.items.flatMap((i) => i.events)
  const waitForReply = () => expect.poll(() => service.read(id, null).working).toBe(false)
  await service.command(id, {
    type: "send",
    delivery: "queue",
    message: { id: "first", text: "ready?" },
  })
  await waitForReply()
  const question = events().find((e) => e.type === "assistant")
  if (!question) throw Error("Missing reply")
  const react = (receipt: string, emoji: string, target: string) =>
    service.command(id, { type: "react", id: receipt, emoji, target })
  await expect(react("bad", "👀", "missing")).rejects.toThrow(/message/i)
  await react("r1", "🧑🏽‍🔬", question.id)
  await waitForReply()
  await react("r1", "🧑🏽‍🔬", question.id)
  expect(events()).toMatchObject([
    { type: "user" },
    { type: "assistant" },
    { type: "reaction", emoji: "🧑🏽‍🔬", target: `assistant:${question.id}` },
    { type: "assistant", text: "hello 🧑🏽‍🔬" },
  ])
  await react("r2", "❓", question.id)
  await waitForReply()
  expect(events().at(-1)).toMatchObject({
    type: "assistant",
    text: expect.stringContaining("hello ready?"),
  })
})
