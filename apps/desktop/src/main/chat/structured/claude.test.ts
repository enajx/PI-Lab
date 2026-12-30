import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, type TestContext, test, vi } from "vitest"
import { openClaude } from "./claude"
import type { Event, Goal } from "./protocol"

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

/** A stand-in that answers /goal as Claude Code 2.1.358 does. GOAL is the goal of a resumed chat. */
const goalCli = `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const send = data => console.log(JSON.stringify(data))
let goal = process.argv.some(a => a.startsWith('--resume')) ? process.env.GOAL : undefined
const usage = {input_tokens:0,output_tokens:0}
const finish = () => send({type:'result',subtype:'success',usage,modelUsage:{current:{contextWindow:100}},result:''})
const say = (model,text) => send({type:'assistant',uuid:text,message:{id:text,model,usage:model==='current'?{input_tokens:7,output_tokens:1}:usage,content:[{type:'text',text}]}})
const work = () => {
  if (/wait/.test(goal)) return
  say('current','Working')
  if (!/give up/.test(goal)) goal = undefined
  finish()
}
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const msg=JSON.parse(line)
 if (msg.type==='control_request') {
   const commands = process.env.NO_GOAL ? [] : [{name:'goal',description:'',argumentHint:''}]
   send({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:{models:[],commands,account:{}}}})
   if (msg.request.subtype==='interrupt') finish()
   return
 }
 if (msg.type!=='user') return
 const text = msg.message.content
 appendFileSync('sent', JSON.stringify(text)+'\\n')
 if (text==='/goal') {
   if (process.env.EXIT) process.exit(1)
   if (process.env.SILENT) return
   if (process.env.SLOW) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,+process.env.SLOW)
   say('<synthetic>', goal ? 'Goal active: '+goal+' (9 turns)\\nLast check: not yet (still open)' : 'No goal set. Usage: \`/goal <condition>\`')
   finish()
 } else if (text==='/goal clear') {
   setTimeout(() => {
     say('<synthetic>', goal ? 'Goal cleared: '+goal : 'No goal set')
     goal = undefined
     finish()
   }, process.env.SLOW ? 300 : 0)
 } else if (text.startsWith('/goal ')) {
   goal = text.slice(6)
   say('<synthetic>', 'Goal set: '+goal)
   work()
 } else if (goal) work()
 else { say('current','Hello'); finish() }
})
`

/** Open the goal stand-in and record its events and the messages it received. */
async function goalAgent(
  onTestFinished: TestContext["onTestFinished"],
  env: Record<string, string>,
  resume: string | undefined,
  goal: Goal | null,
) {
  const cwd = mkdtempSync(join(tmpdir(), "claude-goal-"))
  onTestFinished(() => rmSync(cwd, { recursive: true }))
  const executable = join(cwd, "claude")
  writeFileSync(executable, goalCli, { mode: 0o700 })
  const events: Event[] = []
  const agent = await openClaude(
    {
      cwd,
      executable,
      env: { PATH: process.env.PATH, ...env },
      auth: "shell",
      controls: {},
      resume,
      goal,
    },
    (event) => events.push(event),
  )
  onTestFinished(() => agent.close())
  const run = (text: string) => agent.start({ id: randomUUID(), text })
  const ended = (turnId: string, reason: string) =>
    vi.waitFor(
      () =>
        expect(events).toContainEqual(expect.objectContaining({ type: "ended", turnId, reason })),
      { timeout: 7000 },
    )
  const goals = () => events.flatMap((e) => (e.type === "goal" ? [e.goal?.status ?? null] : []))
  const sent = () =>
    readFileSync(join(cwd, "sent"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
  return { agent, events, run, ended, goals, sent }
}

test("Claude reports a goal as met only when Claude Code no longer has it", async ({
  onTestFinished,
}) => {
  const { agent, events, run, ended, goals, sent } = await goalAgent(
    onTestFinished,
    {},
    undefined,
    null,
  )
  expect(events.find((e) => e.type === "controls")).toMatchObject({ goals: true })
  expect(await agent.goal?.({ action: "set", objective: "tests pass" })).toBe("/goal tests pass")
  expect(goals()).toEqual([])
  await ended(await run("/goal tests pass"), "completed")
  expect(goals()).toEqual(["active", "complete"])
  expect(events.filter((e) => e.type === "goal").at(-1)).toMatchObject({
    goal: { objective: "tests pass" },
  })
  // The check stays out of the chat, and its result does not end the next turn.
  expect(sent()).toEqual(["/goal tests pass", "/goal"])
  expect(events.some((e) => e.type === "assistant" && /No goal set/.test(e.text))).toBe(false)
  await ended(await run("Hi"), "completed")
  expect(events.at(-2)).toMatchObject({ type: "usage", context: 8 })
  expect(sent()).toHaveLength(3)
  expect(await agent.goal?.({ action: "clear" })).toBeUndefined()
  expect(goals()).toEqual(["active", "complete", null])

  await ended(await run("/goal give up"), "completed")
  expect(goals().slice(3)).toEqual(["active", "paused"])
  expect(await agent.goal?.({ action: "resume" })).toBe("/goal give up")
  const usage = events.filter((e) => e.type === "usage").length
  expect(await agent.goal?.({ action: "clear" })).toBe("/goal clear")
  await ended(await run("/goal clear"), "completed")
  expect(goals().at(-1)).toBeNull()
  expect(events.filter((e) => e.type === "usage")).toHaveLength(usage)
})

test("Claude pauses a goal by interrupting it, and the next message continues it", async ({
  onTestFinished,
}) => {
  const { agent, run, ended, goals } = await goalAgent(onTestFinished, {}, undefined, null)
  const first = await run("/goal wait")
  await vi.waitFor(() => expect(goals()).toEqual(["active"]))
  await agent.goal?.({ action: "pause" })
  await ended(first, "interrupted")
  expect(goals()).toEqual(["active", "paused"])
  const next = await run("Go on")
  expect(goals()).toEqual(["active", "paused", "active"])
  await agent.interrupt(next)
  await ended(next, "interrupted")
  expect(goals().at(-1)).toBe("paused")
})

test("Claude shows the goal of a resumed chat before the first message", async ({
  onTestFinished,
}) => {
  const shown = (chat: Awaited<ReturnType<typeof goalAgent>>, goal: Goal | null) =>
    vi.waitFor(() =>
      expect(chat.events.filter((e) => e.type === "goal").at(-1)).toEqual({ type: "goal", goal }),
    )
  const live = await goalAgent(onTestFinished, { GOAL: "ship (v2) today" }, randomUUID(), null)
  await shown(live, { objective: "ship (v2) today", status: "paused" })
  const met: Goal = { objective: "done", status: "complete" }
  const finished = await goalAgent(onTestFinished, {}, randomUUID(), met)
  await vi.waitFor(() => expect(finished.sent()).toEqual(["/goal"]))
  await finished.ended(await finished.run("Hi"), "completed")
  await shown(finished, met)
  const lost = await goalAgent(onTestFinished, {}, randomUUID(), { ...met, status: "active" })
  await shown(lost, null)
})

test("A slow reply about the goal neither delays a resumed Claude chat nor ends its first turn", async ({
  onTestFinished,
}) => {
  const started = Date.now()
  const { events, run, ended, goals } = await goalAgent(
    onTestFinished,
    { SLOW: "1500", GOAL: "wait" },
    randomUUID(),
    null,
  )
  expect(Date.now() - started).toBeLessThan(1400)
  const turnId = await run("/goal clear")
  await vi.waitFor(() => expect(goals()).toContain("active"), { timeout: 3000 })
  expect(events.some((e) => e.type === "ended")).toBe(false)
  await ended(turnId, "completed")
  expect(goals().at(-1)).toBeNull()
  expect(events.some((e) => e.type === "assistant" && /Goal active/.test(e.text))).toBe(false)
  expect(events.some((e) => e.type === "error")).toBe(false)
})

test("Claude without the goal command offers no goals", async ({ onTestFinished }) => {
  const { agent, events } = await goalAgent(onTestFinished, { NO_GOAL: "1" }, randomUUID(), null)
  expect(events.find((e) => e.type === "controls")).not.toHaveProperty("goals")
  expect(events.some((e) => e.type === "goal")).toBe(false)
  await expect(agent.goal?.({ action: "set", objective: "x" })).rejects.toThrow("unavailable")
})

test("Claude ends the turn with a warning when the goal check gets no reply", async ({
  onTestFinished,
}) => {
  const { events, run, ended, goals } = await goalAgent(
    onTestFinished,
    { SILENT: "1" },
    undefined,
    null,
  )
  await ended(await run("/goal give up"), "completed")
  expect(goals()).toEqual(["active", "paused"])
  expect(events).toContainEqual(
    expect.objectContaining({ type: "error", message: expect.stringContaining("goal") }),
  )
}, 10_000)

test("Claude exiting during the goal check closes the chat instead of leaving it opening", async ({
  onTestFinished,
}) => {
  const { events } = await goalAgent(onTestFinished, { EXIT: "1" }, randomUUID(), null)
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: "closed" })))
})

test("Claude exiting during the check after a goal turn does not end that turn first", async ({
  onTestFinished,
}) => {
  const { events, run } = await goalAgent(onTestFinished, { EXIT: "1" }, undefined, null)
  await run("/goal give up")
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: "closed" })))
  // An ended turn would send the next queued message to the closed process.
  expect(events.some((e) => e.type === "ended")).toBe(false)
})
