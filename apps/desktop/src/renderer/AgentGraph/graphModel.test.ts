import { expect, test } from "vitest"
import type { LiveAgentStatus } from "../../shared/agentStatus"
import type { PastSession } from "../../shared/clientApi"
import { buildGraph, type GraphOptions, type GraphSource, graphShape } from "./graphModel"

const NOW = new Date(2026, 5, 15, 12).getTime()
const HOUR = 60 * 60 * 1000

function session(sessionId: string, projectId: string, rest: Partial<LiveAgentStatus>) {
  return {
    sessionId,
    projectId,
    projectName: projectId.toUpperCase(),
    agentId: "codex",
    workspaceId: null,
    origin: "project",
    state: "working",
    ...rest,
  } satisfies LiveAgentStatus
}
function chat(chatId: string, projectId: string, hoursAgo: number): PastSession {
  const lastActivity = NOW - hoursAgo * HOUR
  const agent = { agentId: "codex", agentLabel: "Codex" }
  return { chatId, projectId, title: `Chat ${chatId}`, ...agent, lastActivity, savedSize: 1 }
}
const source: GraphSource = {
  projects: [
    { id: "a", name: "Alpha" },
    { id: "b", name: "Beta" },
    { id: "quiet", name: "Quiet" },
  ],
  live: [
    session("one", "a", {}),
    session("two", "a", { state: "waiting", waitingReason: "permission" }),
    session("three", "b", { state: "waiting", waitingReason: "turn-complete" }),
  ],
  details: [
    { sessionId: "one", title: "Fit the model", taskRelPath: "TODO.md", taskId: "4", branch: "x" },
    { sessionId: "two", title: null, taskRelPath: null, taskId: null, branch: "x" },
  ],
  subagents: [
    { id: "g", parentId: "b", sessionId: "one", name: "Green", depth: 2, status: "unknown" },
    { id: "b", parentId: "one", sessionId: "one", name: "Blue", depth: 1, status: "working" },
    { id: "lost", parentId: "gone", sessionId: "one", name: "Lost", depth: 2, status: "idle" },
    { id: "z", parentId: "ended", sessionId: "ended", name: "Old", depth: 1, status: "idle" },
  ],
  past: [chat("old", "a", 24 * 40), chat("new", "a", 2), chat("week", "a", 24 * 5)],
  agentLabels: new Map([["codex", "Codex"]]),
  orchestrators: new Set(["three"]),
  orchestratorLabel: "Orchestrator",
  now: NOW,
}
const options: GraphOptions = { projectId: null, subagents: true, work: false, history: "off" }
const nodes = (change: Partial<GraphOptions>) =>
  buildGraph(source, { ...options, ...change }).flatMap((project) => project.nodes)

test("shows every project with live agents, their names and states", () => {
  expect(buildGraph(source, options).map((project) => project.name)).toEqual(["Alpha", "Beta"])
  const live = nodes({}).filter((node) => node.kind === "live")
  expect(live.map((node) => [node.name, node.state])).toEqual([
    ["Fit the model", "working"],
    ["Codex", "waiting"],
    ["Orchestrator", "idle"],
  ])
})

test("hangs subagents from their confirmed parent and drops rows without one", () => {
  const rows = nodes({}).filter((node) => node.kind === "subagent")
  expect(rows.map((node) => [node.name, node.parentId, node.state, node.stateKnown])).toEqual([
    ["Blue", "live:one", "working", true],
    ["Green", "sub:b", "idle", false],
  ])
  expect(nodes({ subagents: false }).some((node) => node.kind === "subagent")).toBe(false)
})

test("agents on the same branch share one node", () => {
  const work = nodes({ work: true }).filter((node) => ["task", "branch"].includes(node.kind))
  expect(work.map((node) => [node.name, node.parentId, node.linkIds])).toEqual([
    ["#id/4", "live:one", []],
    ["x", "live:one", ["live:two"]],
  ])
})

test("history ranges keep the newest sessions first", () => {
  const past = (history: GraphOptions["history"]) =>
    buildGraph(source, { ...options, history }).flatMap((p) => p.past.map((node) => node.name))
  expect(past("off")).toEqual([])
  expect(past("today")).toEqual(["Chat new"])
  expect(past("week")).toEqual(["Chat new", "Chat week"])
  expect(past("month")).toEqual(["Chat new", "Chat week"])
  expect(past("all")).toEqual(["Chat new", "Chat week", "Chat old"])
})

test("one chosen project is shown even when nothing runs in it", () => {
  const graph = buildGraph(source, { ...options, projectId: "quiet" })
  expect(graph.map((project) => [project.name, project.nodes.length])).toEqual([["Quiet", 1]])
})

test("a state change keeps the shape, a new agent changes it", () => {
  const before = graphShape(buildGraph(source, options))
  const idle = source.live.map((row) => ({ ...row, state: "working" as const }))
  expect(graphShape(buildGraph({ ...source, live: idle }, options))).toBe(before)
  const more = [...source.live, session("four", "b", {})]
  expect(graphShape(buildGraph({ ...source, live: more }, options))).not.toBe(before)
})
