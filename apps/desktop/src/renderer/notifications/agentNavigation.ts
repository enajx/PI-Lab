import type { AgentSessionOrigin } from "@pi-lab/local-db"
import type { useNavigate } from "@tanstack/react-router"
import { projectRoute } from "../machines/projectRoute"

/** The router's navigate function, as returned by `useNavigate()`. */
export type Navigate = ReturnType<typeof useNavigate>

/** A live agent to open with its tab focused. */
export interface AgentTarget {
  machineId?: string
  projectId: string
  /** Null only for LaTeX Editor and Analysis agents (see {@link agentCanOpen}). */
  workspaceId: string | null
  sessionId: string
  agentId: string
  /** The view the agent was started from. */
  origin: AgentSessionOrigin
  /** The tab label; the agent id is used when there is none. */
  label?: string
}

/**
 * Open the view an agent was started from with that agent's tab focused. A LaTeX
 * Editor agent opens that view on the agent's project, with the tab in its session
 * panel. Any other agent (Project view, Analysis, Tasks, a routine) opens the project
 * view, which attaches the session once per `requestId` (a new id per request, so a
 * repeated request for the same agent focuses it again). Throws for an agent that
 * {@link agentCanOpen} rejects.
 */
export function navigateToAgent(navigate: Navigate, target: AgentTarget, requestId: string): void {
  if (!target.machineId && target.origin === "latex") {
    void navigate({
      to: "/science/latex",
      search: {
        projectId: target.projectId,
        sessionId: target.sessionId,
        agentId: target.agentId,
        agentLabel: target.label ?? target.agentId,
      },
    })
    return
  }
  if (!target.machineId && !agentCanOpen(target)) {
    throw new Error(`Agent session ${target.sessionId} has no workspace to open`)
  }
  navigateToProjectAgent(navigate, target, requestId)
}

/** The Project view address that attaches an agent's session and focuses its tab. */
export function projectAgentAddress(target: Omit<AgentTarget, "origin">, requestId: string) {
  return {
    ...projectRoute(target.machineId ?? null, target.projectId),
    search: {
      notificationId: requestId,
      notificationKind: "agent" as const,
      notificationSessionId: target.sessionId,
      notificationWorkspaceId: target.workspaceId ?? undefined,
      notificationAgentId: target.agentId,
      notificationLabel: target.label,
    },
  }
}

/** Open the exact agent tab in Project view, including sessions started from other views. */
export function navigateToProjectAgent(
  navigate: Navigate,
  target: Omit<AgentTarget, "origin">,
  requestId: string,
): void {
  void navigate(projectAgentAddress(target, requestId))
}

/**
 * Whether an agent can be opened. A LaTeX Editor agent opens in that view, and an
 * Analysis agent has always been listed without a workspace; others need one.
 */
export function agentCanOpen(target: Pick<AgentTarget, "origin" | "workspaceId">): boolean {
  return target.origin === "latex" || target.origin === "analysis" || target.workspaceId !== null
}
