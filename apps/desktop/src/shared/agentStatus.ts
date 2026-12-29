import type { AgentSessionOrigin } from "@pi-lab/local-db"
import type { WaitingReason } from "../main/activity/types"

/** Live state used by project indicators, the title bar and the waiting-agent shortcuts. */
export interface LiveAgentStatus {
  sessionId: string
  projectId: string
  projectName: string
  agentId: string
  /** The workspace the agent runs in; null for a session without one. */
  workspaceId: string | null
  /** The view the agent was started from; it decides which view opens the agent. */
  origin: AgentSessionOrigin
  state: "working" | "waiting"
  /** Why a waiting agent waits; left out while it works. */
  waitingReason?: WaitingReason
  /** When a waiting agent last worked, in epoch ms. Older servers omit this. */
  lastActiveAt?: number
}

/** Older status feeds omit the reason. A known idle or completed turn needs no answer. */
export function needsAgentInput(session: {
  state: string
  waitingReason?: WaitingReason | null
}): boolean {
  return (
    session.state === "waiting" &&
    (session.waitingReason === "permission" ||
      session.waitingReason === "question" ||
      session.waitingReason === undefined)
  )
}

/** Keep the live session list and graph consistent when a turn has finished. */
export function liveAgentLabel(session: LiveAgentStatus): "Working" | "Waiting" | "Idle" {
  if (session.state === "working") return "Working"
  return needsAgentInput(session) ? "Waiting" : "Idle"
}
