// node piStandIn.cjs <pi|omp> [CLI arguments]. Synthetic key, no model calls.
const { randomUUID } = require("node:crypto")
const { appendFileSync, existsSync, mkdirSync } = require("node:fs")
const { join } = require("node:path")
const { createInterface } = require("node:readline")
const { pathToFileURL } = require("node:url")

const [agent, ...args] = process.argv.slice(2)
const sessionId = args[args.indexOf("--session-id") + 1]

/** Load the same provider and status extensions PI Lab passes to each CLI. */
async function launch() {
  const callbacks = new Map()
  const extensionApi = {
    on: (type, fn) => callbacks.set(type, fn),
    registerTool: (tool) => {
      if (tool.name !== "pi_lab_react" || typeof tool.execute !== "function")
        throw Error("Unexpected Pi tool")
    },
    registerProvider: (name, config) => {
      const key = process.env[config.apiKey.replace(/^\$/, "")]
      if (key !== "synthetic-key" || args.join(" ").includes(key))
        throw Error("Unexpected provider key handling")
      if (!config.baseUrl?.startsWith("http://127.0.0.1:")) throw Error("Unexpected provider URL")
      if (name !== "pi-lab" || config.models[0].id !== "fixture")
        throw Error("Unexpected provider model")
      extensionApi.model = { provider: name, id: config.models[0].id }
    },
  }
  for (const [i, arg] of args.entries()) {
    if (arg !== "--extension") continue
    const extension = await import(pathToFileURL(args[i + 1]).href)
    extension.default(extensionApi)
  }
  if (!extensionApi.model || args[args.indexOf("--model") + 1] !== "pi-lab/fixture")
    throw Error("Missing provider or selected model")
  if (args.includes("rpc")) rpc(extensionApi.model)
  else await terminal(callbacks)
}

/** A successful text turn over the two CLIs' newline-delimited RPC. */
function rpc(model) {
  const replies = {
    get_state: { sessionId, model, thinkingLevel: "low" },
    get_available_models: { models: [model] },
    get_available_thinking_levels: { levels: ["low", "high"] },
  }
  const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)
  createInterface({ input: process.stdin }).on("line", (line) => {
    const { type, id, message } = JSON.parse(line)
    emit({ type: "response", command: type, id, success: true, data: replies[type] })
    if (type !== "prompt") return
    emit({ type: "message_start", message: { role: "assistant" } })
    emit({ type: "message_end", message: assistant(message) })
    emit(
      agent === "pi"
        ? { type: "agent_settled" }
        : { type: "prompt_result", id, status: "completed", sessionSettled: true },
    )
  })
}

function assistant(text) {
  return {
    role: "assistant",
    content: [{ type: "text", text: `Echo: ${text}` }],
    stopReason: "stop",
  }
}

/** Run the generated extension against a stand-in session and a real JSONL file. */
async function terminal(callbacks) {
  if (!args.includes("--session-id") || !/^[0-9a-f-]{36}$/.test(sessionId))
    throw Error("Missing session id")
  const dir = join(
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: E2E stand-in with a private session directory
    process.env.PI_CODING_AGENT_DIR,
    "sessions",
    `--${process.cwd().slice(1).replaceAll("/", "-")}--`,
  )
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`)
  const resumed = existsSync(file)
  const write = (entry) =>
    appendFileSync(file, `${JSON.stringify({ ...entry, timestamp: new Date().toISOString() })}\n`)
  if (!resumed) write({ type: "session", id: sessionId, version: 3, cwd: process.cwd() })
  const context = { sessionManager: { getSessionFile: () => file, getSessionId: () => sessionId } }
  const fire = (type, event) => callbacks.get(type)({ type, ...event }, context)
  await fire("session_start", { reason: "startup" })
  const task = args.at(-1).includes("Compare samples")
  const title = `${agent} ${task ? "task" : resumed ? "resumed" : "ready"}`
  let input = ""
  function draw() {
    const line = "─".repeat(40)
    const editor = agent === "pi" ? `${line}\r\n${input}\r\n${line}` : `╰─ ${input}`
    process.stdout.write(`\x1b[2J\x1b[H${title}\r\n${editor}`)
  }
  process.stdin.setRawMode(true)
  process.stdin.setEncoding("utf8")
  process.stdout.write("\x1b[?2004h")
  draw()
  process.stdin.on("data", async (data) => {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal bracketed paste markers and focus events
    const text = data.replace(/\u001b\[20[01]~|\u001b\[[IO]/g, "")
    for (const char of text) {
      if (char === "\r" && input) {
        if (input === "quit") process.exit(0)
        const messages = [
          { role: "user", content: [{ type: "text", text: input }] },
          assistant(input),
        ]
        input = ""
        await fire("agent_start", {})
        for (const message of messages) write({ type: "message", id: randomUUID(), message })
        await fire("agent_end", { messages })
      } else if (char >= " ") input += char
    }
    draw()
  })
}

if (args.includes("--version")) console.log(agent === "pi" ? "1.12.0" : "19.8.14")
else if (args.includes("--list-models"))
  console.log("provider model context max-out thinking images\nfixture synthetic 65.5K 4K no no")
else if (args[0] === "models")
  console.log(JSON.stringify({ models: [{ selector: "fixture/synthetic" }] }))
else if (args.includes("--extension")) launch()
else process.exitCode = 1
