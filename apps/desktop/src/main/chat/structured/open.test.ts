import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { openStructured } from "./open"
import type { Event } from "./protocol"

test("a structured ACP session owns its connection until idle and resumes the same conversation", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "structured-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "agent")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
 const assert=require("node:assert/strict")
 assert(!process.stdin.isTTY)
 const send=data=>console.log(JSON.stringify({jsonrpc:"2.0",...data}))
 let active
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id,params,result}=JSON.parse(line)
 const reply=result=>send({id,result})
 if(method==="initialize")reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}})
 else if(method==="session/resume"){assert.equal(params.sessionId,"same");reply({})}
 else if(method==="session/prompt"){
  if(params.prompt[0].text==="first"){
   active=id
   send({id:0,method:"session/request_permission",params:{sessionId:"same",toolCall:{toolCallId:"x",title:"Write"},options:[{optionId:"no",name:"Deny",kind:"reject_once"}]}})
  }else reply({stopReason:"end_turn"})
 }else if(id===0){
  assert.equal(result.outcome.optionId,"no")
  send({id:active,result:{stopReason:"end_turn"}})
 }else throw Error(method)
 })`,
    { mode: 0o700 },
  )
  const events: Event[] = []
  const session = await openStructured(
    "gemini",
    {
      executable,
      cwd,
      env: { PATH: process.env.PATH },
      controls: {},
      auth: "shell",
      resume: "same",
    },
    (event) => events.push(event),
  )
  onTestFinished(() => session.close())
  await session.send({ id: "u", text: "first" }, "queue")
  await session.send({ id: "v", text: "next" }, "queue")
  await expect.poll(() => session.state().prompts.length).toBe(1)
  await expect(session.closeForSwitch()).rejects.toThrow(/idle/)
  const prompt = session.state().prompts[0]
  if (!prompt) throw Error("Missing request")
  await session.answer(prompt.id, { choice: "no" })
  await expect.poll(() => session.state().idle).toBe(true)
  expect(events.filter((e) => e.type === "user").map((e) => e.text)).toEqual(["first", "next"])
  expect(events).toContainEqual({ type: "conversation", id: "same" })
  await session.closeForSwitch()
  expect(session.state().closed).toBe(true)
})

test("a rejected conversation closes the provider before returning the storage error", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "rejected-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const executable = join(cwd, "agent")
  writeFileSync(
    executable,
    `#!/usr/bin/env node
 const fs=require("node:fs")
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id}=JSON.parse(line)
 if(method==="session/close")fs.writeFileSync("closed","")
 const result=method==="initialize"?{protocolVersion:1,agentCapabilities:{sessionCapabilities:{close:{}}}}:{sessionId:"claimed"}
 console.log(JSON.stringify({jsonrpc:"2.0",result,id}))
 })`,
    { mode: 0o700 },
  )
  await expect(
    openStructured(
      "gemini",
      { executable, cwd, env: { PATH: process.env.PATH }, controls: {}, auth: "shell" },
      () => {
        throw Error("Already in use")
      },
    ),
  ).rejects.toThrow("Already in use")
  expect(existsSync(join(cwd, "closed"))).toBe(true)
})
