import type { ChatPrompt, ChatView, TerminalMenu } from "../../shared/clientApi"
import type { AgentActivityRecord } from "../activity/types"
import { toolSummary } from "./build"
import { asRecord, asString } from "./events"

/** Questions that ask for permission when no tool is known (Claude, Codex wording). */
const PERMISSION_QUESTION = /\b(?:proceed|run the following|allow|approve|permission|grant)\b/i

/**
 * What the menu on the agent's screen asks, for the card or bar:
 * - a plan: Claude's ExitPlanMode or Codex's "Implement this plan?"; the plan
 *   text from the tool input, else `planText` (the last reply);
 * - a permission: a tool other than a question tool waits on a Yes menu, or the
 *   menu's question asks for permission; titled "Allow <tool>?" with what the
 *   tool runs, else titled with the menu's question;
 * - a question: anything else (AskUserQuestion, Claude's folder trust prompt),
 *   titled with its question and answered with the agent's own options.
 * The question shows once: as the title, never again as the detail.
 */
export function chatPrompt(
  menu: TerminalMenu,
  tool: { name: string; input: unknown } | null,
  planText: string | null,
): ChatPrompt {
  const isPlan =
    tool?.name === "ExitPlanMode" || /implement this plan|ready to code/i.test(menu.question ?? "")
  if (isPlan) {
    const plan = asString(asRecord(tool?.input)?.plan) ?? planText
    return { kind: "plan", title: "Plan", detail: plan, menu }
  }
  const questionTool =
    tool?.name === "AskUserQuestion" || tool?.name === "request_user_input" || tool?.name === "ask"
  const hasYes = menu.options.some((option) => /^yes\b/i.test(option.label))
  if (!questionTool && hasYes && tool) {
    return {
      kind: "permission",
      title: `Allow ${tool.name}?`,
      detail: toolSummary(tool.name, tool.input),
      menu,
    }
  }
  if (!questionTool && hasYes && PERMISSION_QUESTION.test(menu.question ?? "")) {
    return { kind: "permission", title: menu.question ?? "Allow?", detail: null, menu }
  }
  return { kind: "question", title: menu.question ?? "Question", detail: null, menu }
}

/**
 * The state a chat view shows. A menu on screen means the agent waits for the
 * user, whatever the activity record says (the folder trust prompt comes before
 * any hook). `Working` needs a sign of work: a hook, screen output or a message
 * in the transcript; before that the agent is `starting`. At its prompt
 * before a first turn it is `ready`, not `done`.
 */
export function chatState(
  record: AgentActivityRecord | null,
  hasPrompt: boolean,
  workSeen: boolean,
): ChatView["state"] {
  if (record === null || record.state === "exited") return "exited"
  if (hasPrompt) return "waiting"
  if (record.state === "working") {
    return workSeen || record.lastQualifyingOutputAt !== null ? "working" : "starting"
  }
  if (record.waitingReason === "permission" || record.waitingReason === "question") return "waiting"
  // At its prompt before a first turn: nothing is done yet.
  return record.waitingReason === "initial-prompt" || !workSeen ? "ready" : "done"
}
