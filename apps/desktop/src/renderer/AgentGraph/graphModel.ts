import { type LiveAgentStatus, liveAgentLabel } from "../../shared/agentStatus"
import type { GraphSession, PastSession } from "../../shared/clientApi"
import type { Subagent } from "../../shared/subagents"

export type AgentState = "working" | "idle" | "waiting"
/** How far back past sessions are shown. */
export const HISTORY_RANGES = ["off", "today", "week", "month", "all"] as const
export type HistoryRange = (typeof HISTORY_RANGES)[number]
export const COLOUR_CHOICES = ["state", "project", "agent"] as const
export type ColourBy = (typeof COLOUR_CHOICES)[number]
export const GRAPH_VIEWS = ["graph", "tree"] as const
export type GraphViewKind = (typeof GRAPH_VIEWS)[number]

/** What a click on Open does; a node without one has no Open button. */
export type OpenTarget =
  | { kind: "project"; projectId: string }
  | { kind: "session"; session: LiveAgentStatus; label: string }
  | { kind: "task"; projectId: string; relPath: string; taskId: string | null }
  | { kind: "chat"; chat: PastSession }

export interface GraphNode {
  id: string
  kind: "project" | "live" | "subagent" | "task" | "branch"
  name: string
  /** The node it hangs from; null for a project. */
  parentId: string | null
  /** Further nodes it is linked to, such as other agents on the same branch. */
  linkIds: string[]
  state: AgentState
  /** False when the provider does not report whether a subagent is still working. */
  stateKnown: boolean
  agentId: string
  agentLabel: string
  open: OpenTarget
}

export interface PastNode {
  id: string
  name: string
  agentLabel: string
  lastActivity: number
  chat: PastSession
}

export interface GraphProject {
  id: string
  name: string
  /** The project first, then every node after its parent. */
  nodes: GraphNode[]
  /** Newest first. */
  past: PastNode[]
}

export interface GraphOptions {
  /** One project, or null for all of them. */
  projectId: string | null
  subagents: boolean
  /** Tasks and branches. */
  work: boolean
  history: HistoryRange
}

export interface GraphSource {
  projects: { id: string; name: string }[]
  live: LiveAgentStatus[]
  details: GraphSession[]
  subagents: Subagent[]
  past: PastSession[]
  agentLabels: ReadonlyMap<string, string>
  /** Sessions that run a project's Lab manager. */
  orchestrators: ReadonlySet<string>
  orchestratorLabel: string
  now: number
}

const DAY = 24 * 60 * 60 * 1000

/** The oldest activity a range shows. Today starts at local midnight. */
export function historyStart(range: HistoryRange, now: number): number {
  if (range === "off") return Number.POSITIVE_INFINITY
  if (range === "all") return Number.NEGATIVE_INFINITY
  if (range === "today") return new Date(now).setHours(0, 0, 0, 0)
  return now - (range === "week" ? 7 : 30) * DAY
}

const STATES = { Working: "working", Waiting: "waiting", Idle: "idle" } as const

function subagentState(row: Subagent): AgentState {
  if (row.pendingDecision) return "waiting"
  return row.status === "working" ? "working" : "idle"
}

/**
 * Projects with something to show, each with its live agents and what hangs from
 * them. A single chosen project is always shown, even when nothing runs in it.
 */
export function buildGraph(source: GraphSource, options: GraphOptions): GraphProject[] {
  const details = new Map(source.details.map((row) => [row.sessionId, row]))
  const names = new Map(source.projects.map((project) => [project.id, project.name]))
  // A session can start before the project list is read again.
  for (const row of source.live)
    if (!names.has(row.projectId)) names.set(row.projectId, row.projectName)
  const from = historyStart(options.history, source.now)
  const result: GraphProject[] = []

  for (const [projectId, projectName] of names) {
    if (options.projectId !== null && options.projectId !== projectId) continue
    const root = `project:${projectId}`
    const add = (node: Omit<GraphNode, "linkIds" | "stateKnown"> & { stateKnown?: boolean }) => {
      const row: GraphNode = { linkIds: [], stateKnown: true, ...node }
      nodes.push(row)
      byId.set(row.id, row)
    }
    const nodes: GraphNode[] = []
    const byId = new Map<string, GraphNode>()
    const openProject: OpenTarget = { kind: "project", projectId }
    const plain = { state: "idle", agentId: "", agentLabel: "", open: openProject } as const
    add({ id: root, kind: "project", name: projectName, parentId: null, ...plain })

    const live = source.live.filter((row) => row.projectId === projectId)
    for (const session of live) {
      const agentLabel = source.agentLabels.get(session.agentId) ?? session.agentId
      const name = source.orchestrators.has(session.sessionId)
        ? source.orchestratorLabel
        : details.get(session.sessionId)?.title || agentLabel
      add({
        id: `live:${session.sessionId}`,
        kind: "live",
        name,
        parentId: root,
        state: STATES[liveAgentLabel(session)],
        agentId: session.agentId,
        agentLabel,
        open: { kind: "session", session, label: agentLabel },
      })
    }

    if (options.subagents) {
      // Parents come first in the feed, but a parent can finish between two reads.
      const rows = source.subagents.filter((row) => byId.has(`live:${row.sessionId}`))
      for (const row of rows.sort((a, b) => a.depth - b.depth)) {
        const owner = byId.get(`live:${row.sessionId}`)
        const parent = row.depth === 1 ? owner : byId.get(`sub:${row.parentId}`)
        if (!owner || !parent) continue
        add({
          id: `sub:${row.id}`,
          kind: "subagent",
          name: row.name,
          parentId: parent.id,
          state: subagentState(row),
          stateKnown: row.status !== "unknown" || row.pendingDecision === true,
          agentId: owner.agentId,
          agentLabel: owner.agentLabel,
          open: owner.open,
        })
      }
    }

    if (options.work) {
      const attach = (
        sessionId: string,
        node: Pick<GraphNode, "id" | "kind" | "name" | "open">,
      ) => {
        const existing = byId.get(node.id)
        if (existing) existing.linkIds.push(`live:${sessionId}`)
        else add({ ...plain, ...node, parentId: `live:${sessionId}` })
      }
      for (const { sessionId } of live) {
        const detail = details.get(sessionId)
        if (detail?.taskRelPath) {
          const { taskRelPath: relPath, taskId } = detail
          attach(sessionId, {
            id: `task:${projectId}:${relPath}:${taskId ?? ""}`,
            kind: "task",
            name: taskId ? `#id/${taskId}` : (relPath.split("/").at(-1) ?? relPath),
            open: { kind: "task", projectId, relPath, taskId },
          })
        }
        if (detail?.branch)
          attach(sessionId, {
            id: `branch:${projectId}:${detail.branch}`,
            kind: "branch",
            name: detail.branch,
            open: openProject,
          })
      }
    }

    const past = source.past
      .filter((chat) => chat.projectId === projectId && chat.lastActivity >= from)
      .sort((a, b) => b.lastActivity - a.lastActivity)
      .map((chat) => ({
        id: `past:${chat.chatId}`,
        name: chat.title,
        agentLabel: chat.agentLabel,
        lastActivity: chat.lastActivity,
        chat,
      }))
    if (live.length > 0 || past.length > 0 || options.projectId !== null)
      result.push({ id: projectId, name: projectName, nodes, past })
  }
  return result
}

/** Changes only when nodes or links do, so a state change never moves the graph. */
export function graphShape(projects: GraphProject[]): string {
  return JSON.stringify(
    projects.map((project) => [
      project.id,
      project.name,
      project.nodes.map((node) => [node.id, node.parentId, ...node.linkIds]),
      project.past.map((node) => node.id),
    ]),
  )
}
