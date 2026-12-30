import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveChatMigrationsDir, runChatMigrations } from "@pi-lab/local-db"
import Database from "better-sqlite3"
import { expect, test } from "vitest"
import type { Event, Launch } from "./protocol"
import { openRecoverable } from "./recovery"

test("a server restart resumes the interrupted ACP conversation and sends the saved queue once after a fresh question", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "resume-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "agent")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
 const assert=require("node:assert/strict")
 const send=data=>console.log(JSON.stringify({jsonrpc:"2.0",...data}))
 let active,resumed=false
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id,params,result}=JSON.parse(line)
 const reply=result=>send({id,result})
 if(method==="initialize")reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}})
 else if(method==="session/new")reply({sessionId:"same"})
 else if(method==="session/resume"){assert.equal(params.sessionId,"same");resumed=true;reply({})}
 else if(method==="session/prompt"){
 const text=params.prompt[0].text
 require("node:fs").appendFileSync("sent",JSON.stringify(text)+"\\n")
 if(text==="next"){reply({stopReason:"end_turn"});return}
 if(resumed)assert.match(text,/unanswered/)
 active=id
 send({id:resumed?2:1,method:"session/request_permission",params:{sessionId:"same",toolCall:{toolCallId:"x",title:"Write"},options:[{optionId:"no",name:"Deny",kind:"reject_once"}]}})
 }else if(id===2){assert.equal(result.outcome.optionId,"no");send({id:active,result:{stopReason:"end_turn"}})}
 else throw Error(method)
 })`,
    { mode: 0o700 },
  )
  const launch: Launch = {
    cwd,
    executable,
    env: { PATH: process.env.PATH },
    controls: {},
    auth: "shell",
  }
  const dbPath = join(cwd, "chats.db")
  let db = runChatMigrations(dbPath, resolveChatMigrationsDir(), null).sqlite
  let snapshot: Buffer | undefined
  const connect = () =>
    openRecoverable(db, "session", "gemini", launch, (e) => {
      if (e.type === "user" && e.id === "q") snapshot = db.serialize()
    })
  const first = await connect()
  const queued = { id: "q", text: "next" }
  await first.send({ id: "u", text: "first" }, "queue")
  await first.send(queued, "queue")
  await expect.poll(() => first.state().prompts.length).toBe(1)
  const original = first.state().prompts[0]
  if (!original) throw Error("Missing original question")
  await first.close()
  db.close()
  db = runChatMigrations(dbPath, resolveChatMigrationsDir(), null).sqlite
  const second = await connect()
  onTestFinished(async () => {
    await second.close()
    db.close()
  })
  await expect.poll(() => second.state().prompts.length).toBe(1)
  await second.send(queued, "queue")
  await expect(second.answer(original.id, { choice: "no" })).rejects.toThrow()
  const fresh = second.state().prompts[0]
  if (!fresh) throw Error("Missing replacement question")
  expect(second.state().queued).toEqual([queued])
  await second.answer(fresh.id, { choice: "no" })
  await expect.poll(() => second.state().idle).toBe(true)
  await second.send(queued, "queue")
  expect(
    readFileSync(join(cwd, "sent"), "utf8")
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s)),
  ).toEqual(["first", expect.stringContaining("unanswered"), "next"])
  if (!snapshot) throw Error("No dispatch snapshot")
  await second.close()
  db.close()
  const interrupted = join(cwd, "interrupted.db")
  writeFileSync(interrupted, snapshot)
  db = new Database(interrupted)
  const uncertain = await connect()
  onTestFinished(() => uncertain.close())
  expect(uncertain.state()).toMatchObject({ paused: true, queued: [queued] })
  await uncertain.acknowledgeUncertain(queued.id)
  expect(uncertain.state().idle).toBe(true)
  expect(readFileSync(join(cwd, "sent"), "utf8").trim().split("\n")).toHaveLength(3)
})

test("a restart with a saved continuation keeps one copy and exposes a lost acknowledgement for review", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "missed-ack-"))
  const db = runChatMigrations(join(cwd, "chats.db"), resolveChatMigrationsDir(), null).sqlite
  onTestFinished(() => {
    db.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const executable = join(cwd, "agent")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id}=JSON.parse(line)
 const reply=result=>console.log(JSON.stringify({id,result}))
 if(method==="initialize")reply({})
 else if(method==="model/list")reply({data:[]})
 else if(method==="account/read")reply({account:{type:"chatgpt"}})
 else if(method==="thread/resume")reply({thread:{id:"thread"}})
 else if(method==="thread/goal/get")reply({goal:null})
 else if(method==="turn/start")process.exit(1)
 })`,
    { mode: 0o700 },
  )
  const queue = [
    { id: "continue", text: "Continue" },
    { id: "next", text: "next" },
  ]
  db.prepare("INSERT INTO structured_sessions VALUES(?,?,?,?,?)").run(
    "session",
    "codex",
    "thread",
    JSON.stringify(["shell", null, null]),
    JSON.stringify({
      active: true,
      controls: {},
      queue,
      prompts: [],
      interrupted: [],
      continuationId: "continue",
    }),
  )
  const session = await openRecoverable(
    db,
    "session",
    "codex",
    { executable, cwd, env: { PATH: process.env.PATH }, controls: {}, auth: "shell" },
    () => {},
  )
  onTestFinished(() => session.close())
  expect(session.state()).toMatchObject({ paused: true, queued: queue })
})

test("a goal is saved with the session and shown again after a restart (synthetic ACP)", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "goal-restart-"))
  const db = runChatMigrations(join(cwd, "chats.db"), resolveChatMigrationsDir(), null).sqlite
  onTestFinished(() => {
    db.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const executable = join(cwd, "agent")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
 const send=data=>console.log(JSON.stringify({jsonrpc:"2.0",...data}))
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id}=JSON.parse(line)
 if(method==="initialize")send({id,result:{protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}}})
 else if(method==="session/prompt")send({id,result:{stopReason:"end_turn"}})
 else {
 send({id,result:{sessionId:"same"}})
 send({method:"session/update",params:{sessionId:"same",update:{sessionUpdate:"available_commands_update",availableCommands:[{name:"goal"}]}}})
 }
 })`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const open = () =>
    openRecoverable(
      db,
      "session",
      "gemini",
      { cwd, executable, env: { PATH: process.env.PATH }, controls: {}, auth: "shell" },
      (e) => events.push(e),
    )
  const goal = { type: "goal", goal: { objective: "tests pass", status: "paused" } }
  const first = await open()
  await expect
    .poll(() => events)
    .toContainEqual(expect.objectContaining({ type: "controls", goals: true }))
  await first.goal({ action: "set", objective: "tests pass" })
  await expect.poll(() => events).toContainEqual(goal)
  // This message waits because the user paused the goal, and it must not continue it by itself.
  await first.goal({ action: "pause" })
  const saved = db.prepare("SELECT state FROM structured_sessions").pluck().get() as string
  const queue = [{ id: "waiting", text: "waiting" }]
  db.prepare("UPDATE structured_sessions SET state=?").run(
    JSON.stringify({ ...JSON.parse(saved), queue }),
  )
  await first.close()
  events.length = 0
  const second = await open()
  onTestFinished(() => second.close())
  expect(events).toContainEqual(goal)
  expect(second.state().queued).toEqual(queue)
  expect(events.some((e) => e.type === "user")).toBe(false)
  await second.send({ id: "next", text: "next" }, "queue")
  await expect.poll(() => second.state().idle).toBe(true)
})
