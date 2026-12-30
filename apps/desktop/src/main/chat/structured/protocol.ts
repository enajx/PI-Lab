import type { TranscriptEvent } from "../events"

export interface Reaction {
  type: "reaction"
  id: string
  at: number
  /** Stored item id including the role prefix. */
  target: string
  emoji: string
}

export interface Message {
  reaction?: { target: string; quote?: string }
  id: string
  text: string
}
export interface Choice {
  id: string
  label: string
  description?: string
}
export interface Question {
  id: string
  text: string
  options: Choice[]
  multiple?: boolean
  secret?: boolean
  freeText?: boolean
}
export interface Prompt {
  type: "prompt"
  id: string
  /** Provider child that owns this request. The parent connection still carries the answer. */
  childConversationId?: string
  kind: "question" | "permission" | "plan"
  title: string
  detail: string | null
  options: Choice[]
  questions?: Question[]
}
export interface Answer {
  choice?: string
  answers?: Record<string, string[]>
  feedback?: string
}
export interface Controls {
  model?: string
  mode?: string
  permission?: string
}
/** Account limits stay in the live session. Reset timestamps are milliseconds since epoch. */
export interface PlanWindow {
  used: number
  resetsAt?: number
}
export interface PlanLimits {
  session?: PlanWindow
  weekly?: PlanWindow
}
export interface Goal {
  objective: string
  status: string
  /** Only Codex counts these. */
  tokensUsed?: number
  timeUsedSeconds?: number
  tokenBudget?: number | null
}
export type GoalCommand =
  | { action: "set"; objective: string; tokenBudget?: number }
  | { action: "pause" | "resume" | "clear" }
/** Text and thinking events replace the item with the same id, including while streaming. */
export type Event =
  | TranscriptEvent
  | Reaction
  | Prompt
  | { type: "resolved"; id: string }
  | { type: "conversation"; id: string }
  | { type: "started"; turnId: string }
  | {
      type: "ended"
      turnId: string
      reason: "completed" | "interrupted" | "failed"
      error?: string
    }
  | { type: "usage"; input: number; output: number; context?: number; limit?: number }
  | { type: "limits"; limits: PlanLimits }
  | { type: "compact"; id: string; at: number }
  | { type: "goal"; goal: Goal | null }
  | {
      type: "controls"
      current: Controls
      models?: Choice[]
      modes?: Choice[]
      permissions?: Choice[]
      /** The agent can work towards a goal until it is met. */
      goals?: true
    }
  | { type: "error"; message: string }
  | { type: "closed"; message: string }
  | { type: "queue"; messages: Message[] }
export type Emit = (event: Event) => void
export interface Launch {
  projectContext?: string
  agentChatReactions?: boolean
  react?: (emoji: string) => void
  executable: string
  cwd: string
  env: NodeJS.ProcessEnv
  resume?: string
  /** The goal saved with a resumed session. */
  goal?: Goal | null
  expectHistory?: boolean
  controls: Controls
  authArgs?: string[]
  auth: "subscription" | "api-key" | "shell" | "other-provider"
  provider?: string
  providerUrl?: string
}
export type ChildInput = (text: string) => Promise<void>
/** A start returns the turn id as soon as accepted. Completion arrives separately. */
export interface Adapter {
  start(message: Message): Promise<string>
  steer(turnId: string, message: Message): Promise<void>
  interrupt(turnId: string): Promise<void>
  answer(id: string, answer: Answer): Promise<void>
  configure(controls: Controls): Promise<void>
  childInput?(childId: string, parentId: string): Promise<ChildInput | null>
  /** Returns the message to send when the agent takes goals as a chat command. */
  goal?(command: GoalCommand): Promise<string | undefined>
  close(): Promise<void>
}
