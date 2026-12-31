import { useMemo } from "react"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"
import type { GraphNode, GraphProject, OpenTarget } from "./graphModel"

/** What the tooltip, the card and a screen reader say about a node. */
export interface Description {
  id: string
  name: string
  about: string
  projectName: string
  open: OpenTarget
}

/** Name every node once per data change; hovering only looks one up. */
export function useDescriptions(graph: GraphProject[]): Map<string, Description> {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  return useMemo(() => {
    const date = new Intl.DateTimeFormat(language, { dateStyle: "medium" })
    const state = (node: GraphNode) => {
      if (!node.stateKnown) return t("Activity unknown")
      return t({ working: "Working", idle: "Idle", waiting: "Waiting" }[node.state])
    }
    const count = (total: number, one: string, many: string) =>
      `${total} ${t(total === 1 ? one : many)}`
    const about = (node: GraphNode, project: GraphProject): string => {
      if (node.kind === "task") return t("Task")
      if (node.kind === "branch") return t("Git branch")
      if (node.kind === "live")
        // A session without a title is already named after its agent.
        return node.name === node.agentLabel ? state(node) : `${state(node)} · ${node.agentLabel}`
      if (node.kind === "subagent") return `${state(node)} · ${node.agentLabel} · ${t("Subagent")}`
      const live = project.nodes.filter((other) => other.kind === "live").length
      const past = project.past.length
      const agents = count(live, "agent", "agents")
      return past ? `${agents} · ${count(past, "past session", "past sessions")}` : agents
    }
    return new Map(
      graph.flatMap((project) => [
        ...project.nodes.map((node): [string, Description] => [
          node.id,
          {
            id: node.id,
            name: node.name,
            about: about(node, project),
            projectName: project.name,
            open: node.open,
          },
        ]),
        ...project.past.map((past): [string, Description] => [
          past.id,
          {
            id: past.id,
            name: past.name,
            about: `${t("Past session")} · ${past.agentLabel} · ${date.format(past.lastActivity)}`,
            projectName: project.name,
            open: { kind: "chat", chat: past.chat },
          },
        ]),
      ]),
    )
  }, [graph, language, t])
}
