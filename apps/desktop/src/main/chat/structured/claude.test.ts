import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import { openClaude } from "./claude"
import type { Event } from "./protocol"

/** Use the published SDK, with a stand-in for the signed-in binary. */
const cli = `#!/usr/bin/env node
const send = data => console.log(JSON.stringify(data))
const ask = (name,input) => send({type:'control_request',request_id:name,request:{subtype:'can_use_tool',tool_name:name,tool_use_id:name,input,agent_id:name==='Read'?'blue':undefined}})
const finish = () => send({type:'result',subtype:'success',usage:{input_tokens:5,output_tokens:9},modelUsage:{previous:{contextWindow:500},current:{contextWindow:100}},result:'Done'})
const stream = event => send({type:'stream_event',event})
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const msg=JSON.parse(line)
 if (msg.type==='control_request') {
   if (msg.request.subtype==='get_usage' && msg.request.skip_behaviors) {
     const rate_limits={five_hour:{utilization:0,resets_at:null},seven_day:{utilization:2,resets_at:'2031-01-01T00:00:00.000Z'}}
     return send({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:{rate_limits}}})
   }
   send({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:{models:[],account:{subscriptionType:'Claude Pro'}}}})
   if(msg.request.subtype==='interrupt') finish()
 } else if(msg.type==='user') {
   if(msg.message.content==='Wait') return
   if(msg.message.content==='Change'){
     if(msg.priority==='now' && msg.uuid==='abb4cbb5-9e97-4fd7-acbf-69bf68f372ef' && msg.origin.kind==='human') ask('AskUserQuestion',{questions:[{question:'Which?',options:[{label:'A'},{label:'B'}]}]})
     return
   }
   if(process.env.ANTHROPIC_API_KEY || process.env.CLAUDECODE || !process.argv.includes('--include-partial-messages')) process.exit(1)
   stream({type:'message_start',message:{id:'m'}})
   stream({type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'Think'}})
   stream({type:'content_block_delta',index:1,delta:{type:'text_delta',text:'Do'}})
   stream({type:'content_block_delta',index:1,delta:{type:'text_delta',text:'ne'}})
   send({type:'assistant',message:{id:'m',model:'current',usage:{input_tokens:11,output_tokens:5},content:[{type:'text',text:'Done'}]}})
   send({type:'assistant',message:{id:'m',content:[{type:'tool_use',id:'call',name:'Read',input:{}}]}})
   ask('Read',{})
 } else if(msg.type==='control_response') {
   const {response,request_id}=msg.response
   if(request_id==='Read' && response.behavior==='deny'){
     send({type:'user',message:{content:[{type:'tool_result',tool_use_id:'call',content:'Denied',is_error:true}]}})
     ask('ExitPlanMode',{plan:'Proposed plan'})
   }
   if(request_id==='ExitPlanMode' && response.behavior==='allow'){
     send({type:'system',subtype:'compact_boundary',uuid:'compact'})
     finish()
   }
   if(request_id==='AskUserQuestion' && response.updatedInput.answers['Which?']==='A') finish()
 }
})
`
test("Claude SDK streams, answers and controls a turn through the user's executable", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "claude-test-"))
  onTestFinished(() => rmSync(cwd, { recursive: true }))
  const executable = join(cwd, "claude")
  writeFileSync(executable, cli, { mode: 0o700 })
  const events: Event[] = []
  const agent = await openClaude(
    { cwd, executable, env: { PATH: process.env.PATH }, auth: "subscription", controls: {} },
    (event) => events.push(event),
  )
  onTestFinished(() => agent.close())
  const seen = async (expected: Partial<Event>) =>
    vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining(expected)), {
      timeout: 2500,
    })
  const turnId = await agent.start({ id: randomUUID(), text: "Start" })
  await seen({ type: "prompt", kind: "permission", id: "Read" })
  expect(events.find((e) => e.type === "prompt")).toMatchObject({ childConversationId: "blue" })
  await agent.answer("Read", { choice: "deny" })
  await seen({ type: "prompt", kind: "plan", detail: "Proposed plan" })
  await agent.answer("ExitPlanMode", { choice: "approve" })
  await seen({ type: "ended", turnId, reason: "completed" })
  await seen({ type: "tool-call", name: "Read" })
  await seen({ type: "tool-result", id: "call", failed: true })
  await seen({ type: "thinking", text: "Think" })
  await seen({ type: "usage", input: 5, output: 9, context: 16, limit: 100 })
  await seen({ type: "compact", id: "compact" })
  await seen({
    type: "limits",
    limits: {
      session: { used: 0 },
      weekly: { used: 2, resetsAt: Date.UTC(2031, 0, 1) },
    },
  })
  const text = events.filter((e) => e.type === "assistant")
  expect(text[0]?.text).toBe("Do")
  expect(text.at(-1)?.text).toBe("Done")
  expect(new Set(text.map((e) => e.id)).size).toBe(1)
  await agent.configure({ mode: "plan", model: "sonnet" })
  const next = await agent.start({ id: randomUUID(), text: "Wait" })
  await agent.steer(next, { id: "abb4cbb5-9e97-4fd7-acbf-69bf68f372ef", text: "Change" })
  await seen({ type: "prompt", kind: "question" })
  await agent.answer("AskUserQuestion", { answers: { "Which?": ["A"] } })
  await seen({ type: "ended", turnId: next, reason: "completed" })
  const last = await agent.start({ id: randomUUID(), text: "Wait" })
  await agent.interrupt(last)
  await seen({ type: "ended", turnId: last, reason: "interrupted" })
})

test("Claude SDK rejects an API key source when Subscription was chosen", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "claude-key-test-"))
  onTestFinished(() => rmSync(cwd, { recursive: true }))
  const executable = join(cwd, "claude")
  writeFileSync(
    executable,
    cli.replace("account:{", "account:{apiKeySource:'ANTHROPIC_API_KEY',"),
    { mode: 0o700 },
  )
  await expect(
    openClaude(
      { cwd, executable, env: { PATH: process.env.PATH }, auth: "subscription", controls: {} },
      () => {},
    ).then((agent) => agent.close()),
  ).rejects.toThrow("subscription")
})

test.for([
  "default",
  "auto",
  "bypassPermissions",
])("Claude SDK permissions respect the %s launch", async (permission, { onTestFinished }) => {
  const cwd = mkdtempSync(join(tmpdir(), "claude-permissions-"))
  onTestFinished(() => rmSync(cwd, { recursive: true }))
  const executable = join(cwd, "claude")
  writeFileSync(executable, cli, { mode: 0o700 })
  const events: Event[] = []
  const agent = await openClaude(
    {
      cwd,
      executable,
      env: { PATH: process.env.PATH },
      auth: "subscription",
      controls: { permission },
    },
    (e) => events.push(e),
  )
  onTestFinished(() => agent.close())
  const controls = events.find((e) => e.type === "controls")
  const fullAccess = permission === "bypassPermissions"
  expect(controls?.permissions?.some((p) => p.id === "bypassPermissions")).toBe(fullAccess)
  await agent.configure({ permission: "default" })
  const change = agent.configure({ permission: "bypassPermissions" })
  if (fullAccess) await change
  else await expect(change).rejects.toThrow("Unsupported Claude permission")
})

test.for([
  true,
  false,
])("Claude SDK exposes the chat reaction tool only when enabled (%s)", async (enabled, {
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "claude-react-"))
  onTestFinished(() => rmSync(cwd, { recursive: true }))
  const executable = join(cwd, "claude")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const send = data => console.log(JSON.stringify(data))
const result = () => send({type:'result',subtype:'success',usage:{input_tokens:5,output_tokens:9},modelUsage:{},result:'Done'})
let server
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const msg=JSON.parse(line)
 if(msg.type==='control_request'){
   if(msg.request.subtype==='initialize')server=msg.request.sdkMcpServers?.[0]
   send({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:{models:[],account:{}}}})
 }else if(msg.type==='user'){
   if(!server)return result()
   const name='mcp__'+server+'__react'
   const input={emoji:'👩🏽‍🔬'}
   send({type:'assistant',message:{id:'m',content:[{type:'tool_use',id:'call',name,input}]}})
   send({type:'control_request',request_id:'check',request:{subtype:'can_use_tool',tool_name:name,
    tool_use_id:'call',input,mcp_server:{name:server,source:'sdk'}}})
 }else if(msg.type==='control_response' && msg.response.request_id==='check'){
   if(msg.response.response?.behavior!=='allow')process.exit(1)
   const input=msg.response.response.updatedInput
   send({type:'control_request',request_id:'call',request:{subtype:'mcp_message',server_name:server,
    message:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'react',arguments:input}}}})
 }else if(msg.type==='control_response' && msg.response.request_id==='call'){
   const reply=msg.response.response?.mcp_response?.result
   if(!reply || reply.isError)process.exit(1)
   send({type:'user',message:{content:[{type:'tool_result',tool_use_id:'call',content:reply.content}]}})
   result()
 }
})`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const reactions: string[] = []
  const agent = await openClaude(
    {
      cwd,
      executable,
      env: { PATH: process.env.PATH },
      auth: "shell",
      controls: {},
      react: enabled ? (emoji) => reactions.push(emoji) : undefined,
    },
    (event) => events.push(event),
  )
  onTestFinished(() => agent.close())
  await agent.start({ id: randomUUID(), text: "hi" })
  await expect.poll(() => events.at(-1)?.type).toBe("ended")
  expect(reactions).toEqual(enabled ? ["👩🏽‍🔬"] : [])
  expect(
    events.filter((event) => event.type === "tool-call" || event.type === "tool-result"),
  ).toEqual([])
})
