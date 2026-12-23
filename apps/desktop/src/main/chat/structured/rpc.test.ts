import { expect, test, vi } from "vitest"
import { Rpc } from "./rpc"

test("stdio correlates interleaved agent requests with id zero and fails pending calls on exit", async () => {
  const program = `
const lines=require("node:readline").createInterface({input:process.stdin})
lines.on("line",line=>{
const data=JSON.parse(line)
if(data.method==="ask") console.log(JSON.stringify({method:"permission",id:0,params:{}}))
else if(data.id===0) console.log(JSON.stringify({id:1,result:data.result}))
else process.exit(1)
})`
  const rpc = new Rpc(
    { executable: process.execPath, env: {}, cwd: process.cwd(), controls: {}, auth: "shell" },
    ["-e", program],
    true,
    (_method, _params, id) => {
      if (id !== undefined) rpc.respond(id, { ok: true })
    },
    () => {},
  )
  await expect(rpc.request("ask", {})).resolves.toEqual({ ok: true })
  await expect(rpc.request("exit", {})).rejects.toThrow(/exit/)
  await rpc.close()
})

test("a stalled CLI handshake times out without blocking server startup", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers()
  const rpc = new Rpc(
    { executable: process.execPath, cwd: process.cwd(), env: {}, controls: {}, auth: "shell" },
    ["-e", "process.stdin.resume()"],
    false,
    () => {},
    () => {},
  )
  onTestFinished(async () => {
    vi.useRealTimers()
    await rpc.close()
  })
  let failure = ""
  const pending = rpc.request("initialize", {}).catch((error) => {
    failure = error.message
  })
  await vi.advanceTimersByTimeAsync(30001)
  expect(failure).toMatch(/initialize timed out/)
  await pending
})
