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
