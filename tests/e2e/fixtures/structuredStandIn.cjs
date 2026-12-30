// ACP stand-in. The renderer must have seen the partial reply before we finish it.
const assert = require("node:assert/strict")
const { appendFileSync, watchFile, unwatchFile } = require("node:fs")
const { createInterface } = require("node:readline")
const [log, gate, command] = process.argv.slice(2)
if (process.stdin.isTTY) {
  const args = process.argv.slice(4)
  const id = args[args.indexOf("--conversation") + 1]
  assert.equal(id, "synthetic-session")
  const { join } = require("node:path")
  const { writeFileSync } = require("node:fs")
  writeFileSync(
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: Supplied by the terminal hook for this test session.
    join(process.env.PI_LAB_HOOK_DIR, "turn.json"),
    JSON.stringify({ hookEventName: "Stop", conversationId: id }),
  )
  appendFileSync(log, `Terminal ${id}\n`)
  process.stdin.resume()
} else {
  assert.equal(command, "acp")
  assert(!process.stdin.isTTY && !process.stdout.isTTY)
  const sessionId = "synthetic-session"
  const send = (body) => console.log(JSON.stringify({ jsonrpc: "2.0", ...body }))
  const reply = (id, result) => send({ id, result })
  const chunk = (text) =>
    send({
      method: "session/update",
      params: {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      },
    })
  let mode = "default"
  let resumed = false
  let reactionServer
  let pending
  createInterface({ input: process.stdin }).on("line", async (line) => {
    const { method, id, params, result } = JSON.parse(line)
    if (method === "initialize")
      return reply(id, {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      })
    if (method === "session/resume") {
      assert.equal(params.sessionId, sessionId)
      resumed = true
    }
    if (method === "session/new" || method === "session/resume") {
      reactionServer = params.mcpServers.find((s) => s.name === "pi_lab_reactions")
      reply(id, {
        sessionId,
        models: {
          availableModels: [
            { modelId: "gemini-4.1-pro" },
            { modelId: "gemini-4.3-pro" },
            { modelId: "gemini-4.3-neon-low", name: "Gemini Neon (Low)" },
            { modelId: "gemini-4.3-neon-high", name: "Gemini Neon (High)" },
          ],
        },
        modes: {
          currentModeId: mode,
          availableModes: [
            { id: "default", name: "Default" },
            { id: "auto", name: "Auto" },
            { id: "plan", name: "Plan" },
          ],
        },
      })
      return send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: [{ name: "goal", description: "Work until a goal is met" }],
          },
        },
      })
    }
    if (method === "session/cancel") {
      unwatchFile(gate)
      reply(pending, { stopReason: "cancelled" })
      pending = undefined
      return
    }
    if (method === "session/set_mode") {
      mode = params.modeId
      return reply(id, {})
    }
    if (method === "session/set_model") return reply(id, {})
    if (method === "session/prompt") {
      assert.equal(params.sessionId, sessionId)
      if (params.prompt[0].text.startsWith("/goal ")) {
        // agy runs a goal as one long turn, and marks a met goal in its last reply.
        assert.equal(mode, "default")
        assert.equal(pending, undefined)
        appendFileSync(log, `${params.prompt[0].text}\n`)
        pending = id
        watchFile(gate, { interval: 30 }, (stat) => {
          if (!stat.size) return
          unwatchFile(gate)
          chunk("All tests pass.\n\n<!-- GOAL_COMPLETE -->")
          reply(pending, { stopReason: "end_turn" })
          pending = undefined
        })
        return
      }
      assert.equal(mode, "plan")
      const text = params.prompt[0].text.startsWith("PI Lab restarted during")
        ? "Resume"
        : params.prompt[0].text
      appendFileSync(log, `${text}\n`)
      if (text === "Plot") {
        chunk("![A plot](results/my%20plot.png)")
        return reply(id, { stopReason: "end_turn" })
      }
      if (text === "Steer now" || text === "Steer by click" || text === "Steer again") {
        assert.notEqual(pending, undefined)
        return reply(id, { stopReason: "end_turn" })
      }
      if (text === "🐙") {
        assert.notEqual(pending, undefined)
        watchFile(gate, { interval: 30 }, (stat) => {
          if (!stat.size) return
          unwatchFile(gate)
          reply(id, { stopReason: "end_turn" })
          reply(pending, { stopReason: "end_turn" })
          pending = undefined
        })
        return
      }
      assert.equal(pending, undefined)
      if (text === "👀") {
        pending = id
        return chunk("Received")
      }
      if (text === "Ask" || text === "React") {
        if (text === "React") {
          assert(reactionServer)
          const response = await fetch(reactionServer.url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
              ...Object.fromEntries(reactionServer.headers.map(({ name, value }) => [name, value])),
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: "react", arguments: { emoji: "🚀" } },
            }),
          })
          assert(response.ok)
        }
        chunk("Is the plot ready?")
        return reply(id, { stopReason: "end_turn" })
      }
      if (text === "Second") {
        chunk("Queued reply")
        send({
          method: "session/update",
          params: {
            sessionId,
            update: { sessionUpdate: "usage_update", used: 30540, size: 1000000 },
          },
        })
        return reply(id, { stopReason: "end_turn" })
      }
      assert.equal(text, resumed ? "Resume" : "First")
      pending = id
      const ask = () => {
        if (!resumed) chunk(" notes")
        send({
          id: 0,
          method: "session/request_permission",
          params: {
            sessionId,
            toolCall: { toolCallId: "read", title: resumed ? "Read notes again?" : "Read notes?" },
            options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
          },
        })
      }
      if (resumed) ask()
      else {
        watchFile(gate, { interval: 30 }, (stat) => {
          if (!stat.size) return
          unwatchFile(gate)
          ask()
        })
        chunk("Reading")
      }
      return
    }
    assert.equal(id, 0)
    assert.deepEqual(result, { outcome: { outcome: "selected", optionId: "once" } })
    chunk("Allowed")
    reply(pending, { stopReason: "end_turn" })
    pending = undefined
  })
}
