const { appendFileSync, existsSync, readFileSync } = require("node:fs")
const { join } = require("node:path")
const { createInterface } = require("node:readline")
const root = process.argv[2]
const log = join(root, "args")
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params: p, result, error } = JSON.parse(line)
  if (method === undefined) {
    appendFileSync(log, `answer ${id} ${error ? "rejected" : result.decision}\n`)
    return
  }
  const reply = (result) => console.log(JSON.stringify({ id, result }))
  const state = method === "thread/read" ? readFileSync(join(root, "state"), "utf8") : ""
  if (method === "initialized") return
  if (method === "account/read") return reply({ account: { type: "chatgpt" } })
  if (method === "thread/start")
    return reply({
      thread: { id: "root", sessionId: "tree" },
      model: "demo",
      modelProvider: "openai",
    })
  const usage = join(root, "usage.json")
  if (method === "account/rateLimits/read" && existsSync(usage)) {
    const { rateLimits, tokenUsage } = JSON.parse(readFileSync(usage, "utf8"))
    console.log(
      JSON.stringify({
        method: "thread/tokenUsage/updated",
        params: { threadId: "root", tokenUsage },
      }),
    )
    return reply({ rateLimits })
  }
  if (method === "model/list") return reply({ data: [] })
  if (method === "thread/loaded/list") return reply({ data: ["root", "blue"] })
  if (method === "thread/read")
    return reply({
      thread: {
        id: p.threadId,
        parentThreadId: state === "wrong" ? "other" : "root",
        sessionId: state === "foreign" ? "other" : "tree",
        canAcceptDirectInput:
          state === "missing" ? undefined : state === "null" ? null : state !== "false",
        status: { type: state === "active" ? "active" : "idle" },
      },
    })
  if (method === "thread/turns/list") return reply({ data: [{ id: "live", status: "inProgress" }] })
  if (method === "turn/start" || method === "turn/steer") {
    const text = p.input[0].text
    appendFileSync(log, `${[method, p.threadId, p.expectedTurnId, text].join(" ")}\n`)
    appendFileSync(
      join(root, "reply"),
      `${JSON.stringify({
        type: "event_msg",
        payload: { type: "agent_message", message: `Echo: ${text}` },
      })}\n`,
    )
    if (text === "ask") {
      for (const threadId of ["red", "blue"]) {
        console.log(
          JSON.stringify({
            id: threadId,
            method: "item/commandExecution/requestApproval",
            params: { threadId, command: `inspect ${threadId}` },
          }),
        )
      }
    }
    return reply({ turn: { id: "accepted" }, turnId: "live" })
  }
  reply({})
})
