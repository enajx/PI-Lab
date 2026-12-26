import { isPiAgent } from "@pi-lab/shared"
import { asksUser } from "../activity/asksUser"
import type { HookState } from "../activity/registry"
import { asString } from "./events"
import type { HookPayload } from "./hookSpool"

/** What PI Lab reads from one hook event, whatever the agent. */
export interface HookFacts {
  /** The state the event reports, or null for events that report none. */
  state: HookState | null
  /** The agent's own conversation id. */
  conversationId: string | null
  transcriptPath: string | null
  /** The event starts a turn (UserPromptSubmit; agy's PreInvocation). */
  turnStarted: boolean
  /** The main turn stopped because the agent reported a usage limit. */
  usageLimit: boolean
  /** The tool the event is about (permission requests, tool use). */
  tool: { name: string; input: unknown } | null
}

/** Tools that ask the user a question with choices. */
const QUESTION_TOOLS = new Set(["AskUserQuestion", "request_user_input"])

/** Codex reports every attempt, including retries. Only match its terminal quota errors. */
function codexLimit(error: string): boolean {
  return (
    /^You['’]ve hit your usage limit\b/.test(error) ||
    error.startsWith("Quota exceeded. Check your plan and billing details.") ||
    error.startsWith("Your workspace is out of credits.") ||
    error.startsWith("You hit your spend cap set ") ||
    /^Your API (key|project|organization) has reached its spend limit\./.test(error)
  )
}

/** agy gives Stop a free-text error. A token budget ending is a separate reason. */
function agyLimit(error: string): boolean {
  const limitReached =
    /\b(quota|usage limit|rate limit) (has been |is )?(exhausted|reached|exceeded)\b/i
  const reachedLimit =
    /\b(reached|hit|exceeded|exhausted) (your |the )?(current |daily |weekly |monthly |model )?(quota|usage limit|rate limit)\b/i
  return limitReached.test(error) || reachedLimit.test(error)
}

/** Only read the agent's own error fields, never messages or terminal output. */
function stoppedAtLimit(agentId: string, event: string, payload: HookPayload): boolean {
  if (payload.agent_id || asString(payload.transcript_path)?.includes("/subagents/")) return false
  switch (agentId) {
    case "claude-code":
      // Claude uses server_error for overload (HTTP 529).
      return event === "StopFailure" && payload.error === "rate_limit"
    case "codex":
      return (
        event === "PostModelRequest" &&
        payload.status === "failed" &&
        payload.kind === "sampling" &&
        (!payload.thread_id || payload.thread_id === payload.session_id) &&
        codexLimit(asString(payload.error) ?? "")
      )
    case "opencode":
      return event === "session.execution.failed" && payload.usage_limit === true
    case "gemini":
      return (
        event === "Stop" &&
        payload.terminationReason === "ERROR" &&
        payload.fullyIdle !== false &&
        (!payload.rootConversationId || payload.rootConversationId === payload.conversationId) &&
        agyLimit(asString(payload.error) ?? "")
      )
    default:
      return false
  }
}

/**
 * Read a Claude Code or Codex hook event. Both send `hook_event_name`,
 * `session_id`, `transcript_path` and, for tool events, `tool_name` and
 * `tool_input`. States (as Orca maps them, 2026-12-12):
 * - working: UserPromptSubmit, PreToolUse, PostToolUse;
 * - waiting: PermissionRequest, a Claude permission Notification, and
 *   PreToolUse of a question tool (it shows a menu at once);
 * - done: Stop, StopFailure, Codex's Interrupt (a turn stopped with Esc)
 *   or a failed Codex request that reports a terminal usage limit.
 * agy sends camelCase fields; its PreInvocation (a model call starts) is working.
 * OpenCode's plugin sends OpenCode's event types: an execution started is a
 * turn (working), a permission asked or a form created is waiting, a reply is
 * working again, an execution that succeeded, failed or was interrupted is done.
 */
export function readHookEvent(agentId: string, payload: HookPayload): HookFacts {
  // agy sends camelCase fields (hookEventName, conversationId, transcriptPath).
  const event = asString(payload.hook_event_name) ?? asString(payload.hookEventName) ?? ""
  const usageLimit = stoppedAtLimit(agentId, event, payload)
  const toolName = asString(payload.tool_name) ?? asString(payload.name)
  const tool =
    toolName === null
      ? null
      : { name: toolName, input: payload.tool_input ?? payload.input ?? null }
  const question =
    toolName !== null &&
    (QUESTION_TOOLS.has(toolName) || (isPiAgent(agentId) && toolName === "ask"))
  const state = ((): HookState | null => {
    switch (event) {
      case "SessionStart":
        return isPiAgent(agentId) ? { state: "waiting", reason: "initial-prompt" } : null
      case "UserPromptSubmit":
      case "PostToolUse":
      // agy: a model call starts.
      case "PreInvocation":
        return { state: "working" }
      case "PreToolUse":
        return question ? { state: "waiting", reason: "question" } : { state: "working" }
      case "PermissionRequest":
        return { state: "waiting", reason: question ? "question" : "permission" }
      case "Notification":
        return agentId === "claude-code" && payload.notification_type === "permission_prompt"
          ? { state: "waiting", reason: "permission" }
          : null
      case "PostModelRequest":
        // Codex sends no Stop for a usage limit.
        return usageLimit ? { state: "done" } : null
      case "Stop":
        return asksUser(asString(payload.last_assistant_message) ?? "")
          ? { state: "done", asksQuestion: true }
          : { state: "done" }
      // Claude Code: a turn that ended on an API error (usage limit, overload).
      case "StopFailure":
      case "Interrupt":
        return { state: "done" }
      // OpenCode (its event types, saved by PI Lab's plugin, `opencodePlugin.ts`).
      case "session.execution.started":
      case "permission.replied":
      case "form.replied":
      case "form.cancelled":
        return { state: "working" }
      case "permission.asked":
        return { state: "waiting", reason: "permission" }
      case "form.created":
        return { state: "waiting", reason: "question" }
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        return { state: "done" }
      default:
        return null
    }
  })()
  return {
    state,
    usageLimit,
    turnStarted:
      event === "UserPromptSubmit" ||
      event === "PreInvocation" ||
      event === "session.execution.started",
    conversationId: asString(payload.session_id) ?? asString(payload.conversationId),
    transcriptPath: asString(payload.transcript_path) ?? asString(payload.transcriptPath),
    tool,
  }
}
