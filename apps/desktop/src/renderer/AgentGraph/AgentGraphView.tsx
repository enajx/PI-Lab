import { type KeyboardEvent, useEffect, useRef, useState } from "react"
import { SegmentedToggle } from "../components/SegmentedToggle"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import {
  useGraphAreas,
  useGraphColourBy,
  useGraphHistory,
  useGraphSubagents,
  useGraphViewKind,
  useGraphWork,
} from "../preferences/preferences"
import { AgentTree } from "./AgentTree"
import { GraphCanvas, type GraphHandle } from "./GraphCanvas"
import { GraphToolbar } from "./GraphToolbar"
import type { GraphProject } from "./graphModel"
import { useAgentGraph } from "./useAgentGraph"
import { type Description, useDescriptions } from "./useDescriptions"
import { useOpenTarget } from "./useOpenTarget"

/** The full agent graph, free or as a tree. It works and asks for data only while it is mounted. */
export function AgentGraphView() {
  const t = useTranslate()
  const openTarget = useOpenTarget()
  const [projectId, setProjectId] = useState<string | null>(null)
  const [view, setView] = useGraphViewKind()
  const [subagents] = useGraphSubagents()
  const [work] = useGraphWork()
  const [areas] = useGraphAreas()
  const [history] = useGraphHistory()
  const [colourBy] = useGraphColourBy()
  const { graph, projects, agentIds, pending, error } = useAgentGraph({
    projectId,
    subagents,
    work,
    history,
  })
  const descriptions = useDescriptions(graph)
  const shown = useRef<GraphHandle>(null)

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      // An open menu takes the first Escape for itself.
      const menuOpen = document.documentElement.hasAttribute("data-popup-open")
      if (event.key !== "Escape" || event.defaultPrevented || menuOpen) return
      shown.current?.chooseId(null)
      shown.current?.hoverId(null)
      shown.current?.fit(500)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const Body = view === "tree" ? AgentTree : GraphCanvas
  return (
    <div
      dir="ltr"
      data-testid="agent-graph"
      className="relative min-h-0 flex-1 select-none overflow-hidden text-xs"
    >
      <Body
        ref={shown}
        graph={graph}
        pending={pending}
        descriptions={descriptions}
        areas={areas}
        colourBy={colourBy}
        agentIds={agentIds}
        onOpen={openTarget}
      />
      <NodeList
        graph={graph}
        descriptions={descriptions}
        onFocus={(id) => shown.current?.hoverId(id)}
        onChoose={(id) => shown.current?.chooseId(id)}
      />
      {error ? (
        <WindowNotice role="alert" testId="agent-graph-error" message={error.message} />
      ) : null}
      {graph.length === 0 ? (
        <p className="pointer-events-none absolute inset-0 grid place-items-center text-muted-foreground">
          {pending ? t("Loading…") : t("No sessions to show.")}
        </p>
      ) : null}
      <div className="absolute top-3 left-3">
        <SegmentedToggle
          testIdPrefix="agent-graph-view"
          selected={view}
          options={[
            { value: "graph", label: t("Graph") },
            { value: "tree", label: t("Tree") },
          ]}
          onSelect={setView}
        />
      </div>
      <GraphToolbar
        projects={projects}
        projectId={projectId}
        onProject={(id) => {
          setProjectId(id)
          // Look at the whole new graph, not at the place of the last choice.
          shown.current?.chooseId(null)
          shown.current?.fit(500)
        }}
      />
    </div>
  )
}

/**
 * The same nodes for the keyboard and screen readers: one Tab stop, arrows to
 * move, Enter to choose. The canvas highlights the focused one. Past sessions
 * are left out, because each project lists its own.
 */
function NodeList({
  graph,
  descriptions,
  onFocus,
  onChoose,
}: {
  graph: GraphProject[]
  descriptions: Map<string, Description>
  onFocus: (id: string | null) => void
  onChoose: (id: string) => void
}) {
  const t = useTranslate()
  const [current, setCurrent] = useState(0)
  const nodes = graph.flatMap((project) => project.nodes)
  const active = Math.min(current, nodes.length - 1)
  const move = (event: KeyboardEvent<HTMLUListElement>) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key]
    if (!step || nodes.length === 0) return
    event.preventDefault()
    const next = (active + step + nodes.length) % nodes.length
    event.currentTarget.querySelectorAll("button")[next]?.focus()
  }
  return (
    <ul aria-label={t("Agents")} className="sr-only" onKeyDown={move}>
      {nodes.map((node, index) => {
        const text = descriptions.get(node.id)
        return (
          <li key={node.id}>
            <button
              type="button"
              tabIndex={index === active ? 0 : -1}
              onFocus={() => {
                setCurrent(index)
                onFocus(node.id)
              }}
              onBlur={() => onFocus(null)}
              onClick={() => onChoose(node.id)}
            >
              {node.kind === "project"
                ? `${text?.name}, ${text?.about}`
                : `${text?.name}, ${text?.about}, ${text?.projectName}`}
            </button>
          </li>
        )
      })}
    </ul>
  )
}
