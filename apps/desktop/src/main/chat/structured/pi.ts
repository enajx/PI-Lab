import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { buildLaunchArgv, getAgent } from "@pi-lab/shared"
import { reactionDescription } from "../../../shared/chatReactions"
import { asRecord, asString, jsonObject } from "../events"
import { handshake } from "./handshake"
import type { Adapter, Answer, Controls, Emit, Launch, Prompt } from "./protocol"
import { openReactionServer } from "./reactionServer"

type Fields = Record<string, unknown>
type Pending = { resolve: (data: Fields) => void; reject: (error: Error) => void }

/** Both CLIs load session extensions from disk. Keep credentials out of the extension and argv. */
const reactionExtension = `
export default function(pi) {
  const url = process.env.PI_LAB_REACTION_URL
  const token = process.env.PI_LAB_REACTION_TOKEN
  pi.registerTool({
    name: "pi_lab_react",
    label: "React",
    description: ${JSON.stringify(reactionDescription)},
    parameters: pi.arktype ? pi.arktype({emoji: "string"}) : {
      type: "object", properties: {emoji: {type: "string"}}, required: ["emoji"], additionalProperties: false,
    },
    async execute(id, {emoji}, signal) {
      const response = await fetch(url, {
        method: "POST",
        signal,
        headers: {Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json, text/event-stream"},
        body: JSON.stringify({jsonrpc:"2.0", id, method:"tools/call", params:{name:"react", arguments:{emoji}}})
      })
      const {result,error} = await response.json()
      if (!response.ok || !result || result.isError)
        throw Error(error?.message || result?.content?.[0]?.text || "Unable to react to the message")
      return {content: result.content, details: {}}
    },
  })
}
`

/** Both Pi variants use string request ids with success/data replies, not JSON-RPC. */
function connect(launch: Launch, args: string[], receive: (event: Fields) => void, emit: Emit) {
  const child = spawn(launch.executable, args, { cwd: launch.cwd, env: launch.env, stdio: "pipe" })
  const pending = new Map<string, Pending>()
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()))
  let failure: Error | undefined
  let closing = false
  function fail(error: Error): void {
    if (failure) return
    failure = error
    for (const request of pending.values()) request.reject(error)
    pending.clear()
    if (!closing) {
      child.kill()
      emit({ type: "closed", message: error.message })
    }
  }
  child.stderr.resume()
  child.once("error", fail)
  child.stdin.once("error", fail)
  child.stdout.once("error", fail)
  child.once("close", (code, signal) => fail(Error(`Agent exited: ${signal ?? code}`)))
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
    if (failure || closing || !line.trim()) return
    const frame = jsonObject(line)
    if (!frame) return fail(Error("Invalid Pi RPC frame"))
    if (frame.type !== "response") return receive(frame)
    const id = asString(frame.id)
    if (!id) return
    const request = pending.get(id)
    if (!request) {
      if (frame.success === false) emit({ type: "error", message: String(frame.error) })
      return
    }
    pending.delete(id)
    if (frame.success === true) request.resolve(asRecord(frame.data) ?? {})
    else request.reject(Error(asString(frame.error) ?? "Pi command failed"))
  })

  function send(frame: Fields): void {
    if (failure) throw failure
    child.stdin.write(`${JSON.stringify(frame)}\n`)
  }
  function request(type: string, params?: Fields, requestId?: string): Promise<Fields> {
    const id = requestId ?? randomUUID()
    const reply = new Promise<Fields>((resolve, reject) => {
      send({ id, type, ...params })
      pending.set(id, { resolve, reject })
    })
    // A prompt hook can wait for an extension dialog before acknowledging the command.
    return type === "prompt" || type === "steer"
      ? reply
      : handshake(type, reply).finally(() => pending.delete(id))
  }
  async function close(): Promise<void> {
    closing = true
    child.stdin.end()
    const kill = setTimeout(() => child.kill("SIGKILL"), 2000)
    await exited
    clearTimeout(kill)
  }
  return { request, send, close }
}

/** Keep only the choices needed to validate the user's response to an extension. */
function dialog(frame: Fields, id: string): Prompt | null {
  const title = asString(frame.title) ?? "Question"
  const base = { type: "prompt" as const, title, id, detail: asString(frame.message) }
  switch (frame.method) {
    case "confirm":
      return {
        ...base,
        kind: "permission",
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
      }
    case "select":
      return {
        ...base,
        kind: frame.approval ? "permission" : "question",
        options: Array.isArray(frame.options)
          ? frame.options.map((label, index) => ({ id: String(index), label: String(label) }))
          : [],
      }
    case "input":
    case "editor":
      return {
        ...base,
        kind: "question",
        detail: asString(frame.prefill),
        options: [{ id: "cancel", label: "Cancel" }],
        questions: [
          {
            id: "reply",
            text: asString(frame.placeholder) ?? "Your answer",
            options: [],
            secret: frame.secret === true,
          },
        ],
      }
    default:
      return null
  }
}

function reply(prompt: Prompt, answer: Answer): Fields {
  if (prompt.questions) {
    if (answer.choice === "cancel") return { cancelled: true }
    const value = answer.answers?.reply?.[0]
    if (value === undefined) throw Error("Enter an answer.")
    return { value }
  }
  const selected = prompt.options.find((option) => option.id === answer.choice)
  if (!selected) throw Error("Choose an option.")
  return selected.id === "yes" || selected.id === "no"
    ? { confirmed: selected.id === "yes" }
    : { value: selected.label }
}

/** Pi streams deltas. Oh My Pi can include snapshots with the same deltas. */
function transcript(emit: Emit) {
  let messageId = randomUUID()
  let blocks = new Map<number, string>()
  function block(type: "assistant" | "thinking", index: number, text: string): void {
    if (!text || blocks.get(index) === text) return
    blocks.set(index, text)
    emit({ type, text, id: `${messageId}:${index}`, at: Date.now() })
  }
  return (frame: Fields, limit: number | undefined): void => {
    const message = asRecord(frame.message)
    const at = Date.now()
    if (frame.type === "message_start" && message?.role === "assistant") {
      messageId = randomUUID()
      blocks = new Map()
    } else if (frame.type === "message_update") {
      const update = asRecord(frame.assistantMessageEvent)
      if (!update || typeof update.contentIndex !== "number") return
      const index = update.contentIndex
      if (update.type === "text_delta" || update.type === "thinking_delta") {
        block(
          update.type === "text_delta" ? "assistant" : "thinking",
          index,
          (blocks.get(index) ?? "") + String(update.delta),
        )
      }
    } else if (frame.type === "message_end" && message?.role === "assistant") {
      if (Array.isArray(message.content))
        message.content.forEach((value, index) => {
          const part = asRecord(value)
          if (part?.type === "text") block("assistant", index, asString(part.text) ?? "")
          if (part?.type === "thinking") block("thinking", index, asString(part.thinking) ?? "")
        })
      const usage = asRecord(message.usage)
      if (typeof usage?.input === "number" && typeof usage.output === "number") {
        const context = typeof usage.totalTokens === "number" ? usage.totalTokens : undefined
        emit({ type: "usage", input: usage.input, output: usage.output, context, limit })
      }
    } else if (frame.type === "tool_execution_start") {
      emit({
        type: "tool-call",
        id: String(frame.toolCallId),
        name: String(frame.toolName),
        input: frame.args,
        at,
      })
    } else if (frame.type === "tool_execution_end") {
      const content = asRecord(frame.result)?.content
      const text = Array.isArray(content)
        ? content
            .map((part) => asString(asRecord(part)?.text))
            .filter(Boolean)
            .join("\n")
        : (asString(frame.result) ?? "")
      emit({
        type: "tool-result",
        id: String(frame.toolCallId),
        text,
        failed: frame.isError === true,
        at,
      })
    } else if (frame.type === "auto_compaction_end" && !frame.aborted && frame.result) {
      emit({ type: "compact", id: randomUUID(), at })
    }
  }
}

interface Turn {
  id: string
  aborted?: boolean
  error?: string
  settling?: boolean
}

/** Start a single CLI process for the lifetime of this chat, including steering and approvals. */
async function open(launch: Launch, emit: Emit, omp: boolean): Promise<Adapter> {
  const sessionId = launch.resume ?? randomUUID()
  const agent = getAgent(omp ? "omp" : "pi")
  if (!agent) throw Error("Missing Pi catalog entry")
  const custom = launch.auth === "other-provider"
  const { model, mode, permission } = launch.controls
  const flags = buildLaunchArgv(agent, {
    authMethod: custom ? "other-provider" : "subscription",
    permissionMode: permission,
    model,
    effort: mode,
    conversation: { id: sessionId, resume: !!launch.resume },
  })
  const args = [...(launch.authArgs ?? []), "--mode", "rpc", ...flags.slice(1)]
  const dialogs = new Map<string, Prompt>()
  const record = transcript(emit)
  let turn: Turn | undefined
  let contextLimit: number | undefined
  // Recovery can restore a picker override after reading the current provider defaults.
  if (custom && !model) throw Error("Choose a provider model before starting Pi.")
  const env = { ...launch.env }
  if (custom) env.PI_LAB_PROVIDER_MODEL = model
  const reactions = launch.react && (await openReactionServer(launch.react))
  let directory: string | undefined
  function cleanup(): void {
    reactions?.close()
    if (directory) {
      rmSync(directory, { force: true, recursive: true })
      directory = undefined
    }
  }
  function startProcess(): ReturnType<typeof connect> {
    let started = false
    try {
      if (reactions) {
        directory = mkdtempSync(join(tmpdir(), "pi-lab-react-"))
        const path = join(directory, "react.mjs")
        writeFileSync(path, reactionExtension, { mode: 0o600, flag: "wx" })
        args.push("--extension", path)
        env.PI_LAB_REACTION_URL = reactions.url
        env.PI_LAB_REACTION_TOKEN = reactions.token
      }
      const connection = connect({ ...launch, env }, args, receive, (event) => {
        if (event.type === "closed") cleanup()
        emit(event)
      })
      started = true
      return connection
    } finally {
      if (!started) cleanup()
    }
  }
  const rpc = startProcess()
  function resolve(id: string): void {
    if (dialogs.delete(id)) emit({ type: "resolved", id })
  }
  function finish(): void {
    if (!turn) return
    const { id: turnId, aborted, error } = turn
    turn = undefined
    for (const id of dialogs.keys()) resolve(id)
    if (error && !aborted) emit({ type: "ended", turnId, reason: "failed", error })
    else emit({ type: "ended", turnId, reason: aborted ? "interrupted" : "completed" })
  }
  function receive(frame: Fields): void {
    if (
      reactions &&
      frame.toolName === "pi_lab_react" &&
      (frame.type === "tool_execution_start" || frame.type === "tool_execution_end")
    ) {
      if (frame.isError) emit({ type: "error", message: "Could not react to the message." })
      return
    }
    if (frame.type === "extension_ui_request" && typeof frame.id === "string") {
      if (frame.method === "cancel") {
        resolve(String(frame.targetId))
        return
      }
      if (frame.method === "form") {
        rpc.send({ type: "extension_ui_response", id: frame.id, cancelled: true })
        emit({ type: "error", message: "Open Terminal to answer HTML forms." })
        return
      }
      if (frame.method === "notify" && frame.notifyType === "error")
        emit({ type: "error", message: String(frame.message) })
      const prompt = dialog(frame, frame.id)
      if (prompt) {
        dialogs.set(frame.id, prompt)
        emit(prompt)
      }
      return
    }
    record(frame, contextLimit)
    if (!turn) return
    const message = asRecord(frame.message)
    if (frame.type === "agent_start") emit({ type: "started", turnId: turn.id })
    if (frame.type === "message_end" && message?.role === "assistant") {
      turn.error =
        message.stopReason === "error"
          ? (asString(message.errorMessage) ?? "Model request failed")
          : undefined
      turn.aborted = message.stopReason === "aborted"
    }
    // An agent_end can be followed by automatic retries or outstanding background work.
    if (!omp && frame.type === "agent_settled") {
      if (frame.aborted) turn.aborted = true
      finish()
    } else if (omp && frame.type === "prompt_result" && frame.id === turn.id) {
      if (frame.status === "error")
        turn.error = asString(asRecord(frame.error)?.message) ?? turn.error ?? "Prompt failed"
      if (frame.status === "aborted") turn.aborted = true
      if (frame.sessionSettled) finish()
      else turn.settling = true
    } else if (omp && frame.type === "session_settled" && turn.settling) finish()
  }

  async function refresh(): Promise<void> {
    const state = await rpc.request("get_state")
    if (state.sessionId !== sessionId) throw Error("Pi returned a different session id")
    if (launch.expectHistory && state.messageCount === 0)
      throw Error(
        "The original chat history is missing from the CLI. Open Past sessions to continue from a saved copy.",
      )
    const selected = asRecord(state.model)
    if (custom && (selected?.provider !== "pi-lab" || selected.id !== model))
      throw Error("Pi did not select the configured provider and model.")
    contextLimit = typeof selected?.contextWindow === "number" ? selected.contextWindow : undefined
    const current: Controls = { permission, mode: asString(state.thinkingLevel) ?? undefined }
    if (selected) current.model = custom ? model : `${selected.provider}/${selected.id}`
    const { levels } = await rpc.request("get_available_thinking_levels")
    const { models } = custom ? { models: [] } : await rpc.request("get_available_models")
    emit({
      type: "controls",
      current,
      modes: Array.isArray(levels) ? levels.map((id) => ({ id, label: id })) : [],
      models: Array.isArray(models)
        ? models.map((m) => ({
            id: `${m.provider}/${m.id}`,
            label: `${m.provider}/${m.name ?? m.id}`,
          }))
        : [],
    })
  }
  try {
    await refresh()
    emit({ type: "conversation", id: sessionId })
  } catch (error) {
    cleanup()
    await rpc.close()
    throw error
  }
  return {
    async start(message) {
      const id = randomUUID()
      turn = { id }
      const response = await rpc.request("prompt", { message: message.text }, id)
      if (response.disposition === "handled" || response.agentInvoked === false) finish()
      return id
    },
    async steer(_turnId, message) {
      await rpc.request("steer", { message: message.text })
    },
    async interrupt() {
      await rpc.request("abort")
    },
    async answer(id, answer) {
      const prompt = dialogs.get(id)
      if (!prompt) throw Error("Question no longer open")
      rpc.send({ type: "extension_ui_response", id, ...reply(prompt, answer) })
      dialogs.delete(id)
    },
    async configure(controls) {
      if (controls.permission && controls.permission !== permission)
        throw Error("Restart to change permissions.")
      if (controls.model) {
        const index = controls.model.indexOf("/")
        if (index < 1 || custom) throw Error("Choose a model from this agent.")
        await rpc.request("set_model", {
          provider: controls.model.slice(0, index),
          modelId: controls.model.slice(index + 1),
        })
      }
      if (controls.mode) await rpc.request("set_thinking_level", { level: controls.mode })
      await refresh()
    },
    close() {
      cleanup()
      return rpc.close()
    },
  }
}

/** Open Pi in its native RPC mode. */
export function openPi(launch: Launch, emit: Emit): Promise<Adapter> {
  return open(launch, emit, false)
}

/** Open Oh My Pi in its native RPC mode. */
export function openOmp(launch: Launch, emit: Emit): Promise<Adapter> {
  return open(launch, emit, true)
}
