import { type UseQueryResult, useQueries, useQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import { useTranslate } from "../i18n/language"
import { useAgentStatus } from "../routes/_shell/-ProjectActivity"
import { readLab } from "../routes/_shell/science/components/LabManager/projectLab"
import { useTRPC } from "../trpc/react"
import { buildGraph, type GraphOptions, type GraphProject } from "./graphModel"

/** One list from a query per project. Failures stay visible beside the rows that loaded. */
function combineRows<Row>(results: UseQueryResult<Row[], { message: string }>[]) {
  return {
    rows: results.flatMap((result) => result.data ?? []),
    error: results.find((result) => result.error)?.error ?? null,
    pending: results.some((result) => result.isPending),
  }
}

/**
 * The data behind the graph on this computer. Everything except the shared live
 * status is requested only while the graph is mounted, and the repeated requests
 * pause while the window is hidden.
 */
export function useAgentGraph({ projectId, subagents, work, history }: GraphOptions) {
  const t = useTranslate()
  const trpc = useTRPC()
  const status = useAgentStatus()
  const projects = useQuery(trpc.projects.list.queryOptions())
  const agents = useQuery(trpc.agents.list.queryOptions())
  const inScope = (id: string) => projectId === null || projectId === id
  const liveProjects = [...new Set(status.data?.map((row) => row.projectId))].filter(inScope)
  const details = useQuery(
    trpc.chat.graphSessions.queryOptions(
      { branches: work },
      {
        enabled: liveProjects.length > 0,
        staleTime: 0,
        refetchInterval: 5000,
        // Keep the names while the branches are read.
        placeholderData: (previous) => previous,
      },
    ),
  )
  const children = useQueries({
    queries: (subagents ? liveProjects : []).map((id) =>
      trpc.sessions.subagents.queryOptions(
        { projectId: id },
        { staleTime: 0, refetchInterval: 2500 },
      ),
    ),
    combine: combineRows,
  })
  const past = useQueries({
    queries: (history === "off" ? [] : (projects.data ?? []))
      .filter((project) => inScope(project.id))
      .map((project) =>
        trpc.chat.pastSessions.queryOptions(
          { projectId: project.id },
          { staleTime: 0, refetchInterval: 10_000 },
        ),
      ),
    combine: combineRows,
  })

  const graph = useMemo(
    (): GraphProject[] =>
      buildGraph(
        {
          // By name, so the graph looks the same each time it opens.
          projects: [...(projects.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
          live: status.data ?? [],
          details: details.data ?? [],
          subagents: children.rows,
          past: past.rows,
          agentLabels: new Map(agents.data?.map((agent) => [agent.id, agent.label])),
          orchestrators: new Set(
            status.data?.flatMap((row) => readLab(row.projectId)?.sessionId ?? []),
          ),
          orchestratorLabel: t("Orchestrator"),
          now: Date.now(),
        },
        { projectId, subagents, work, history },
      ),
    [
      projects.data,
      status.data,
      details.data,
      children.rows,
      past.rows,
      agents.data,
      t,
      projectId,
      subagents,
      work,
      history,
    ],
  )
  return {
    graph,
    projects: projects.data ?? [],
    agentIds: useMemo(() => agents.data?.map((agent) => agent.id) ?? [], [agents.data]),
    pending: status.data === undefined || projects.isPending || past.pending,
    error:
      status.error ??
      projects.error ??
      agents.error ??
      details.error ??
      children.error ??
      past.error,
  }
}
