import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { openCodex } from "./codex"
import type { Event } from "./protocol"

/** Stdio stand-in checks client messages and emits server requests before completion. */
test("Codex streams items, steers, answers requests by id and approves a plan in default mode", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "codex-test-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "provider")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const send=msg=>console.log(JSON.stringify(msg))
const event=(method,params,id)=>send({method,params:{threadId:"t",...params},id})
const item=(type,id,data)=>event("item/completed",{turnId:"a",item:{type,id,...data}})
let running=false,configured=false; const assert=require("node:assert")
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
const {id,method,params:p,result}=JSON.parse(line)
const reply=result=>send({id,result})
if(method==="initialize"){assert(p.capabilities.experimentalApi);assert(!process.env.OPENAI_API_KEY);reply({})}
else if(method==="initialized")return
else if(method==="account/read")reply({account:{type:"chatgpt"}})
else if(method==="account/rateLimits/read")reply({rateLimits:{secondary:{usedPercent:2,windowDurationMins:10080,resetsAt:1925000000}}})
else if(method==="thread/resume"){assert.equal(p.threadId,"t");reply({thread:{id:"t"},model:"model",modelProvider:"openai"})}
else if(method==="model/list")reply({data:[{model:"model",displayName:"Model"}]})
else if(method==="thread/goal/get")reply({goal:null})
else if(method==="thread/settings/update"){assert.equal(p.approvalPolicy,"on-request")
assert.equal(p.approvalsReviewer,configured?"auto_review":"user")
assert.equal(p.sandboxPolicy.type,configured?"workspaceWrite":"readOnly")
configured=true;reply({})}
else if(method==="thread/goal/set"){assert(configured);assert.equal(p.origin,"user");reply({goal:{...p,tokensUsed:0,timeUsedSeconds:0,status:"active"}})}
else if(method==="turn/start"){
assert.equal(p.approvalsReviewer,"auto_review")
const turn={id:p.collaborationMode.mode==="plan"?"a":"b"}
reply({turn});setTimeout(()=>{running=true;event("turn/started",{turn})},turn.id==="a"?0:40)
if(turn.id==="a"){
assert.equal(p.input[0].text,"hello")
for(const delta of ["ab","cd"])event("item/agentMessage/delta",{itemId:"one",delta})
item("agentMessage","one",{text:"abcde"})
item("reasoning","two",{summary:["thinking"]})
item("commandExecution","cmd",{command:"ls",aggregatedOutput:"ok",exitCode:0})
event("thread/tokenUsage/updated",{tokenUsage:{total:{inputTokens:7,outputTokens:8},last:{totalTokens:15},modelContextWindow:100}})
event("account/rateLimits/updated",{rateLimits:{primary:{usedPercent:4,windowDurationMins:300,resetsAt:1924500000}}})
item("contextCompaction","comp",{})
event("item/tool/requestUserInput",{isBlocking:true,questions:[{id:"q",question:"Which?",options:[{label:"one"}]}]},0)
}}
else if(method==="turn/steer"){assert.equal(p.expectedTurnId,"a");assert.equal(p.input[0].text,"edit");reply({turnId:"a"})}
else if(method==="turn/interrupt"){assert(running);assert.equal(p.turnId,"b");reply({});event("turn/completed",{turn:{id:"b",status:"interrupted"}})}
else if(id===0){assert.deepEqual(result.answers.q.answers,["one"]);event("item/commandExecution/requestApproval",{command:"ls"},1)}
else if(id===1){running=false;assert.equal(result.decision,"decline");item("plan","plan",{text:"Write tests"});event("turn/completed",{turn:{id:"a",status:"completed"}})}
else throw Error(method)
})`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const adapter = await openCodex(
    {
      cwd,
      executable,
      env: { PATH: process.env.PATH, OPENAI_API_KEY: "fake" },
      resume: "t",
      controls: { mode: "plan", permission: "read-only" },
      auth: "subscription",
    },
    (e) => events.push(e),
  )
  onTestFinished(() => adapter.close())
  await adapter.configure({ permission: "approve-for-me" })
  await adapter.goal?.({ action: "set", objective: "demo" })
  expect(events).toContainEqual(
    expect.objectContaining({ type: "goal", goal: expect.objectContaining({ objective: "demo" }) }),
  )
  expect(await adapter.start({ id: "u", text: "hello" })).toBe("a")
  await adapter.steer("a", { id: "v", text: "edit" })
  expect(events.filter((e) => e.type === "assistant").map((e) => e.text)).toEqual([
    "ab",
    "abcd",
    "abcde",
  ])
  for (const type of ["thinking", "tool-call", "tool-result", "compact", "usage"])
    expect(events.some((e) => e.type === type)).toBe(true)
  expect(events).toContainEqual({
    type: "limits",
    limits: { weekly: { used: 2, resetsAt: 1925000000000 } },
  })
  expect(events).toContainEqual({
    type: "limits",
    limits: { session: { used: 4, resetsAt: 1924500000000 } },
  })
  for (const [kind, answer] of [
    ["question", { answers: { q: ["one"] } }],
    ["permission", { choice: "decline" }],
    ["plan", { choice: "approve" }],
  ] as const) {
    const prompt = () => events.find((e) => e.type === "prompt" && e.kind === kind)
    await expect.poll(prompt).toBeDefined()
    const e = prompt()
    if (e?.type === "prompt")
      await adapter.answer(e.id, {
        ...answer,
        answers: kind === "question" ? { q: ["one"] } : undefined,
      })
  }
  await adapter.interrupt("b")
  await expect.poll(() => events.at(-1)).toMatchObject({ type: "ended", reason: "interrupted" })
})

test("Codex uses the selected custom provider and discloses permission scope and restrictions", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "codex-custom-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "provider")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const assert=require("node:assert")
assert(process.argv.includes('model_provider="pi-lab"'))
assert(process.argv.some(arg=>arg.includes("https://example.invalid/v1")))
assert(!process.argv.join(" ").includes("fake-key"))
assert.equal(process.env.PI_LAB_PROVIDER_API_KEY,"fake-key")
const send=msg=>console.log(JSON.stringify(msg))
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
const {id,method,result}=JSON.parse(line)
if(method==="initialized")return
if(method==="thread/start")return send({id,result:{thread:{id:"t"},modelProvider:"pi-lab",model:"example"}})
if(method==="model/list")return send({id,result:{data:[]}})
if(method==="turn/start"){
 send({id,result:{turn:{id:"turn"}}})
 send({method:"item/commandExecution/requestApproval",id:9,params:{threadId:"t",command:"ls",availableDecisions:["decline","cancel"],additionalPermissions:{network:{enabled:true}}}})
 send({method:"item/permissions/requestApproval",id:10,params:{threadId:"t",permissions:{network:{enabled:true}}}})
 return
}
send({id,result:{}})
})`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const adapter = await openCodex(
    {
      cwd,
      executable,
      env: { PATH: process.env.PATH, PI_LAB_PROVIDER_API_KEY: "fake-key" },
      auth: "other-provider",
      provider: "custom",
      providerUrl: "https://example.invalid/v1",
      controls: { model: "example" },
    },
    (e) => events.push(e),
  )
  onTestFinished(() => adapter.close())
  await adapter.start({ id: "test", text: "hi" })
  const prompts = () => events.filter((e) => e.type === "prompt")
  await expect.poll(prompts).toHaveLength(2)
  const [command, profile] = prompts()
  expect(command?.options.map((o) => o.id)).toEqual(["decline", "cancel"])
  expect(command?.detail).toContain("network")
  expect(profile?.options[0]?.label).toBe("Allow for this turn")
  await expect(adapter.answer("9", { choice: "accept" })).rejects.toThrow()
})

test("Codex answers async choice cards after turn completion in the same conversation", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "codex-async-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "provider")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const send=msg=>console.log(JSON.stringify(msg))
const assert=require("node:assert")
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params}=JSON.parse(line)
 if(method==="initialized")return
 if(method==="thread/start")return send({id,result:{thread:{id:"t"},model:"model",modelProvider:"pi_lab_openai"}})
 if(method==="model/list")return send({id,result:{data:[]}})
 if(method==="turn/start"){
  assert.equal(params.threadId,"t")
  if(params.input[0].text!=="hi"){
    assert(params.input[0].text.includes("Red"))
    return send({id,result:{turn:{id:"2"}}})
  }
  send({id,result:{turn:{id:"1"}}})
  send({method:"turn/started",params:{threadId:"t",turn:{id:"1"}}})
  send({method:"item/completed",params:{threadId:"t",turnId:"1",item:{type:"agentMessage",delivery:"async",id:"m",questions:[{title:"Color?",options:["Red","Blue"]}]}}})
  return send({method:"turn/completed",params:{threadId:"t",turn:{id:"1",status:"completed"}}})
 }
 send({id,result:{}})
})`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const launch = {
    cwd,
    executable,
    env: { PATH: process.env.PATH, OPENAI_API_KEY: "fake-key" },
    auth: "shell" as const,
    controls: {},
  }
  await expect(
    openCodex({ ...launch, env: { ...launch.env, CODEX_API_KEY: "different" } }, () => {}),
  ).rejects.toThrow("Ambiguous")
  const adapter = await openCodex(launch, (e) => events.push(e))
  onTestFinished(() => adapter.close())
  await adapter.start({ id: "test", text: "hi" })
  await expect.poll(() => events.at(-1)?.type).toBe("ended")
  const card = events.find((e) => e.type === "prompt")
  if (!card) throw Error("Missing question")
  await adapter.answer(card.id, { answers: { [card.questions?.[0]?.id ?? ""]: ["Red"] } })
  expect(events).toContainEqual({ type: "started", turnId: "2" })
})

test("Codex sends and answers only through a loaded child in the owner's session tree", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "direct-test-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "provider")
  writeFileSync(
    executable,
    `#!/bin/sh
exec '${process.execPath}' '${join(process.cwd(), "tests/e2e/fixtures/directCodex.cjs")}' '${cwd}' "$@"
`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const adapter = await openCodex(
    { cwd, executable, env: { PATH: process.env.PATH }, controls: {}, auth: "subscription" },
    (event) => events.push(event),
  )
  onTestFinished(() => adapter.close())
  const state = join(cwd, "state")
  for (const value of ["wrong", "foreign", "false", "null", "missing"]) {
    writeFileSync(state, value)
    expect(await adapter.childInput?.("blue", "root")).toBeNull()
  }
  writeFileSync(state, "idle")
  expect(await adapter.childInput?.("other", "root")).toBeNull()
  expect(await adapter.childInput?.("blue", "other")).toBeNull()
  const send = await adapter.childInput?.("blue", "root")
  expect(send).toBeTypeOf("function")
  writeFileSync(state, "wrong")
  await send?.("ask")
  await expect.poll(() => readFileSync(join(cwd, "args"), "utf8")).toContain("answer blue rejected")
  expect(events.filter((e) => e.type === "prompt")).toEqual([])
})

/** A stand-in for Codex posts an authenticated call to the launch's actual MCP server. */
test.for([
  true,
  false,
])("Codex exposes the chat reaction tool only when enabled (%s)", async (enabled, {
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "codex-react-"))
  onTestFinished(() => rmSync(cwd, { recursive: true }))
  const executable = join(cwd, "provider")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const send = data => console.log(JSON.stringify(data))
const config = process.argv.find(arg => arg.startsWith('mcp_servers.pi_lab_reactions='))
require('node:readline').createInterface({input:process.stdin}).on('line',async line=>{
 const {id,method}=JSON.parse(line)
 if(method==='initialized')return
 if(method==='thread/resume')return send({id,result:{thread:{id:'t'},model:'m'}})
 if(method==='model/list')return send({id,result:{data:[]}})
 if(method==='turn/start'){
   send({id,result:{turn:{id:'a'}}})
   if(config){
    const url=config.match(/url="([^"]+)"/)[1]
    const token=process.env[config.match(/bearer_token_env_var="([^"]+)"/)[1]]
    const item={type:'mcpToolCall',id:'c',server:'pi_lab_reactions',tool:'react',arguments:{emoji:'🎉'}}
    const notify=method=>send({method,params:{threadId:'t',turnId:'a',item}})
    notify('item/started')
    const reply=await fetch(url,{
     method:'POST',
     headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
     body: JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'react',arguments:item.arguments}})
    })
    if(!reply.ok)process.exit(1)
    await reply.text()
    notify('item/completed')
   }
   return send({method:'turn/completed',params:{threadId:'t',turn:{id:'a',status:'completed'}}})
 }
 send({id,result:{}})
})`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const reactions: string[] = []
  const agent = await openCodex(
    {
      cwd,
      executable,
      env: { PATH: process.env.PATH },
      auth: "shell",
      controls: {},
      resume: "t",
      react: enabled ? (emoji) => reactions.push(emoji) : undefined,
    },
    (event) => events.push(event),
  )
  onTestFinished(() => agent.close())
  await agent.start({ id: "u", text: "hi" })
  await expect.poll(() => events.at(-1)?.type).toBe("ended")
  expect(reactions).toEqual(enabled ? ["🎉"] : [])
  expect(
    events.filter((event) => event.type === "tool-call" || event.type === "tool-result"),
  ).toEqual([])
})

test("Codex stops working when its goal is paused or cleared, but not when a met goal is cleared", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "codex-goal-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "provider")
  // Like the real app-server, an active goal starts its own turn and pausing alone lets it run on.
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const send=msg=>console.log(JSON.stringify(msg))
const event=(method,params)=>send({method,params:{threadId:"t",...params}})
let turn=0,goal
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
const {id,method,params:p}=JSON.parse(line)
const reply=result=>send({id,result})
const start=()=>event("turn/started",{turn:{id:String(++turn)}})
if(method==="thread/start")reply({thread:{id:"t"},model:"model",modelProvider:"openai"})
else if(method==="model/list")reply({data:[]})
else if(method==="thread/goal/clear")reply({})
else if(method==="thread/goal/set"){goal={...goal,...p};reply({goal});if(p.status==="active")start()}
else if(method==="turn/start"){goal={...goal,status:"complete"};event("thread/goal/updated",{goal});start();reply({turn:{id:String(turn)}})}
else if(method==="turn/interrupt"){reply({});event("turn/completed",{turn:{id:p.turnId,status:"interrupted"}})}
else if(id!==undefined)reply({})
})`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const adapter = await openCodex(
    { cwd, executable, env: { PATH: process.env.PATH }, controls: {}, auth: "shell" },
    (e) => events.push(e),
  )
  onTestFinished(() => adapter.close())
  const seen = (event: object) =>
    expect.poll(() => events).toContainEqual(expect.objectContaining(event))
  await adapter.goal?.({ action: "set", objective: "demo" })
  await seen({ type: "started", turnId: "1" })
  await adapter.goal?.({ action: "pause" })
  await seen({ type: "ended", turnId: "1", reason: "interrupted" })
  await adapter.goal?.({ action: "resume" })
  await seen({ type: "started", turnId: "2" })
  await adapter.goal?.({ action: "clear" })
  await seen({ type: "ended", turnId: "2", reason: "interrupted" })
  await adapter.start({ id: "u", text: "hello" })
  await seen({ type: "goal", goal: expect.objectContaining({ status: "complete" }) })
  await adapter.goal?.({ action: "clear" })
  await seen({ type: "started", turnId: "3" })
  expect(events.some((e) => e.type === "ended" && e.turnId === "3")).toBe(false)
})
