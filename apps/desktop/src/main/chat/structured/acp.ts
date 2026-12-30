import { randomUUID } from "node:crypto"
import { asRecord, asString } from "../events"
import type {
  Adapter,
  Answer,
  Choice,
  Controls,
  Emit,
  Goal,
  Launch,
  Message,
  Prompt,
  Question,
} from "./protocol"
import { openReactionServer } from "./reactionServer"
import { Rpc } from "./rpc"
import { goalMessage, goalObjective } from "./textGoal"

type Fields = Record<string, unknown>
type Pending = { prompt: Prompt; requestId: string | number; schema?: Fields }

/** Extract object entries from protocol lists, including grouped model options. */
function records(value: unknown): Fields[] {
  return Array.isArray(value) ? value.map(asRecord).filter((item) => item !== null) : []
}
function choices(value: unknown): Choice[] {
  return records(value).flatMap((item): Choice[] => {
    if (Array.isArray(item.options)) return choices(item.options)
    const id = asString(item.optionId ?? item.modelId ?? item.id ?? item.value ?? item.const)
    return id === null
      ? []
      : [
          {
            id,
            label: asString(item.name ?? item.title) ?? id,
            description: asString(item.description) ?? undefined,
          },
        ]
  })
}

/** Keep raw output when the agent also sends a shortened presentation. */
function toolText(update: Fields): string {
  if (update.rawOutput != null)
    return asString(update.rawOutput) ?? JSON.stringify(update.rawOutput)
  return records(update.content)
    .map((block) => asString(asRecord(block.content)?.text) ?? JSON.stringify(block))
    .join("\n")
}

/** Turn ACP form properties into fields for the shared question card. */
function questions(schema: Fields): Question[] {
  return Object.entries(asRecord(schema.properties) ?? {}).map(([id, property]) => {
    const field = asRecord(property) ?? {}
    const multiple = field.type === "array"
    const spec = asRecord(field.items) ?? field
    const values = spec.type === "boolean" ? ["true", "false"] : spec.enum
    const options = Array.isArray(values)
      ? values.map((value) => ({ id: String(value), label: String(value) }))
      : choices(spec.oneOf ?? spec.anyOf)
    return {
      id,
      freeText: options.length === 0,
      text: asString(field.title ?? field.description) ?? id,
      multiple,
      options,
    }
  })
}

/** Answer only the fields requested, preserving primitive types on the wire. */
function response({ prompt, schema }: Pending, answer: Answer): Fields {
  if (!schema) {
    if (!prompt.options.some((o) => o.id === answer.choice))
      throw Error("Choose an offered permission option")
    return { outcome: { outcome: "selected", optionId: answer.choice } }
  }
  if (answer.choice === "decline") return { action: "decline" }
  const content: Fields = Object.create(null)
  for (const q of prompt.questions ?? []) {
    const values = answer.answers?.[q.id] ?? []
    if (!values.length) {
      if (Array.isArray(schema.required) && schema.required.includes(q.id))
        throw Error(`Missing answer for ${q.text}`)
      continue
    }
    if (q.options.length && values.some((v) => !q.options.some((o) => o.id === v)))
      throw Error(`Unexpected choice for ${q.text}`)
    const type = asRecord(asRecord(schema.properties)?.[q.id])?.type
    const first = values[0]
    if (type === "integer" || type === "number") {
      const n = Number(first)
      if (!first?.trim() || !Number.isFinite(n) || (type === "integer" && !Number.isInteger(n)))
        throw Error("Invalid number")
      content[q.id] = n
    } else content[q.id] = q.multiple ? values : type === "boolean" ? first === "true" : first
  }
  return { action: "accept", content }
}

const commandList = "available_commands_update"
/** agy ends a finished or cleared goal with a hidden comment, which the chat would show as text. */
const goalMarker = /\s*<!--\s*GOAL_(\w*)\s*(?:-->|$)/g

/** ACP keeps session/prompt open for the whole turn. agy also accepts concurrent steering prompts. */
export async function openAcp(
  launch: Launch,
  args: string[],
  emit: Emit,
  options: { steer: boolean; authMethod?: string },
): Promise<Adapter> {
  let sessionId = launch.resume
  let turn: string | undefined
  let steering = 0
  let deferred: Fields | undefined
  let block: { type: "assistant" | "thinking"; text: string; id: string; at: number } | undefined
  const pending = new Map<string, Pending>()
  const output = new Map<string, string>()
  const reactionCalls = new Set<string>()
  const current: Controls = {}
  const lists: { modes?: Choice[]; models?: Choice[]; goals?: true } = {}
  let goal: Goal | null = null
  let goalResult: string | undefined
  let clearing = false
  let opened = false
  const configIds = new Map<string, string>()
  const usage: { input: number; output: number; context?: number; limit?: number } = {
    input: 0,
    output: 0,
  }

  /** Read both legacy ACP modes and newer select configuration options. */
  function controls(data: Fields): void {
    const modes = asRecord(data.modes)
    const models = asRecord(data.models)
    if (modes) {
      lists.modes = choices(modes.availableModes)
      current.mode = asString(modes.currentModeId) ?? undefined
    }
    if (models) {
      lists.models = choices(models.availableModels)
      current.model = asString(models.currentModelId) ?? undefined
    }
    if (typeof data.currentModeId === "string") current.mode = data.currentModeId
    for (const config of records(data.configOptions)) {
      const field = config.category ?? config.id
      if ((field === "mode" || field === "model") && typeof config.id === "string") {
        configIds.set(field, config.id)
        lists[field === "mode" ? "modes" : "models"] = choices(config.options)
        current[field] = asString(config.currentValue) ?? undefined
      }
    }
    emit({ type: "controls", current: { ...current }, ...lists })
  }

  function publishGoal(next: Goal | null): void {
    goal = next
    emit({ type: "goal", goal })
  }

  /** A goal can also be typed as a message. Any other message continues a paused goal. */
  function followGoal(text: string): void {
    const objective = lists.goals ? goalObjective(text) : null
    if (objective) publishGoal({ objective, status: "active" })
    else if (goal?.status === "paused" && text.trim() !== "/goal clear")
      publishGoal({ ...goal, status: "active" })
  }

  function update(data: Fields): void {
    const kind = data.sessionUpdate
    const at = Date.now()
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      const type = kind === "agent_message_chunk" ? "assistant" : "thinking"
      const text = asString(asRecord(data.content)?.text)
      if (!text) return
      if (!block || block.type !== type) block = { id: randomUUID(), type, text: "", at }
      block.text += text
      for (const [, result] of block.text.matchAll(goalMarker)) goalResult = result
      emit({ ...block, text: block.text.replace(goalMarker, "") })
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      block = undefined
      const id = asString(data.toolCallId)
      if (!id) return
      // agy lazily loads MCP tools. Match its structured identity; permissions still use receive().
      const input = asRecord(data.rawInput)
      if (
        reactions &&
        data.name === "call_mcp_tool" &&
        input?.ServerName === "pi_lab_reactions" &&
        input.ToolName === "react"
      )
        reactionCalls.add(id)
      if (reactionCalls.has(id)) {
        if (data.status === "failed")
          emit({ type: "error", message: toolText(data) || "Could not react to the message." })
        if (data.status === "completed" || data.status === "failed") reactionCalls.delete(id)
        return
      }
      if (kind === "tool_call" || data.rawInput != null)
        emit({
          type: "tool-call",
          id,
          name: asString(data.title ?? data.kind) ?? "Tool",
          input: data.rawInput ?? {},
          at,
        })
      if (data.rawOutput != null || data.content != null) output.set(id, toolText(data))
      if (data.status === "completed" || data.status === "failed") {
        emit({
          type: "tool-result",
          id,
          text: output.get(id) ?? "",
          failed: data.status === "failed",
          at,
        })
        output.delete(id)
      }
    } else if (kind === "plan") {
      block = undefined
      emit({
        type: "thinking",
        id: `plan:${turn ?? sessionId}`,
        at,
        text: records(data.entries)
          .map((row) => `${row.status}: ${row.content}`)
          .join("\n"),
      })
    } else if (
      kind === "usage_update" &&
      typeof data.used === "number" &&
      typeof data.size === "number"
    ) {
      usage.context = data.used
      usage.limit = data.size
      emit({ type: "usage", ...usage })
    } else if (
      kind === "compaction_update" &&
      data.status === "completed" &&
      typeof data.compactionId === "string"
    ) {
      block = undefined
      emit({ type: "compact", id: data.compactionId, at })
    } else if (
      kind === commandList &&
      records(data.availableCommands).some((command) => command.name === "goal")
    ) {
      lists.goals = true
      if (opened) controls({})
    } else if (kind === "current_mode_update" || kind === "config_option_update") controls(data)
  }

  function receive(method: string, params: Fields, requestId: string | number | undefined): void {
    if (requestId === undefined) {
      if (method !== "session/update") return
      const data = asRecord(params.update) ?? {}
      // The command list can arrive together with the reply that brings the session id.
      if (params.sessionId === sessionId || (!opened && data.sessionUpdate === commandList))
        update(data)
      return
    }
    if (params.sessionId !== sessionId) {
      rpc.reject(requestId, "Unknown session")
      return
    }
    block = undefined
    const id = randomUUID()
    const call = asRecord(params.toolCall)
    const metadata = asRecord(call?._meta) ?? asRecord(params._meta)
    const childConversationId =
      asString(asRecord(metadata?.["opencode/child-session"])?.id) ??
      asString(metadata?.childSessionId) ??
      undefined
    if (method === "session/request_permission") {
      const title = asString(call?.title) ?? "Allow tool?"
      const prompt: Prompt = {
        type: "prompt",
        childConversationId,
        id,
        kind: /exit.?plan.?mode|approve plan/i.test(title) ? "plan" : "permission",
        title,
        detail: JSON.stringify(call?.rawInput) ?? null,
        options: choices(params.options),
      }
      pending.set(id, { requestId, prompt })
      emit(prompt)
    } else if (method === "elicitation/create" && params.mode === "form") {
      const schema = asRecord(params.requestedSchema) ?? {}
      const prompt: Prompt = {
        type: "prompt",
        childConversationId,
        kind: "question",
        id,
        title: asString(params.message) ?? "Question",
        detail: null,
        questions: questions(schema),
        options: [{ id: "decline", label: "Decline" }],
      }
      pending.set(id, { requestId, prompt, schema })
      emit(prompt)
    } else rpc.reject(requestId, `Unsupported ACP request: ${method}`)
  }
  const rpc = new Rpc(launch, args, true, receive, (message) => {
    reactions?.close()
    emit({ type: "closed", message })
  })
  let reactions: Awaited<ReturnType<typeof openReactionServer>> | undefined
  const request = (method: string, fields: Fields) => rpc.request(method, { sessionId, ...fields })
  const prompt = (message: Message) =>
    request("session/prompt", { prompt: [{ type: "text", text: message.text }] })
  function requireTurn(id: string): void {
    if (id !== turn) throw Error("This turn is no longer active")
  }

  /** agy can finish the original prompt first. Keep the turn interruptible until every prompt settles. */
  function finish(turnId: string, result: Fields): void {
    if (steering) {
      deferred = result
      return
    }
    deferred = undefined
    turn = undefined
    block = undefined
    output.clear()
    reactionCalls.clear()
    for (const id of pending.keys()) emit({ type: "resolved", id })
    pending.clear()
    const counts =
      asRecord(result.usage) ?? asRecord(asRecord(asRecord(result._meta)?.antigravity)?.turnUsage)
    if (typeof counts?.inputTokens === "number" && typeof counts.outputTokens === "number") {
      usage.input = counts.inputTokens
      usage.output = counts.outputTokens
      emit({ type: "usage", ...usage })
    }
    const reason = result.stopReason
    if (goal && goal.status !== "complete") {
      if (goalResult === "CANCELLED" || (clearing && reason === "end_turn")) publishGoal(null)
      else
        publishGoal({
          ...goal,
          status: reason === "end_turn" && goalResult === "COMPLETE" ? "complete" : "paused",
        })
    }
    if (reason === "end_turn" || reason === "cancelled")
      emit({ type: "ended", turnId, reason: reason === "cancelled" ? "interrupted" : "completed" })
    else
      emit({
        type: "ended",
        turnId,
        reason: "failed",
        error: asString(result.error) ?? `ACP stopped: ${String(reason)}`,
      })
  }

  async function configure(changes: Controls): Promise<void> {
    if (changes.permission !== undefined)
      throw Error("ACP permissions are controlled by the session mode")
    for (const field of ["model", "mode"] as const) {
      const value = changes[field]
      if (!value || value === current[field]) continue
      const configId = configIds.get(field)
      const result = configId
        ? await request("session/set_config_option", { configId, value })
        : await request(`session/set_${field}`, { [`${field}Id`]: value })
      current[field] = value
      controls(result)
    }
  }

  function cancel(): void {
    rpc.notify("session/cancel", { sessionId })
    for (const [key, entry] of pending) {
      rpc.respond(
        entry.requestId,
        entry.schema ? { action: "cancel" } : { outcome: { outcome: "cancelled" } },
      )
      pending.delete(key)
      emit({ type: "resolved", id: key })
    }
  }

  let ready = false
  let canClose = false
  try {
    const hello = await rpc.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { session: { compaction: {} }, elicitation: { form: {} } },
      clientInfo: { name: "pi-lab", version: "1" },
    })
    if (hello.protocolVersion !== 1) throw Error("Unsupported ACP protocol version")
    const sessions = asRecord(asRecord(hello.agentCapabilities)?.sessionCapabilities)
    canClose = !!sessions?.close
    if (options.authMethod) {
      if (!records(hello.authMethods).some((m) => m.id === options.authMethod))
        throw Error("Unsupported ACP authentication method")
      await rpc.request("authenticate", { methodId: options.authMethod })
    }
    if (sessionId && !sessions?.resume)
      throw Error("ACP agent does not support resume without replay")
    if (launch.react) reactions = await openReactionServer(launch.react)
    const session = await request(sessionId ? "session/resume" : "session/new", {
      cwd: launch.cwd,
      mcpServers: reactions
        ? [
            {
              type: "http",
              name: "pi_lab_reactions",
              url: reactions.url,
              headers: [{ name: "Authorization", value: `Bearer ${reactions.token}` }],
            },
          ]
        : [],
    })
    sessionId = sessionId ?? asString(session.sessionId) ?? undefined
    if (!sessionId) throw Error("Missing ACP session id")
    emit({ type: "conversation", id: sessionId })
    opened = true
    controls(session)
    // agy keeps the goal with the conversation, but has no way to report it.
    if (launch.resume && launch.goal)
      publishGoal(
        launch.goal.status === "active" ? { ...launch.goal, status: "paused" } : launch.goal,
      )
    await configure(launch.controls)
    ready = true
  } finally {
    if (!ready) {
      reactions?.close()
      await rpc.close()
    }
  }

  return {
    async start(message) {
      if (turn) throw Error("A turn is already running")
      const id = message.id
      turn = id
      goalResult = undefined
      clearing = message.text.trim() === "/goal clear"
      followGoal(message.text)
      emit({ type: "started", turnId: id })
      void prompt(message).then(
        (result) => finish(id, result),
        (error) => finish(id, { error: String(error) }),
      )
      return id
    },
    async steer(id, message) {
      requireTurn(id)
      if (!options.steer) throw Error("This ACP agent does not support steering")
      block = undefined
      followGoal(message.text)
      steering++
      try {
        const result = await prompt(message)
        if (deferred) deferred = result
        if (result.stopReason !== "end_turn")
          throw Error(`ACP steer ${message.id} stopped: ${String(result.stopReason)}`)
      } finally {
        steering--
        if (!steering && deferred) finish(id, deferred)
      }
    },
    async interrupt(id) {
      requireTurn(id)
      cancel()
    },
    async answer(id, answer) {
      const entry = pending.get(id)
      if (!entry) throw Error("This request is no longer open")
      rpc.respond(entry.requestId, response(entry, answer))
      pending.delete(id)
      emit({ type: "resolved", id })
    },
    configure,
    async goal(command) {
      if (!lists.goals) throw Error("Goal Mode unavailable")
      if (command.action === "pause") {
        if (turn) cancel()
        return undefined
      }
      if (command.action === "clear" && goal?.status === "complete") {
        publishGoal(null)
        return undefined
      }
      return goalMessage(command, goal)
    },
    async close() {
      try {
        if (canClose) await request("session/close", {})
      } finally {
        await rpc.close()
      }
    },
  }
}

/** Reuse agy's own sign-in. Only select Gemini API billing for an explicit key launch. */
export function openAgy(launch: Launch, emit: Emit): Promise<Adapter> {
  const env = { ...launch.env }
  if (launch.auth === "subscription") {
    for (const key of [
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "GOOGLE_GENAI_USE_VERTEXAI",
      "GOOGLE_GEMINI_BASE_URL",
      "AGY_ADC_AUTH",
    ])
      delete env[key]
  }
  if (launch.auth === "api-key" && !env.GEMINI_API_KEY)
    return Promise.reject(Error("Gemini API key required"))
  return openAcp({ ...launch, env }, ["acp"], emit, {
    steer: true,
    authMethod: launch.auth === "api-key" ? "gemini-api-key" : undefined,
  })
}
