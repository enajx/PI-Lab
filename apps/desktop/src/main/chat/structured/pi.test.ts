import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveChatMigrationsDir, runChatMigrations } from "@pi-lab/local-db"
import { expect, test } from "vitest"
import { openOmp, openPi } from "./pi"
import type { Event, Launch } from "./protocol"
import { openRecoverable } from "./recovery"

/** Stand-in CLIs. Pi and Oh My Pi share commands but finish their runs differently. */
const provider = `#!/usr/bin/env node
const assert = require("node:assert/strict")
const flag = name => process.argv[process.argv.indexOf(name)+1]
const send = event => console.log(JSON.stringify(event))
const omp = process.env.CLI === "omp"
assert.equal(flag("--mode"),"rpc")
const custom = process.argv.includes("--extension")
assert.equal(flag("--model"),custom?"pi-lab/demo/one":"demo/one")
if(omp) assert.equal(flag("--approval-mode"),"always-ask")
const model = custom?{provider:process.env.PROVIDER||"pi-lab",id:process.env.PI_LAB_PROVIDER_MODEL}:{provider:"demo",id:"one"}
model.contextWindow=8192
let level = flag("--thinking")
let prompt
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,type,message,value,provider,modelId,...fields}=JSON.parse(line)
 const reply=data=>send({type:"response",command:type,id,success:true,data})
 if (type==="get_state") reply({messageCount:process.env.EMPTY ? 0 : 2,sessionId:process.env.MISMATCH||flag("--session-id"),model,thinkingLevel:level})
 else if(type==="get_available_models") reply({models:[model,{provider:"demo",id:"two"}]})
 else if(type==="get_available_thinking_levels") reply({levels:["low","high"]})
 else if(type==="set_model"){
   assert.equal(provider,"demo")
   model.id=modelId
   reply(model)
 }else if(type==="set_thinking_level"){
   level=fields.level
   reply()
 }else if(type==="prompt"){
   prompt=id
   reply()
   if(message==="wait")return
   if(omp)send({type:"prompt_result",id:"previous",status:"completed",sessionSettled:true})
   send({type:"message_start",message:{role:"assistant"}})
   for(const delta of ["a","b"])send({type:"message_update",assistantMessageEvent:{type:"text_delta",contentIndex:0,delta}})
   send({type:"message_end",message:{role:"assistant",content:[{type:"text",text:"abc"}],usage:{input:2,output:3,totalTokens:29}}})
   send({type:"tool_execution_start",toolCallId:"t",toolName:"write",args:{file:"x"}})
   send({type:"extension_ui_request",id:"q",method:"select",approval:true,title:"Allow?",options:["Allow once","Deny"]})
 }else if(type==="extension_ui_response"){
   assert.equal(id,"q")
   assert.equal(value,"Deny")
   send({type:"tool_execution_end",toolCallId:"t",isError:true,result:{content:[{type:"text",text:"Denied"}]}})
   send({type:"agent_end"})
   if(omp) send({type:"prompt_result",id:prompt,status:"completed",sessionSettled:false})
 }else if(type==="steer"){
   assert.equal(message,"later")
   reply()
   send({type:omp?"session_settled":"agent_settled"})
 }else if(type==="abort"){
   reply()
   send(omp?{type:"prompt_result",id:prompt,status:"aborted",sessionSettled:true}:{type:"agent_settled",aborted:true})
 }else throw Error(type)
})
`

function fixture(cli: string): Launch {
  const cwd = mkdtempSync(join(tmpdir(), "pi-rpc-"))
  const executable = join(cwd, cli)
  writeFileSync(executable, provider, { mode: 0o700 })
  return {
    cwd,
    executable,
    auth: "subscription",
    env: { PATH: process.env.PATH, CLI: cli },
    resume: randomUUID(),
    controls: { model: "demo/one", mode: "low", permission: cli === "omp" ? "manual" : "default" },
  }
}

test.for([
  "pi",
  "omp",
])("%s resumes, streams, denies, steers, changes settings and stops", async (cli, {
  onTestFinished,
}) => {
  const launch = fixture(cli)
  const events: Event[] = []
  onTestFinished(() => rmSync(launch.cwd, { recursive: true, force: true }))
  const adapter = await (cli === "omp" ? openOmp : openPi)(launch, (e) => events.push(e))
  onTestFinished(() => adapter.close())
  expect(events).toContainEqual({ type: "conversation", id: launch.resume })
  const turn = await adapter.start({ id: "first", text: "go" })
  await expect
    .poll(() => events.find((e) => e.type === "prompt"))
    .toMatchObject({ kind: "permission", options: [{ label: "Allow once" }, { label: "Deny" }] })
  const snapshots = events.filter((e) => e.type === "assistant")
  expect(snapshots.map((e) => e.text)).toEqual(["a", "ab", "abc"])
  expect(new Set(snapshots.map((e) => e.id)).size).toBe(1)
  expect(events.some((e) => e.type === "ended")).toBe(false)
  expect(events).toContainEqual(
    expect.objectContaining({ type: "usage", input: 2, output: 3, context: 29, limit: 8192 }),
  )
  expect(events).toContainEqual(
    expect.objectContaining({ type: "tool-call", name: "write", input: { file: "x" } }),
  )
  const deny = events.find((e) => e.type === "prompt")?.options[1]?.id
  await adapter.answer("q", { choice: deny })
  await expect
    .poll(() => events.find((e) => e.type === "tool-result"))
    .toMatchObject({ text: "Denied", failed: true })
  expect(events.some((e) => e.type === "ended")).toBe(false)
  await adapter.steer(turn, { id: "second", text: "later" })
  await expect
    .poll(() => events.find((e) => e.type === "ended"))
    .toMatchObject({ turnId: turn, reason: "completed" })
  await adapter.configure({ model: "demo/two", mode: "high" })
  expect(events.filter((e) => e.type === "controls").at(-1)).toMatchObject({
    current: { model: "demo/two", mode: "high" },
  })
  const next = await adapter.start({ id: "third", text: "wait" })
  await adapter.interrupt(next)
  await expect
    .poll(() => events.filter((e) => e.type === "ended"))
    .toEqual([
      { type: "ended", turnId: turn, reason: "completed" },
      { type: "ended", turnId: next, reason: "interrupted" },
    ])
})

test("Pi refuses to continue a different conversation", async ({ onTestFinished }) => {
  const launch = fixture("pi")
  onTestFinished(() => rmSync(launch.cwd, { recursive: true, force: true }))
  launch.env.MISMATCH = randomUUID()
  await expect(openPi(launch, () => {})).rejects.toThrow(/session id/i)
})

test("Pi selects the extension for other providers and rejects CLI fallback", async ({
  onTestFinished,
}) => {
  const launch = fixture("pi")
  onTestFinished(() => rmSync(launch.cwd, { recursive: true, force: true }))
  launch.env.PI_LAB_PROVIDER_MODEL = "demo/one"
  launch.auth = "other-provider"
  launch.authArgs = ["--extension", "fixture.mjs"]
  const events: Event[] = []
  const adapter = await openPi(launch, (e) => events.push(e))
  await adapter.close()
  expect(events.find((e) => e.type === "controls")).toMatchObject({
    current: { model: "demo/one" },
    models: [],
  })
  launch.env.PROVIDER = "default"
  await expect(openPi(launch, () => {})).rejects.toThrow(/configured provider/)
})

test.for([
  "pi",
  "omp",
] as const)("%s restart registers the saved chat model after the settings default changes", async (cli, {
  onTestFinished,
}) => {
  const launch = fixture(cli)
  const db = runChatMigrations(
    join(launch.cwd, "chats.db"),
    resolveChatMigrationsDir(),
    null,
  ).sqlite
  onTestFinished(() => {
    db.close()
    rmSync(launch.cwd, { recursive: true, force: true })
  })
  launch.auth = "other-provider"
  launch.authArgs = ["--extension", "fixture.mjs"]
  launch.env.PI_LAB_PROVIDER_MODEL = "demo/one"
  const first = await openRecoverable(db, "chat", cli, launch, () => {})
  await first.close()
  launch.env.PI_LAB_PROVIDER_MODEL = "demo/two"
  launch.controls = { model: "demo/two" }
  const events: Event[] = []
  const resumed = await openRecoverable(db, "chat", cli, launch, (e) => events.push(e))
  await resumed.close()
  expect(events.find((e) => e.type === "controls")).toMatchObject({
    current: { model: "demo/one" },
  })
  expect(launch.env.PI_LAB_PROVIDER_MODEL).toBe("demo/two")
})

test.for([
  "pi",
  "omp",
] as const)("%s refuses to continue a prior turn in a blank CLI session", async (cli, {
  onTestFinished,
}) => {
  const launch = fixture(cli)
  const db = runChatMigrations(
    join(launch.cwd, "chats.db"),
    resolveChatMigrationsDir(),
    null,
  ).sqlite
  onTestFinished(() => {
    db.close()
    rmSync(launch.cwd, { recursive: true, force: true })
  })
  const first = await openRecoverable(db, "chat", cli, launch, () => {})
  await first.send({ id: "sent", text: "wait" }, "queue")
  await first.close()
  launch.env.EMPTY = "1"
  await expect(
    openRecoverable(db, "chat", cli, launch, () => {}).then((session) => session.close()),
  ).rejects.toThrow(/history/)
})

test.for(["pi", "omp"] as const)("%s stand-in runs the per-chat reaction extension", async (cli, {
  onTestFinished,
}) => {
  const launch = fixture(cli)
  onTestFinished(() => rmSync(launch.cwd, { recursive: true, force: true }))
  writeFileSync(
    launch.executable,
    `#!/usr/bin/env node
const flag = name => process.argv[process.argv.indexOf(name)+1]
const send = event => console.log(JSON.stringify(event))
let tool
require("node:readline").createInterface({input:process.stdin}).on("line",async line=>{
 const {id,type}=JSON.parse(line)
 const reply=data=>send({type:"response",command:type,id,success:true,data})
 if(type==="get_state"){
   if(process.argv.includes("--extension")){
     const extension=await import(require("node:url").pathToFileURL(flag("--extension")))
     extension.default({registerTool:t=>tool=t})
   }
   reply({sessionId:flag("--session-id")})
 }else if(type==="prompt"){
   reply()
   if(tool){
     const args={emoji:"🦦"}
     const call={toolCallId:"r",toolName:tool.name}
     send({type:"tool_execution_start",...call,args})
     const result=await tool.execute("r",args)
     send({type:"tool_execution_end",...call,result,isError:false})
   }
   send(process.env.CLI==="omp"?{type:"prompt_result",id,status:"completed",sessionSettled:true}:{type:"agent_settled"})
 }else reply({})
})`,
  )
  const reactions: string[] = []
  for (const enabled of [false, true]) {
    const events: Event[] = []
    const agent = await (cli === "omp" ? openOmp : openPi)(
      { ...launch, react: enabled ? (emoji: string) => reactions.push(emoji) : undefined },
      (e) => events.push(e),
    )
    onTestFinished(() => agent.close())
    await agent.start({ id: "1", text: "finished" })
    await expect.poll(() => events.at(-1)).toMatchObject({ type: "ended" })
    expect(events.filter((e) => e.type.startsWith("tool-"))).toHaveLength(0)
    expect(reactions).toEqual(enabled ? ["🦦"] : [])
  }
})
