import { randomUUID } from "node:crypto"
import { EventEmitter, once } from "node:events"
import { codexProviderArgs, PROVIDER_KEY_VARIABLE } from "@pi-lab/shared"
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
  PlanLimits,
  Question,
} from "./protocol"
import { openReactionServer } from "./reactionServer"
import { Rpc } from "./rpc"

type Data = Record<string, unknown>
type Reply = (answer: Answer) => Promise<void>
const modes = [
  { id: "default", label: "Default" },
  { id: "plan", label: "Plan" },
]
const permissionChoices = [
  { id: "workspace-write", label: "Ask for approval" },
  { id: "approve-for-me", label: "Approve for me" },
  { id: "full", label: "Full Access" },
  { id: "read-only", label: "Read Only" },
]

/** Never write account credentials to Codex's login store. */
function processConfig(launch: Launch) {
  const args = ["app-server"]
  const env = { ...launch.env }
  let provider: string | undefined
  if (launch.auth === "other-provider") {
    provider = "pi-lab"
    const flags = codexProviderArgs(launch)
    if (!flags.length || !env[PROVIDER_KEY_VARIABLE] || !launch.controls.model?.trim())
      throw Error("Missing Codex provider, key or model")
    args.push(...flags)
  } else if (launch.auth === "subscription") {
    provider = "openai"
    delete env.OPENAI_API_KEY
    delete env.CODEX_API_KEY
    delete env.OPENAI_BASE_URL
    args.push("-c", 'model_provider="openai"')
  } else if (
    launch.auth === "api-key" ||
    (launch.auth === "shell" && (env.OPENAI_API_KEY || env.CODEX_API_KEY))
  ) {
    if (
      launch.auth === "shell" &&
      ((env.OPENAI_API_KEY && env.CODEX_API_KEY && env.OPENAI_API_KEY !== env.CODEX_API_KEY) ||
        env.OPENAI_BASE_URL)
    )
      throw Error(
        "Ambiguous Codex shell credentials or routing. Choose a single key or configure Other provider.",
      )
    provider = "pi_lab_openai"
    env.OPENAI_API_KEY ||= env.CODEX_API_KEY
    if (!env.OPENAI_API_KEY) throw Error("Missing Codex API key")
    args.push(
      "-c",
      'model_provider="pi_lab_openai"',
      "-c",
      'model_providers.pi_lab_openai={name="OpenAI",base_url="https://api.openai.com/v1",env_key="OPENAI_API_KEY",wire_api="responses"}',
    )
  } else if (launch.auth !== "shell" || env.OPENAI_BASE_URL)
    throw Error("Cannot determine Codex billing. Check sign-in and provider settings.")
  return { env, args, provider }
}

/** Convert the chosen controls to turn-level overrides. */
function overrides(current: Controls, defaults: Data) {
  switch (current.permission) {
    case "full":
      return { approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } }
    case "read-only":
      return {
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
      }
    case "workspace-write":
    case "approve-for-me":
      return {
        approvalPolicy: "on-request",
        approvalsReviewer: current.permission === "approve-for-me" ? "auto_review" : "user",
        sandboxPolicy: {
          type: "workspaceWrite",
          networkAccess: false,
          writableRoots: [],
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      }
    default:
      return {
        approvalPolicy: defaults.approvalPolicy,
        approvalsReviewer: defaults.approvalsReviewer,
        sandboxPolicy: defaults.sandbox,
      }
  }
}

/** Keep correlation ids stable across user message echoes. */
function input(message: Message) {
  return {
    clientUserMessageId: message.id,
    input: [{ type: "text", text: message.text, text_elements: [] }],
  }
}

/** Map Codex input requests to the shared card format. */
function questions(data: unknown): Question[] {
  if (!Array.isArray(data)) throw Error("Missing Codex questions")
  return data.map((q) => ({
    id: q.id,
    text: q.question,
    secret: q.isSecret,
    options: (q.options ?? []).map((o: Data) => ({
      id: String(o.label),
      label: String(o.label),
      description: asString(o.description) ?? undefined,
    })),
  }))
}

/** Open a single thread in a dedicated stdio app-server process. */
export async function openCodex(launch: Launch, emit: Emit): Promise<Adapter> {
  const { args, env, provider } = processConfig(launch)
  // A per-launch server applies to resumed threads too. Dynamic tools are saved with a thread.
  const reactions = launch.react && (await openReactionServer(launch.react))
  if (reactions) {
    const token = "PI_LAB_REACTION_TOKEN"
    env[token] = reactions.token
    args.push(
      "-c",
      `mcp_servers.pi_lab_reactions={url="${reactions.url}",bearer_token_env_var="${token}"}`,
    )
  }
  let threadId = launch.resume
  let goalSnapshot: string | undefined
  let goalActive = false
  let lastStarted: string | undefined
  let activeTurn: string | undefined
  const active = new EventEmitter()
  /** Both mutation replies and notifications can carry the same goal. */
  function publishGoal(goal: Goal | null): void {
    const next = JSON.stringify(goal)
    if (next === goalSnapshot) return
    goalSnapshot = next
    goalActive = goal?.status === "active"
    emit({ type: "goal", goal })
  }

  /** Either the acknowledgement or the notification can arrive first. */
  function started(turnId: string): void {
    if (lastStarted === turnId) return
    lastStarted = turnId
    emit({ type: "started", turnId })
  }
  const permissions = [...permissionChoices]
  let current: Controls = {}
  let defaults: Data = {}
  const pending = new Map<string, Reply>()
  const childRequests = new Map<string, string>()
  const streams = new Map<string, string>()
  const plans = new Map<string, string>()
  const rpc = new Rpc({ ...launch, env }, args, false, receive, (message) => {
    reactions?.close()
    childRequests.clear()
    emit({ type: "closed", message })
  })

  /** Server requests use the original numeric or string id, including zero. */
  function request(method: string, p: Data, id: number | string) {
    const key = JSON.stringify(id)
    if (method === "item/tool/requestUserInput") {
      const fields = questions(p.questions)
      pending.set(key, async (answer) => {
        const answers = Object.fromEntries(
          fields.map((field) => {
            const values = answer.answers?.[field.id]
            if (!values?.length) throw Error("Answer each Codex question")
            return [field.id, { answers: values }]
          }),
        )
        rpc.respond(id, { answers })
      })
      emit({
        type: "prompt",
        kind: "question",
        id: key,
        childConversationId: childRequests.get(key),
        title: "Codex asks",
        detail: null,
        questions: fields,
        options: [],
      })
      return
    }
    const profile = method === "item/permissions/requestApproval"
    if (
      !profile &&
      method !== "item/commandExecution/requestApproval" &&
      method !== "item/fileChange/requestApproval"
    ) {
      rpc.reject(id, `Unsupported Codex request: ${method}`)
      emit({ type: "error", message: `Unsupported Codex request: ${method}` })
      return
    }
    const decisions = [
      { id: "accept", label: profile ? "Allow for this turn" : "Allow once" },
      { id: "acceptForSession", label: "Allow for session" },
      { id: "decline", label: "Decline" },
    ]
    const options = Array.isArray(p.availableDecisions)
      ? p.availableDecisions.flatMap((id) =>
          [...decisions, { id: "cancel", label: "Cancel turn" }].filter((o) => o.id === id),
        )
      : decisions
    if (!options.length) {
      rpc.reject(id, "No supported Codex approval decisions")
      emit({ type: "error", message: "No supported Codex approval decisions" })
      return
    }
    pending.set(key, async ({ choice }) => {
      if (!options.some((o) => o.id === choice)) throw Error("Select a permission decision")
      rpc.respond(
        id,
        profile
          ? {
              permissions: choice === "decline" ? {} : p.permissions,
              scope: choice === "acceptForSession" ? "session" : "turn",
            }
          : { decision: choice },
      )
    })
    emit({
      type: "prompt",
      kind: "permission",
      id: key,
      childConversationId: childRequests.get(key),
      title: profile ? "Grant permissions?" : (asString(p.command) ?? "Allow file changes?"),
      detail:
        [
          p.reason,
          p.cwd,
          p.grantRoot,
          profile ? JSON.stringify(p.permissions) : null,
          p.additionalPermissions ? JSON.stringify(p.additionalPermissions) : null,
          p.networkApprovalContext ? JSON.stringify(p.networkApprovalContext) : null,
        ]
          .filter(Boolean)
          .join("\n") || null,
      options,
    })
  }

  /** Steer the active turn without starting another. */
  async function steer(turnId: string, message: Message): Promise<void> {
    const result = await rpc.request("turn/steer", {
      threadId,
      expectedTurnId: turnId,
      ...input(message),
    })
    if (result.turnId !== turnId) throw Error("Codex accepted input for an unexpected turn")
  }

  /** Async questions are agent messages, with no RPC request id to answer. */
  function asyncQuestions(id: string, fields: Question[]): void {
    pending.set(id, async (answer) => {
      const text = fields
        .map((q) => {
          const values = answer.answers?.[q.id]
          if (!values?.length) throw Error("Answer each Codex question")
          return `${q.text} ${values.join(", ")}`
        })
        .join("\n")
      const message = { id: randomUUID(), text }
      if (activeTurn) await steer(activeTurn, message)
      else started(await start(message, current.mode))
      emit({ type: "user", ...message, at: Date.now() })
    })
    emit({
      type: "prompt",
      kind: "question",
      id,
      title: "Codex asks",
      detail: null,
      questions: fields,
      options: [],
    })
  }

  /** Codex sends a final plan item. The user's decision starts the next turn. */
  function planCard(turnId: string, detail: string) {
    const id = `plan:${turnId}`
    pending.set(id, async ({ choice, feedback }) => {
      if (choice !== "approve" && choice !== "keep")
        throw Error("Choose whether to implement the plan")
      if (choice === "keep" && !feedback) return
      const message = {
        id: randomUUID(),
        text: feedback || (choice === "approve" ? "Implement the plan." : "Keep planning."),
      }
      const mode = choice === "approve" ? "default" : "plan"
      started(await start(message, mode))
      current = { ...current, mode }
      emit({ type: "controls", current })
      emit({ type: "user", ...message, at: Date.now() })
    })
    emit({
      type: "prompt",
      kind: "plan",
      id,
      title: "Implement this plan?",
      detail,
      options: [
        { id: "approve", label: "Approve" },
        { id: "keep", label: "Keep planning" },
      ],
    })
  }

  /** Final items replace partial text instead of appending the entire response twice. */
  function item(data: Data, turnId: string, done: boolean) {
    if (
      reactions &&
      data.type === "mcpToolCall" &&
      data.server === "pi_lab_reactions" &&
      data.tool === "react"
    )
      return
    const id = String(data.id)
    const at = typeof data.startedAtMs === "number" ? data.startedAtMs : Date.now()
    const partial = streams.get(id)
    if (done) streams.delete(id)
    switch (data.type) {
      case "plan":
      case "agentMessage": {
        if (done && Array.isArray(data.questions) && data.questions.length) {
          asyncQuestions(
            `async:${id}`,
            data.questions.map((q, i) => ({
              id: String(i),
              text: q.title,
              options: (q.options ?? []).map((label: string) => ({ id: label, label })),
            })),
          )
        }
        const text = asString(data.text) || partial
        if (text) emit({ type: "assistant", id, text, at })
        if (done && text && data.type === "plan") plans.set(turnId, text)
        return
      }
      case "reasoning": {
        const text =
          [data.summary, data.content].flatMap((a) => (Array.isArray(a) ? a : [])).join("\n") ||
          partial
        if (text) emit({ type: "thinking", id, text, at })
        return
      }
      case "contextCompaction":
        if (done) emit({ type: "compact", id, at })
        return
      case "commandExecution":
      case "fileChange":
      case "mcpToolCall":
      case "dynamicToolCall":
      case "collabAgentToolCall":
      case "webSearch":
      case "imageView":
      case "imageGeneration": {
        const name = asString(data.tool) ?? data.type
        emit({
          type: "tool-call",
          id,
          name,
          input:
            data.arguments ??
            data.changes ??
            (data.command
              ? { command: data.command, cwd: data.cwd }
              : { query: data.query, path: data.path, prompt: data.prompt }),
          at,
        })
        if (done) {
          const result =
            data.aggregatedOutput ??
            data.error ??
            data.result ??
            data.contentItems ??
            data.agentsStates ??
            data.action ??
            partial ??
            data.status ??
            ""
          emit({
            type: "tool-result",
            id,
            text: typeof result === "string" ? result : JSON.stringify(result),
            failed:
              data.status === "failed" ||
              data.status === "declined" ||
              data.success === false ||
              (typeof data.exitCode === "number" && data.exitCode !== 0),
            at,
          })
        }
      }
    }
  }

  /** Merge only the account's reported five-hour and weekly windows. Updates can be sparse. */
  function publishLimits(data: Data): void {
    const bucket = asRecord(data.rateLimits)
    if (!bucket || (bucket.limitId && bucket.limitId !== "codex")) return
    const limits: PlanLimits = {}
    for (const raw of [bucket.primary, bucket.secondary]) {
      const value = asRecord(raw)
      if (!value || typeof value.usedPercent !== "number") continue
      const { windowDurationMins: minutes, usedPercent: used, resetsAt } = value
      if (minutes !== 300 && minutes !== 10080) continue
      limits[minutes === 300 ? "session" : "weekly"] = {
        used,
        resetsAt: typeof resetsAt === "number" ? resetsAt * 1000 : undefined,
      }
    }
    if (limits.session || limits.weekly) emit({ type: "limits", limits })
  }

  /** Verify live ownership before handling any child input or decision. */
  async function loadedChild(childId: string): Promise<Data | null> {
    const tree = asString(asRecord(defaults.thread)?.sessionId)
    if (!tree || childId === threadId) return null
    let cursor: string | null = null
    do {
      const page = await rpc.request("thread/loaded/list", { cursor })
      if (Array.isArray(page.data) && page.data.includes(childId)) break
      cursor = asString(page.nextCursor)
      if (!cursor) return null
    } while (cursor)
    const seen = new Set<string>()
    let child: Data | null = null
    let currentId = childId
    while (currentId !== threadId) {
      if (seen.has(currentId)) return null
      seen.add(currentId)
      const result = await rpc.request("thread/read", { threadId: currentId, includeTurns: false })
      const thread = asRecord(result.thread)
      const parent = asString(thread?.parentThreadId)
      if (!parent || thread?.id !== currentId || thread.sessionId !== tree) return null
      child ??= thread
      currentId = parent
    }
    return child
  }

  /** A provider can cancel a request while we verify the child. */
  function childRequest(method: string, p: Data, id: string | number, childId: string) {
    const key = JSON.stringify(id)
    childRequests.set(key, childId)
    void loadedChild(childId)
      .then((child) => {
        if (childRequests.get(key) !== childId) return
        if (child) request(method, p, id)
        else rpc.reject(id, "Unexpected Codex thread")
        if (!pending.has(key)) childRequests.delete(key)
      })
      .catch((error: Error) => {
        if (!childRequests.delete(key)) return
        emit({ type: "error", message: error.message })
        rpc.reject(id, "Cannot verify Codex child")
      })
  }

  /** Translate thread-scoped notifications and reverse requests. */
  function receive(method: string, p: Data, id: string | number | undefined) {
    if (p.threadId && p.threadId !== threadId) {
      if (id !== undefined) return childRequest(method, p, id, String(p.threadId))
      if (
        method !== "serverRequest/resolved" ||
        childRequests.get(JSON.stringify(p.requestId)) !== p.threadId
      )
        return
    }
    if (id !== undefined) return request(method, p, id)
    const key = String(p.itemId)
    const turn = asRecord(p.turn)
    switch (method) {
      case "serverRequest/resolved": {
        const id = JSON.stringify(p.requestId)
        childRequests.delete(id)
        if (pending.delete(id)) emit({ type: "resolved", id })
        break
      }
      case "turn/started":
        activeTurn = String(turn?.id)
        active.emit(activeTurn)
        started(activeTurn)
        break
      case "turn/completed": {
        const turnId = String(turn?.id)
        if (activeTurn === turnId) activeTurn = undefined
        const reason =
          turn?.status === "completed"
            ? "completed"
            : turn?.status === "interrupted"
              ? "interrupted"
              : "failed"
        const plan = plans.get(turnId)
        plans.delete(turnId)
        if (plan && reason === "completed") planCard(turnId, plan)
        emit({
          type: "ended",
          turnId,
          reason,
          error: asString(asRecord(turn?.error)?.message) ?? undefined,
        })
        break
      }
      case "thread/goal/updated":
        publishGoal(p.goal as Goal)
        break
      case "thread/goal/cleared":
        publishGoal(null)
        break
      case "account/rateLimits/updated":
        publishLimits(p)
        break
      case "thread/tokenUsage/updated": {
        const usage = asRecord(p.tokenUsage)
        const total = asRecord(usage?.total)
        emit({
          type: "usage",
          input: Number(total?.inputTokens),
          output: Number(total?.outputTokens),
          context: Number(asRecord(usage?.last)?.totalTokens),
          limit:
            typeof usage?.modelContextWindow === "number" ? usage.modelContextWindow : undefined,
        })
        break
      }
      case "item/started":
      case "item/completed":
        item(p.item as Data, String(p.turnId), method === "item/completed")
        break
      case "item/agentMessage/delta":
      case "item/plan/delta":
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
      case "item/commandExecution/outputDelta":
      case "item/fileChange/outputDelta": {
        const text = (streams.get(key) ?? "") + String(p.delta)
        streams.set(key, text)
        const at = Date.now()
        if (method.endsWith("/outputDelta"))
          emit({ type: "tool-result", id: key, text, failed: false, at })
        else
          emit({
            type: method.startsWith("item/reasoning/") ? "thinking" : "assistant",
            id: key,
            text,
            at,
          })
        break
      }
      case "error":
        if (!p.willRetry)
          emit({ type: "error", message: asString(asRecord(p.error)?.message) ?? "Codex failed" })
        break
    }
  }

  /** Goal mode starts its own turns, without a client turn/start request. */
  async function configure(next: Controls): Promise<void> {
    await rpc.request("thread/settings/update", {
      threadId,
      ...overrides(next, defaults),
      collaborationMode: {
        mode: next.mode,
        settings: { model: next.model, reasoning_effort: null, developer_instructions: null },
      },
    })
    current = next
  }

  /** Start with the selected collaboration mode and permission policy. */
  async function start(message: Message, mode: string | undefined) {
    const result = await rpc.request("turn/start", {
      threadId,
      ...input(message),
      ...overrides(current, defaults),
      collaborationMode: {
        mode,
        settings: { model: current.model, reasoning_effort: null, developer_instructions: null },
      },
    })
    const id = asString(asRecord(result.turn)?.id)
    if (!id) throw Error("Codex did not return a turn id")
    return id
  }

  /** Read the CLI's own login without initiating sign-in or changing credentials. */
  async function initialize() {
    await rpc.request("initialize", {
      clientInfo: { name: "pi_lab", title: "PI Lab", version: "1" },
      capabilities: { experimentalApi: true },
    })
    rpc.notify("initialized", {})
    if (launch.auth === "subscription") {
      const account = await rpc.request("account/read", { refreshToken: false })
      if (asRecord(account.account)?.type !== "chatgpt")
        throw Error("Sign in to Codex with ChatGPT for subscription access")
    }
    defaults = await rpc.request(threadId ? "thread/resume" : "thread/start", {
      threadId,
      cwd: launch.cwd,
      model: launch.controls.model,
    })
    threadId = asString(asRecord(defaults.thread)?.id) ?? undefined
    if (!threadId || (launch.resume && threadId !== launch.resume))
      throw Error("Unexpected Codex thread id")
    if (provider && defaults.modelProvider !== provider)
      throw Error("Codex returned an unexpected model provider")
    emit({ type: "conversation", id: threadId })
    current = {
      permission: "default",
      mode: asString(asRecord(defaults.collaborationMode)?.mode) ?? "default",
      model: String(defaults.model),
      ...launch.controls,
    }
    if (Object.keys(launch.controls).length) await configure(current)
    const models: Choice[] = []
    let cursor: unknown
    do {
      const page = await rpc.request("model/list", { cursor })
      for (const model of page.data as Data[])
        models.push({ id: String(model.model), label: String(model.displayName) })
      cursor = page.nextCursor
    } while (cursor)
    if (current.permission === "default")
      permissions.unshift({ id: "default", label: "CLI settings" })
    emit({ type: "controls", current, modes, permissions, models, goals: true })
    if (launch.resume) {
      const result = await rpc.request("thread/goal/get", { threadId })
      publishGoal(result.goal as Goal | null)
    }
  }
  await initialize().catch(async (error) => {
    await rpc.close()
    throw error
  })
  if (launch.auth === "subscription") {
    // Plan limits are optional. A slow or older CLI must not delay starting a conversation.
    void rpc.request("account/rateLimits/read", {}).then(publishLimits, () => {
      console.warn("Codex plan limits unavailable")
    })
  }
  return {
    start: (message) => start(message, current.mode),
    steer,
    async childInput(childId, parentId) {
      const child = await loadedChild(childId)
      if (!child || child.parentThreadId !== parentId || child.canAcceptDirectInput !== true)
        return null
      const status = asRecord(child.status)?.type
      if (status !== "idle" && status !== "active") return null
      return async (text) => {
        const params = { threadId: childId, ...input({ id: randomUUID(), text }) }
        if (status === "active") {
          const page = await rpc.request("thread/turns/list", { threadId: childId, limit: 1 })
          const latest = Array.isArray(page.data) ? asRecord(page.data[0]) : null
          const expectedTurnId = asString(latest?.id)
          if (!expectedTurnId || latest?.status !== "inProgress")
            throw Error("No active child turn")
          const reply = await rpc.request("turn/steer", { ...params, expectedTurnId })
          if (reply.turnId !== expectedTurnId)
            throw Error("Cannot confirm delivery to the child turn")
        } else {
          const reply = await rpc.request("turn/start", params)
          if (!asString(asRecord(reply.turn)?.id))
            throw Error("Cannot confirm delivery to the child thread")
        }
      }
    },
    async interrupt(turnId) {
      // A turn/start reply can arrive before Codex accepts interrupts.
      if (activeTurn !== turnId) await once(active, turnId, { signal: AbortSignal.timeout(5000) })
      await rpc.request("turn/interrupt", { threadId, turnId })
    },
    async answer(id, answer) {
      const reply = pending.get(id)
      if (!reply) throw Error("This Codex request has expired")
      await reply(answer)
      pending.delete(id)
      childRequests.delete(id)
    },
    async configure(controls) {
      if (controls.mode && !modes.some((m) => m.id === controls.mode))
        throw Error("Unsupported Codex mode")
      if (controls.permission && !permissions.some((p) => p.id === controls.permission))
        throw Error("Unsupported Codex permission")
      await configure({ ...current, ...controls })
      emit({ type: "controls", current })
    },
    async goal(command) {
      const params = { threadId, origin: "user" }
      const wasActive = goalActive
      // Codex would otherwise finish the running turn first.
      const stop = async () => {
        if (wasActive && activeTurn)
          await rpc.request("turn/interrupt", { threadId, turnId: activeTurn })
      }
      if (command.action === "clear") {
        await rpc.request("thread/goal/clear", params)
        publishGoal(null)
        await stop()
        return undefined
      }
      const update =
        command.action === "set"
          ? { objective: command.objective, tokenBudget: command.tokenBudget, status: "active" }
          : { status: command.action === "pause" ? "paused" : "active" }
      const result = await rpc.request("thread/goal/set", { ...params, ...update })
      publishGoal(result.goal as Goal)
      if (command.action === "pause") await stop()
      return undefined
    },
    close: () => rpc.close(),
  }
}
