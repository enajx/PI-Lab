import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import {
  useGraphAreas,
  useGraphColourBy,
  useGraphHistory,
  useGraphSubagents,
  useGraphWork,
} from "../preferences/preferences"
import { GraphScene } from "./GraphScene"
import { GraphToolbar } from "./GraphToolbar"
import type { GraphNode, GraphProject, OpenTarget } from "./graphModel"
import { useAgentGraph } from "./useAgentGraph"
import { useOpenTarget } from "./useOpenTarget"

/** What the tooltip, the card and a screen reader say about a node. */
interface Description {
  id: string
  name: string
  about: string
  projectName: string
  open: OpenTarget
}

/** Name every node once per data change; hovering only looks one up. */
function useDescriptions(graph: GraphProject[]): Map<string, Description> {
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

/** The full agent graph. It works and asks for data only while it is mounted. */
export function AgentGraphView() {
  const t = useTranslate()
  const openTarget = useOpenTarget()
  const [projectId, setProjectId] = useState<string | null>(null)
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
  const [hoveredId, setHovered] = useState<string | null>(null)
  const [chosenId, setChosen] = useState<string | null>(null)
  const hovered = hoveredId === null ? undefined : descriptions.get(hoveredId)
  const chosen = chosenId === null ? undefined : descriptions.get(chosenId)

  const host = useRef<HTMLDivElement>(null)
  const still = useRef<HTMLCanvasElement>(null)
  const moving = useRef<HTMLCanvasElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const tip = useRef<HTMLDivElement>(null)
  const scene = useRef<GraphScene | null>(null)
  const openId = (id: string) => {
    const target = descriptions.get(id)?.open
    if (target) openTarget(target)
  }
  const latestOpen = useRef(openId)
  latestOpen.current = openId

  useEffect(() => {
    if (!host.current || !still.current || !moving.current) return
    const created = new GraphScene(host.current, still.current, moving.current, {
      onHover: setHovered,
      onChoose: setChosen,
      onOpen: (id) => latestOpen.current(id),
    })
    scene.current = created
    return () => {
      scene.current = null
      created.destroy()
    }
  }, [])
  useEffect(
    () => scene.current?.setLook({ areas, colourBy, agentIds }),
    [areas, colourBy, agentIds],
  )
  // Wait for the first data, so the graph opens around everything it shows.
  useEffect(() => {
    if (!pending || graph.length > 0) scene.current?.setGraph(graph, Date.now())
  }, [graph, pending])
  // The boxes exist only while something is hovered or chosen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the ids decide whether the boxes exist
  useLayoutEffect(
    () => scene.current?.setFollowers(card.current, tip.current),
    [hoveredId, chosenId, descriptions],
  )
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      // An open menu takes the first Escape for itself.
      const menuOpen = document.documentElement.hasAttribute("data-popup-open")
      if (event.key !== "Escape" || event.defaultPrevented || menuOpen) return
      scene.current?.chooseId(null)
      scene.current?.hoverId(null)
      scene.current?.fit(500)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  return (
    <div
      ref={host}
      dir="ltr"
      data-testid="agent-graph"
      className="relative min-h-0 flex-1 select-none overflow-hidden text-xs"
    >
      <canvas ref={still} aria-hidden className="absolute inset-0 size-full" />
      <canvas
        ref={moving}
        aria-hidden
        className="absolute inset-0 size-full cursor-grab touch-none"
      />
      <NodeList
        graph={graph}
        descriptions={descriptions}
        onFocus={(id) => scene.current?.hoverId(id)}
        onChoose={(id) => scene.current?.chooseId(id)}
      />
      {error ? (
        <WindowNotice role="alert" testId="agent-graph-error" message={error.message} />
      ) : null}
      {graph.length === 0 ? (
        <p className="pointer-events-none absolute inset-0 grid place-items-center text-muted-foreground">
          {pending ? t("Loading…") : t("No sessions to show.")}
        </p>
      ) : null}
      {hovered && hoveredId !== chosenId ? (
        <div
          ref={tip}
          data-testid="agent-graph-tip"
          className="pointer-events-none absolute top-0 left-0 max-w-64 rounded-lg border border-border bg-popover px-2 py-1 text-popover-foreground shadow-md"
        >
          <NodeText node={hovered} />
        </div>
      ) : null}
      {chosen ? (
        <div
          ref={card}
          role="dialog"
          aria-label={chosen.name}
          data-testid="agent-graph-card"
          className="absolute top-0 left-0 max-w-64 rounded-lg border border-border bg-popover px-2.5 py-2 text-popover-foreground shadow-lg"
        >
          <NodeText node={chosen} />
          <button
            type="button"
            className="mt-2 cursor-pointer rounded-md bg-primary px-2 py-1 text-primary-foreground"
            onClick={() => openTarget(chosen.open)}
          >
            {t(chosen.open.kind === "project" ? "Open project" : "Open")}
          </button>
        </div>
      ) : null}
      <GraphToolbar
        projects={projects}
        projectId={projectId}
        onProject={(id) => {
          setProjectId(id)
          // Look at the whole new graph, not at the place of the last choice.
          scene.current?.chooseId(null)
          scene.current?.fit(500)
        }}
      />
    </div>
  )
}

function NodeText({ node }: { node: Description }) {
  return (
    <>
      <p dir="auto" className="truncate font-medium">
        {node.name}
      </p>
      <p dir="auto" className="truncate text-muted-foreground">
        {node.about}
      </p>
    </>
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
