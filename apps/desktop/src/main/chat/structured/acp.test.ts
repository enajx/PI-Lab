import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { openAgy } from "./acp"
import type { Event } from "./protocol"

/** Stand-in ACP agent with overlapping prompts and a request whose id is zero. */
const provider = `#!/usr/bin/env node
const assert = require("node:assert/strict")
const send=body=>console.log(JSON.stringify({jsonrpc:"2.0",...body}))
const request=(method,params,id)=>send({method,params:{sessionId:"s",...params},id})
const update=(sessionUpdate,fields)=>request("session/update",{update:{sessionUpdate,...fields}})
let first,authenticated=false
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {jsonrpc,method,params:p,id,result}=JSON.parse(line)
 assert.equal(jsonrpc,"2.0")
 const reply=result=>send({id,result})
 if(method==="initialize"){
 assert.equal(process.argv[2],"acp")
 assert.equal(p.protocolVersion,1)
 reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}},authMethods:[{id:"gemini-api-key"}]})
 }else if(method==="authenticate"){
 assert.deepEqual(p,{methodId:"gemini-api-key"})
 assert.equal(process.env.GEMINI_API_KEY,"fake")
 authenticated=true
 reply({})
 }else if(method==="session/new"){
 assert(authenticated)
 reply({sessionId:"s"})
 }else if(method==="session/resume"){
 assert(!process.env.GEMINI_API_KEY)
 assert.equal(p.sessionId,"s")
 reply({modes:{currentModeId:"default",availableModes:[{id:"plan",name:"Plan"},{id:"default",name:"Default"}]}})
 }else if(method==="session/set_mode"){
 assert.equal(p.modeId,"plan")
 reply({})
 }else if(method==="session/prompt"){
 if(p.prompt[0].text==="edit"){reply({stopReason:"end_turn"});return}
 first=id
 update("agent_thought_chunk",{content:{type:"text",text:"consider"}})
 for(const text of ["he","llo"])update("agent_message_chunk",{content:{type:"text",text}})
 update("tool_call",{toolCallId:"t",title:"list",rawInput:{command:"ls"}})
 update("tool_call_update",{toolCallId:"t",status:"completed",rawOutput:"files"})
 update("usage_update",{used:8,size:50})
 update("compaction_update",{compactionId:"comp",status:"completed"})
 request("session/request_permission",{toolCall:{toolCallId:"write",title:"Write",_meta:{"opencode/child-session":{id:"blue"}}},options:[{optionId:"allow",name:"Allow",kind:"allow_once"}]},0)
 }else if(id===0){
 assert.deepEqual(result,{outcome:{outcome:"selected",optionId:"allow"}})
 request("elicitation/create",{_meta:{childSessionId:"blue"},mode:"form",message:"Choose",requestedSchema:{type:"object",required:["fruit"],properties:{fruit:{type:"string",enum:["apple","pear"]}}}},"q")
 }else if(id==="q"){
 assert.deepEqual(result,{action:"accept",content:{fruit:"apple"}})
 update("agent_message_chunk",{content:{type:"text",text:"ok"}})
 request("session/request_permission",{toolCall:{toolCallId:"plan",title:"Approve plan"},options:[{optionId:"accept",name:"Approve",kind:"allow_once"}]},"plan")
 }else if(method==="session/cancel"){
 assert.equal(p.sessionId,"s")
 }else if(id==="plan"){
 assert.deepEqual(result,{outcome:{outcome:"cancelled"}})
 if(first!==undefined)send({id:first,result:{stopReason:"cancelled"}})
 }else throw Error(method)
})
`

test("agy resumes, streams, answers by id and steers without ending the active turn", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "acp-test-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "agent")
  writeFileSync(executable, provider, { mode: 0o700 })
  const events: Event[] = []
  const launch = {
    cwd,
    executable,
    env: { PATH: process.env.PATH, GEMINI_API_KEY: "fake" },
    controls: {},
  }
  const keyAgent = await openAgy({ ...launch, auth: "api-key" }, (e) => events.push(e))
  await keyAgent.close()
  const agent = await openAgy(
    { ...launch, auth: "subscription", resume: "s", controls: { mode: "plan" } },
    (e) => events.push(e),
  )
  onTestFinished(() => agent.close())
  const turn = await agent.start({ id: "first", text: "go" })
  await expect.poll(() => events.some((e) => e.type === "prompt")).toBe(true)
  expect(events.find((e) => e.type === "prompt")).toMatchObject({ childConversationId: "blue" })
  expect(events.filter((e) => e.type === "assistant").map((e) => e.text)).toEqual(["he", "hello"])
  for (const type of ["thinking", "tool-call", "tool-result", "compact", "usage"])
    expect(events.some((e) => e.type === type)).toBe(true)
  await agent.steer(turn, { id: "second", text: "edit" })
  for (const kind of ["permission", "question"]) {
    const prompt = () => events.find((e) => e.type === "prompt" && e.kind === kind)
    await expect.poll(prompt).toBeDefined()
    const e = prompt()
    if (e?.type !== "prompt") throw Error("Missing prompt")
    expect(e.childConversationId).toBe("blue")
    if (kind === "permission")
      await expect(agent.answer(e.id, { choice: "unknown" })).rejects.toThrow()
    await agent.answer(
      e.id,
      kind === "permission" ? { choice: "allow" } : { answers: { fruit: ["apple"] } },
    )
  }
  await expect.poll(() => events.at(-1)).toMatchObject({ type: "prompt", kind: "plan" })
  expect(events).toContainEqual(expect.objectContaining({ type: "assistant", text: "ok" }))
  expect(events.some((e) => e.type === "ended")).toBe(false)
  await agent.interrupt(turn)
  await expect
    .poll(() => events.at(-1))
    .toMatchObject({ type: "ended", reason: "interrupted", turnId: turn })
})

test("agy rejects only the failed steer and can cancel with another steer awaiting a reply", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "acp-steer-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "agent")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const assert=require("node:assert/strict")
const send=body=>console.log(JSON.stringify({jsonrpc:"2.0",...body}))
let first,pending
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params:p}=JSON.parse(line)
 if(method==="initialize")send({id,result:{protocolVersion:1}})
 else if(method==="session/new"){
 assert.equal(process.env.GEMINI_API_KEY,"fake")
 assert.equal(process.env.AGY_ADC_AUTH,"true")
 send({id,result:{sessionId:"s"}})
 }else if(method==="session/prompt"){
 const text=p.prompt[0].text
 if(text==="start")first=id
 else if(text==="pending")pending=id
 else if(text==="replace"){
   pending=id
   send({id:first,result:{stopReason:"end_turn"}})
   first=undefined
   send({method:"session/update",params:{sessionId:"s",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"still running"}}}})
 }
 else if(text==="refuse")send({id,error:{code:-32001,message:"steer refused"}})
 else send({id,result:{stopReason:"end_turn"}})
 }else if(method==="session/cancel"){
 send({id:pending,result:{stopReason:"cancelled"}})
 if(first!==undefined)send({id:first,result:{stopReason:"cancelled"}})
 }else throw Error(method)
})`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const agent = await openAgy(
    {
      cwd,
      executable,
      auth: "shell",
      env: { PATH: process.env.PATH, GEMINI_API_KEY: "fake", AGY_ADC_AUTH: "true" },
      controls: {},
    },
    (e) => events.push(e),
  )
  onTestFinished(() => agent.close())
  const turn = await agent.start({ id: "1", text: "start" })
  const waiting = agent.steer(turn, { id: "2", text: "pending" }).then(
    () => "ok",
    (err) => String(err),
  )
  await expect(agent.steer(turn, { id: "3", text: "refuse" })).rejects.toThrow("steer refused")
  await agent.steer(turn, { id: "4", text: "edit" })
  expect(events.some((e) => e.type === "ended")).toBe(false)
  await agent.interrupt(turn)
  expect(await waiting).toContain("cancelled")
  await expect
    .poll(() => events.at(-1))
    .toMatchObject({ type: "ended", reason: "interrupted", turnId: turn })
  const next = await agent.start({ id: "5", text: "start" })
  const replacement = agent.steer(next, { id: "6", text: "replace" }).then(() => "ok", String)
  await expect
    .poll(() => events.some((e) => e.type === "assistant" && e.text === "still running"))
    .toBe(true)
  expect(events.some((e) => e.type === "ended" && e.turnId === next)).toBe(false)
  await agent.interrupt(next)
  expect(await replacement).toContain("cancelled")
  expect(events.at(-1)).toMatchObject({ type: "ended", turnId: next, reason: "interrupted" })
})

test("agy stand-in can call only this chat's reaction tool over MCP", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "acp-reactions-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "agent")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const send = body => console.log(JSON.stringify({ jsonrpc:"2.0", ...body }))
const update = fields => send({method:"session/update",params:{sessionId:"s", update:{toolCallId:"r",...fields}}})
let server, permission
require("node:readline").createInterface({input:process.stdin}).on("line", async line => {
  const {id,method,params,result} = JSON.parse(line)
  if(id==="allow-reaction") return permission(result.outcome.optionId)
  if(method==="initialize") send({id,result:{protocolVersion:1,agentCapabilities:{mcpCapabilities:{http:true}}}})
  if(method==="session/new") {
    server = params.mcpServers[0]
    send({id,result:{sessionId:"s"}})
  }
  if(method==="session/prompt"){
    const reply = text => {
      update({sessionUpdate:"agent_message_chunk",content:{type:"text",text}})
      send({id,result:{stopReason:"end_turn"}})
    }
    if(!server) return reply("No tools")
    const call = async (token,method,params) => fetch(server.url, {
      method:"POST",
      headers:{"Authorization":token, "Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})
    })
    const token = server.headers.find(h=>h.name==="Authorization").value
    const denied = await call("Bearer other","tools/list",{})
    const list = await (await call(token,"tools/list",{})).json()
    const args = {name:"react",arguments:{emoji:"🧑🏽‍💻"}}
    const toolCall = {sessionUpdate:"tool_call",toolCallId:"r",name:"call_mcp_tool",title:"MCP Tool react",
      rawInput:{Arguments:args.arguments,ServerName:server.name,ToolName:"react"}}
    update(toolCall)
    send({id:"allow-reaction",method:"session/request_permission",params:{sessionId:"s",toolCall,
      options:[{optionId:"allow",name:"Allow",kind:"allow_once"},{optionId:"deny",name:"Deny",kind:"reject_once"}]}})
    const choice=await new Promise(resolve=>permission=resolve)
    if(choice!=="allow") return reply("denied")
    const result = await (await call(token,"tools/call",args)).json()
    update({sessionUpdate:"tool_call_update",status:"completed",rawOutput:result.result})
    reply([denied.status,list.result.tools[0].name,result.result.isError?"error":"ok"].join(" "))
  }
})`,
    { mode: 0o700 },
  )
  const launch = {
    cwd,
    executable,
    env: { PATH: process.env.PATH },
    controls: {},
    auth: "shell" as const,
  }
  const reactions: string[] = []
  for (const enabled of [false, true]) {
    const events: Event[] = []
    const agent = await openAgy(
      { ...launch, react: enabled ? (emoji: string) => reactions.push(emoji) : undefined },
      (e) => events.push(e),
    )
    onTestFinished(() => agent.close())
    await agent.start({ id: "1", text: "finished" })
    if (enabled) {
      await expect
        .poll(() => events.find((e) => e.type === "prompt"))
        .toMatchObject({ kind: "permission" })
      expect(reactions).toEqual([])
      const id = events.find((e) => e.type === "prompt")?.id
      if (!id) throw Error("Missing permission request")
      await agent.answer(id, { choice: "allow" })
    }
    await expect.poll(() => events.at(-1)).toMatchObject({ type: "ended" })
    expect(events.find((e) => e.type === "assistant")?.text).toBe(
      enabled ? "403 react ok" : "No tools",
    )
    expect(events.filter((e) => e.type.startsWith("tool-"))).toHaveLength(0)
  }
  expect(reactions).toEqual(["🧑🏽‍💻"])
})

test("agy sets, pauses, resumes and clears a goal through its goal command", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "acp-goal-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "agent")
  // The markers and the command list are those of agy 1.6.6.
  writeFileSync(
    executable,
    `#!/usr/bin/env node
// One write, so the command list always comes with the session reply.
let batch
const send=body=>{const line=JSON.stringify({jsonrpc:"2.0",...body})+"\\n";if(batch!==undefined)batch+=line;else process.stdout.write(line)}
const update=data=>send({method:"session/update",params:{sessionId:"s",update:data}})
const say=text=>update({sessionUpdate:"agent_message_chunk",content:{type:"text",text}})
let waiting,clears=0
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,params,id}=JSON.parse(line)
 const reply=result=>send({id,result})
 if(method==="initialize")reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}})
 else if(method==="session/new"||method==="session/resume"){
 batch=""
 reply({sessionId:"s"})
 update({sessionUpdate:"available_commands_update",availableCommands:[{name:"goal",description:"Goal"}]})
 process.stdout.write(batch);batch=undefined
 }else if(method==="session/cancel")send({id:waiting,result:{stopReason:"cancelled"}})
 else if(method==="session/prompt"){
 const text=params.prompt[0].text
 if(text==="/goal clear"&&++clears>1)say("There is no goal.")
 else if(text==="/goal clear"){say("Goal cleared.\\n\\n<!-- GOAL_");say("CANCELLED -->")}
 else if(/wait/.test(text)){waiting=id;return}
 else if(/stuck/.test(text))say("Which one?")
 else {say("Done.");say("\\n<!-- GOAL_COMPLETE -->")}
 reply({stopReason:"end_turn"})
 }else throw Error(method)
})`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const launch = {
    cwd,
    executable,
    env: { PATH: process.env.PATH },
    controls: {},
    auth: "shell" as const,
  }
  const agent = await openAgy(launch, (e) => events.push(e))
  onTestFinished(() => agent.close())
  await expect.poll(() => events.at(-1)).toMatchObject({ type: "controls", goals: true })
  const goals = () => events.flatMap((e) => (e.type === "goal" ? [e.goal?.status ?? null] : []))
  const run = async (text: string, reason: string) => {
    const turnId = await agent.start({ id: `${events.length}`, text })
    await expect.poll(() => events.at(-1)).toMatchObject({ type: "ended", turnId, reason })
  }
  expect(await agent.goal?.({ action: "set", objective: "tests pass" })).toBe("/goal tests pass")
  await run("/goal tests pass", "completed")
  expect(goals()).toEqual(["active", "complete"])
  expect(events.filter((e) => e.type === "assistant").at(-1)).toMatchObject({ text: "Done." })
  expect(await agent.goal?.({ action: "clear" })).toBeUndefined()

  await run("/goal stuck", "completed")
  expect(goals().slice(2)).toEqual([null, "active", "paused"])
  expect(await agent.goal?.({ action: "resume" })).toBe("/goal stuck")
  const turn = await agent.start({ id: "long", text: "wait" })
  expect(goals().at(-1)).toBe("active")
  await agent.goal?.({ action: "pause" })
  await expect
    .poll(() => events.at(-1))
    .toMatchObject({ type: "ended", reason: "interrupted", turnId: turn })
  expect(goals().at(-1)).toBe("paused")
  expect(await agent.goal?.({ action: "clear" })).toBe("/goal clear")
  await run("/goal clear", "completed")
  expect(goals().at(-1)).toBeNull()
  expect(events.filter((e) => e.type === "assistant").at(-1)).toMatchObject({
    text: "Goal cleared.",
  })

  // agy answers without its marker when it no longer has the goal.
  await run("/goal stuck", "completed")
  await run("/goal clear", "completed")
  expect(goals().at(-1)).toBeNull()

  const resumed: Event[] = []
  const saved = { objective: "stuck", status: "active" }
  const again = await openAgy({ ...launch, resume: "s", goal: saved }, (e) => resumed.push(e))
  onTestFinished(() => again.close())
  expect(resumed.find((e) => e.type === "goal")).toEqual({
    type: "goal",
    goal: { objective: "stuck", status: "paused" },
  })
})
