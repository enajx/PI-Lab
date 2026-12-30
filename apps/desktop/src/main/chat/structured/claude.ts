import { randomUUID, type UUID } from "node:crypto"
import { PassThrough } from "node:stream"
import {
  type CanUseTool,
  createSdkMcpServer,
  type PermissionMode,
  type PermissionResult,
  query,
  type SDKMessage,
  type SDKUserMessage,
  tool,
} from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"
import { reactionDescription } from "../../../shared/chatReactions"
import { zoteroContext } from "../../agents/zoteroContext"
import { handshake } from "./handshake"
import type {
  Adapter,
  Answer,
  Controls,
  Emit,
  Goal,
  Launch,
  Message,
  PlanLimits,
  Prompt,
} from "./protocol"
import { goalMessage } from "./textGoal"

const modes = [
  { id: "default", label: "Default" },
  { id: "plan", label: "Plan" },
]
const allPermissions = [
  { id: "auto", label: "Auto" },
  { id: "default", label: "Manual" },
  { id: "acceptEdits", label: "Accept edits" },
  { id: "bypassPermissions", label: "Bypass permissions" },
]

/** Claude treats plan mode as a permission mode. Keep the user's choice for when planning ends. */
function permissionMode(controls: Controls, permissions: typeof allPermissions): PermissionMode {
  if (controls.mode && !modes.some((m) => m.id === controls.mode))
    throw new Error("Unsupported Claude mode")
  if (controls.permission && !permissions.some((p) => p.id === controls.permission))
    throw new Error("Unsupported Claude permission")
  return controls.mode === "plan"
    ? "plan"
    : ((controls.permission as PermissionMode | undefined) ?? "default")
}

/** Convert a Claude tool request without granting any permission by default. */
function request(id: string, title: string, input: Record<string, unknown>): Prompt {
  if (title === "AskUserQuestion" && Array.isArray(input.questions)) {
    return {
      type: "prompt",
      id,
      title: "Question",
      detail: null,
      kind: "question",
      options: [],
      questions: input.questions.map((q) => ({
        id: q.question,
        text: q.question,
        multiple: q.multiSelect,
        options: q.options.map((o: { label: string; description?: string }) => ({
          id: o.label,
          label: o.label,
          description: o.description,
        })),
      })),
    }
  }
  if (title === "ExitPlanMode")
    return {
      type: "prompt",
      id,
      title: "Plan",
      kind: "plan",
      detail: typeof input.plan === "string" ? input.plan : null,
      options: [
        { id: "approve", label: "Approve" },
        { id: "reject", label: "Keep planning" },
      ],
    }
  return {
    type: "prompt",
    id,
    title,
    kind: "permission",
    detail: JSON.stringify(input, null, 2),
    options: [
      { id: "allow", label: "Allow" },
      { id: "deny", label: "Deny" },
    ],
  }
}

/** A permission answer applies to this request only. */
function decision(
  prompt: Prompt,
  input: Record<string, unknown>,
  answer: Answer,
): PermissionResult {
  if (prompt.questions && answer.answers) {
    const answers: Record<string, string> = {}
    for (const question of prompt.questions) {
      const values = answer.answers[question.id]
      if (!values?.length || (!question.multiple && values.length > 1))
        throw new Error("Missing or invalid answer")
      answers[question.id] = values.join(", ")
    }
    return { behavior: "allow", updatedInput: { ...input, answers } }
  }
  if (answer.choice === "deny" || answer.choice === "reject" || answer.feedback)
    return { behavior: "deny", message: answer.feedback || "Declined by user" }
  if (answer.choice !== (prompt.kind === "plan" ? "approve" : "allow") || prompt.questions)
    throw new Error("Invalid Claude answer")
  return { behavior: "allow", updatedInput: input }
}

const reactionTool = "mcp__pi_lab_reactions__react"

/** Register just this chat's in-process tool without changing Claude's settings. */
function reactionOptions(react: (emoji: string) => void) {
  const server = createSdkMcpServer({
    name: "pi_lab_reactions",
    tools: [
      tool(
        "react",
        reactionDescription,
        { emoji: z.string() },
        async ({ emoji }) => {
          react(emoji)
          return { content: [{ type: "text", text: "Reacted" }] }
        },
        { alwaysLoad: true },
      ),
    ],
  })
  return { mcpServers: { pi_lab_reactions: server } }
}

/** Keep one SDK query alive. The caller supplies the same sanitized environment as terminal launches. */
export async function openClaude(launch: Launch, emit: Emit): Promise<Adapter> {
  const reactions = new Set<string>()
  const pending = new Map<string, (answer: Answer) => void>()
  const canUseTool: CanUseTool = (name, input, { toolUseID: id, signal, agentID, mcpServer }) =>
    new Promise((resolve) => {
      if (
        launch.react &&
        name === reactionTool &&
        mcpServer?.source === "sdk" &&
        mcpServer.name === "pi_lab_reactions" &&
        !signal.aborted
      ) {
        resolve({ behavior: "allow", updatedInput: input })
        return
      }
      const prompt = request(id, name, input)
      if (agentID) prompt.childConversationId = agentID
      const cancel = () => finish({ behavior: "deny", message: "Cancelled" })
      function finish(result: PermissionResult): void {
        signal.removeEventListener("abort", cancel)
        pending.delete(id)
        resolve(result)
        emit({ type: "resolved", id })
      }
      pending.set(id, (answer) => finish(decision(prompt, input, answer)))
      signal.addEventListener("abort", cancel, { once: true })
      if (signal.aborted) cancel()
      else emit(prompt)
    })
  let current: Controls = { mode: "default", permission: "default", ...launch.controls }
  const allowDangerouslySkipPermissions = current.permission === "bypassPermissions"
  const permissions = allPermissions.filter(
    (p) => p.id !== "bypassPermissions" || allowDangerouslySkipPermissions,
  )
  const sessionId = launch.resume ?? randomUUID()
  const stream = new PassThrough({ objectMode: true })
  const sdk = query({
    prompt: stream,
    options: {
      pathToClaudeCodeExecutable: launch.executable,
      cwd: launch.cwd,
      env: launch.env,
      ...(launch.resume ? { resume: sessionId } : { sessionId }),
      ...(launch.react && reactionOptions(launch.react)),
      canUseTool,
      includePartialMessages: true,
      permissionMode: permissionMode(current, permissions),
      model: current.model,
      allowDangerouslySkipPermissions,
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        ...(launch.env.PI_LAB_ZOTERO_INDEX
          ? { append: zoteroContext(launch.env.PI_LAB_ZOTERO_INDEX) }
          : {}),
      },
    },
  })
  let closed = false
  let active: string | undefined
  let interrupted = false
  let goalCheck: { reply?: string; done?: () => void; met: boolean } | undefined
  const close = () => {
    closed = true
    goalCheck = undefined
    for (const reply of pending.values()) reply({ choice: "deny" })
    stream.end()
    sdk.close()
  }
  const { models, account, commands } = await handshake(
    "Claude initialization",
    sdk.initializationResult(),
  ).catch((error) => {
    close()
    throw error
  })
  if (
    launch.auth === "subscription" &&
    (!account?.subscriptionType ||
      (account.apiKeySource && !["oauth", "none"].includes(account.apiKeySource)) ||
      (account.apiProvider && account.apiProvider !== "firstParty"))
  ) {
    close()
    throw new Error(
      "Claude did not confirm a subscription. Check your Claude Code login and billing settings.",
    )
  }
  const goals = !!commands?.some((command) => command.name === "goal")
  emit({ type: "conversation", id: sessionId })
  emit({
    type: "controls",
    current,
    modes,
    permissions,
    models: models.map((m) => ({ id: m.value, label: m.displayName, description: m.description })),
    ...(goals && { goals }),
  })
  function update(mode: PermissionMode, model: string | undefined): void {
    current = {
      model: model ?? current.model,
      mode: mode === "plan" ? "plan" : "default",
      permission: mode === "plan" ? current.permission : mode,
    }
    emit({ type: "controls", current })
  }
  let nextCheck = 0
  /** Read the subscription's /usage windows, without a transcript scan or blocking the turn. */
  function refreshLimits(): void {
    if (launch.auth !== "subscription" || Date.now() < nextCheck) return
    nextCheck = Date.now() + 60_000
    void sdk
      .usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })
      .then(
        ({ rate_limits }) => {
          if (closed || !rate_limits) return
          const limits: PlanLimits = {}
          for (const [name, value] of [
            ["session", rate_limits.five_hour],
            ["weekly", rate_limits.seven_day],
          ] as const) {
            if (typeof value?.utilization !== "number") continue
            limits[name] = {
              used: value.utilization,
              resetsAt: value.resets_at ? Date.parse(value.resets_at) : undefined,
            }
          }
          if (limits.session || limits.weekly) emit({ type: "limits", limits })
        },
        () => {
          if (!closed) console.warn("Claude plan limits unavailable")
        },
      )
  }
  let goal: Goal | null = null
  function publishGoal(next: Goal | null): void {
    goal = next
    emit({ type: "goal", goal })
  }
  /**
   * The SDK does not report goals. Ask Claude Code with a bare /goal, which uses no model and stays
   * out of the chat. It answers messages in order, so a late reply comes before the next turn.
   */
  function checkGoal(done: (() => void) | undefined, met: boolean): void {
    goalCheck = { done, met }
    send({ id: randomUUID(), text: "/goal" }, "later")
  }
  /** Take over the goal Claude Code reports. A missing goal was met during a turn, or is gone. */
  function finishCheck(reply: string, met: boolean): void {
    if (reply.startsWith("No goal set")) {
      if (goal && goal.status !== "complete")
        publishGoal(met ? { ...goal, status: "complete" } : null)
      return
    }
    const objective =
      /^Goal active: ([\s\S]+?) \([^()]*\)\s*(?:\nLast check:[\s\S]*)?$/.exec(reply)?.[1] ??
      reply.slice("Goal active:".length).trim()
    publishGoal({ objective, status: active ? "active" : "paused" })
  }
  /** Follow the replies Claude Code itself gives to /goal, including one typed by the user. */
  function receiveLocal(text: string): void {
    const objective = /^Goal set: ([\s\S]+)$/.exec(text)?.[1]
    if (objective) publishGoal({ objective, status: "active" })
    else if (/^(Goal cleared|No goal set)/.test(text) && goal?.status === "active")
      publishGoal(null)
  }
  let messageId = ""
  let index = 0
  let partial = ""
  let context: number | undefined
  let contextModel: string | undefined
  /** Claude delivers a complete assistant block immediately before its stream stop. */
  function receive(msg: SDKMessage): void {
    if ("parent_tool_use_id" in msg && msg.parent_tool_use_id) return
    const at = Date.now()
    if (msg.type === "system") {
      if (msg.subtype === "compact_boundary") emit({ type: "compact", id: msg.uuid, at })
      if (msg.subtype === "init") update(msg.permissionMode, msg.model)
      if (msg.subtype === "status" && msg.permissionMode) update(msg.permissionMode, undefined)
    } else if (msg.type === "stream_event") {
      const e = msg.event
      if (e.type === "message_start") {
        messageId = e.message.id
        index = 0
        partial = ""
      }
      if (e.type === "content_block_start" || e.type === "content_block_delta") {
        if (e.index !== index || e.type === "content_block_start") {
          index = e.index
          partial = ""
        }
        if (e.type === "content_block_delta") {
          const d = e.delta
          if (d.type === "text_delta" || d.type === "thinking_delta") {
            partial += d.type === "text_delta" ? d.text : d.thinking
            emit({
              type: d.type === "text_delta" ? "assistant" : "thinking",
              text: partial,
              id: `${messageId}:${index}`,
              at,
            })
          }
        }
      }
    } else if (msg.type === "assistant") {
      const local = msg.message.model === "<synthetic>"
      if (local) {
        const text = msg.message.content.map((b) => (b.type === "text" ? b.text : "")).join("")
        if (goalCheck && /^(Goal active:|No goal set)/.test(text)) {
          goalCheck.reply = text
          return
        }
        receiveLocal(text)
      }
      const usage = local ? undefined : msg.message.usage
      if (usage) {
        contextModel = msg.message.model
        context =
          usage.input_tokens +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0) +
          usage.output_tokens
      }
      for (const [offset, b] of msg.message.content.entries()) {
        const id =
          messageId === msg.message.id ? `${messageId}:${index + offset}` : `${msg.uuid}:${offset}`
        if (b.type === "text" || b.type === "thinking") {
          const text = b.type === "text" ? b.text : b.thinking
          if (text && (text !== partial || messageId !== msg.message.id))
            emit({ type: b.type === "text" ? "assistant" : "thinking", text, id, at })
        }
        if (b.type === "tool_use") {
          if (launch.react && b.name === reactionTool) reactions.add(b.id)
          else emit({ type: "tool-call", name: b.name, id: b.id, input: b.input, at })
        }
      }
    } else if (msg.type === "user" && Array.isArray(msg.message.content)) {
      for (const b of msg.message.content)
        if (b.type === "tool_result") {
          if (reactions.delete(b.tool_use_id)) continue
          const text =
            typeof b.content === "string"
              ? b.content
              : (b.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("\n")
          emit({ type: "tool-result", id: b.tool_use_id, failed: !!b.is_error, text, at })
        }
    } else if (msg.type === "result" && goalCheck?.reply) {
      const { reply, met, done } = goalCheck
      goalCheck = undefined
      finishCheck(reply, met)
      done?.()
    } else if (msg.type === "result" && active) {
      const turnId = active
      active = undefined
      refreshLimits()
      const failed = msg.is_error || msg.subtype !== "success"
      // Model usage is cumulative. The latest assistant message identifies this context.
      const model = contextModel ? msg.modelUsage[contextModel] : undefined
      const onlyModel =
        Object.keys(msg.modelUsage).length === 1 ? Object.values(msg.modelUsage)[0] : undefined
      // A /goal command answered without a model keeps the usage of the previous turn.
      if (context !== undefined)
        emit({
          type: "usage",
          input: msg.usage.input_tokens,
          output: msg.usage.output_tokens,
          context,
          limit: (model ?? onlyModel)?.contextWindow,
        })
      const reason = interrupted ? "interrupted" : failed ? "failed" : "completed"
      const error =
        failed && !interrupted
          ? msg.subtype === "success"
            ? msg.result
            : msg.errors.join("\n")
          : undefined
      const end = () => emit({ type: "ended", turnId, reason, error })
      if (goal?.status !== "active") end()
      else if (reason !== "completed") {
        publishGoal({ ...goal, status: "paused" })
        end()
      } else {
        // A turn can also end with the goal unmet, for example to ask the user something.
        const done = () => {
          clearTimeout(timer)
          if (goalCheck) goalCheck.done = undefined
          end()
        }
        const timer = setTimeout(() => {
          if (closed) return
          if (goal) publishGoal({ ...goal, status: "paused" })
          emit({ type: "error", message: "Claude Code did not report the state of its goal." })
          done()
        }, 5000)
        checkGoal(done, true)
      }
    }
  }
  async function read(): Promise<void> {
    for await (const msg of sdk) if (!closed) receive(msg)
  }
  function lost(message: string): void {
    if (closed) return
    close()
    emit({ type: "closed", message })
  }
  void read().then(
    () => lost("Claude Code exited"),
    (error) => lost(String(error)),
  )
  refreshLimits()
  function send(message: Message, priority: "later" | "now"): void {
    if (closed) throw new Error("Claude Code is closed")
    stream.write({
      type: "user",
      uuid: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(message.id)
        ? (message.id as UUID)
        : randomUUID(),
      parent_tool_use_id: null,
      message: { role: "user", content: message.text },
      priority,
      origin: { kind: "human" },
    } satisfies SDKUserMessage)
  }
  async function interrupt(): Promise<void> {
    interrupted = true
    await sdk.interrupt()
  }
  // Claude Code keeps an unmet goal with the conversation. The reply updates the saved goal.
  if (launch.resume && goals) {
    if (launch.goal)
      publishGoal(
        launch.goal.status === "active" ? { ...launch.goal, status: "paused" } : launch.goal,
      )
    checkGoal(undefined, false)
  }
  return {
    async start(message) {
      if (active || goalCheck?.done) throw new Error("Claude is busy")
      // Any message continues a paused goal.
      if (goal?.status === "paused") publishGoal({ ...goal, status: "active" })
      interrupted = false
      context = undefined
      contextModel = undefined
      send(message, "later")
      active = message.id
      return message.id
    },
    async steer(id, message) {
      if (id !== active) throw new Error("Claude turn has ended")
      send(message, "now")
    },
    async interrupt(id) {
      if (id !== active) throw new Error("Claude turn has ended")
      await interrupt()
    },
    async goal(command) {
      if (!goals) throw new Error("Goal Mode unavailable")
      if (command.action === "pause") {
        if (active) await interrupt()
        return undefined
      }
      if (command.action === "clear" && goal?.status === "complete") {
        publishGoal(null)
        return undefined
      }
      return goalMessage(command, goal)
    },
    async answer(id, answer) {
      const reply = pending.get(id)
      if (!reply) throw new Error("Claude request has ended")
      reply(answer)
    },
    async configure(controls) {
      const next = { ...current, ...controls }
      const mode = permissionMode(next, permissions)
      if (controls.model) await sdk.setModel(controls.model)
      const result = await sdk.setPermissionMode(mode)
      current = next
      update(result?.mode ?? mode, next.model)
    },
    async close() {
      if (!closed) close()
    },
  }
}
