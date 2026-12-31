import { cn } from "@pi-lab/ui"
import {
  ArrowUp,
  Check,
  CircleDashed,
  Folder,
  GitBranch,
  ListChecks,
  LoaderCircle,
  Minus,
  X,
} from "lucide-react"
import {
  memo,
  type PointerEvent,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useTranslate } from "../i18n/language"
import type { GraphBodyProps } from "./GraphCanvas"
import {
  agentColour,
  areaColour,
  blend,
  type GraphColours,
  readGraphColours,
  watchTheme,
} from "./graphColours"
import type { ColourBy, GraphNode, GraphProject, PastNode } from "./graphModel"
import { NodeText } from "./NodeText"
import {
  CELL,
  layoutTrees,
  PAST_CELL,
  relatives,
  type TreeEdge,
  type TreeLayout,
  treeScale,
} from "./treeLayout"

/** Free space around the tree. The view switch and the filter sit at the top. */
const MARGIN = { top: 84, side: 20, bottom: 20 }
const DOUBLE_CLICK_MS = 450
const DAY = 24 * 60 * 60 * 1000

interface Look {
  colours: GraphColours
  colourBy: ColourBy
  agentIds: string[]
  /** Each project's place in the list of colours. */
  projectHues: ReadonlyMap<string, number>
}

const isAgent = (node: GraphNode) => node.kind === "live" || node.kind === "subagent"

function hueOf(look: Look, projectId: string, agentId: string): string {
  const { colours, colourBy } = look
  if (colourBy === "state") return colours.working
  const place =
    colourBy === "project" ? look.projectHues.get(projectId) : look.agentIds.indexOf(agentId)
  return colours.hues[place ?? -1] ?? colours.soft
}

function useGraphColours(): GraphColours {
  const [colours, setColours] = useState(readGraphColours)
  useEffect(() => watchTheme(() => setColours(readGraphColours())), [])
  return colours
}

/** The state of a node as a small round icon. */
function NodeIcon({ node, projectId, look }: { node: GraphNode; projectId: string; look: Look }) {
  const { colours, colourBy } = look
  const hue = hueOf(look, projectId, node.agentId)
  const disc = "grid size-5 shrink-0 place-items-center rounded-full"
  const onDisc = { color: colours.background }
  if (node.kind === "project")
    return (
      <span
        className={disc}
        style={{ ...onDisc, background: colourBy === "project" ? hue : colours.ink }}
      >
        <Folder className="size-3" strokeWidth={2.4} />
      </span>
    )
  if (!isAgent(node)) {
    const Icon = node.kind === "task" ? ListChecks : GitBranch
    return <Icon className="size-4" style={{ color: colours.soft }} />
  }
  if (!node.stateKnown) return <CircleDashed className="size-5" style={{ color: colours.soft }} />
  const colour = agentColour(colours, colourBy, hue, node.state)
  if (node.state === "working")
    return (
      <LoaderCircle
        className="size-5 animate-spin motion-reduce:animate-none"
        strokeWidth={2.4}
        style={{ color: colour }}
      />
    )
  if (node.state === "waiting")
    return (
      <span
        className={cn(disc, "font-bold text-[13px] leading-none")}
        style={{
          ...onDisc,
          background: colour,
          boxShadow:
            colourBy === "state"
              ? undefined
              : `0 0 0 2px ${colours.background}, 0 0 0 3.5px ${colours.waiting}`,
        }}
      >
        !
      </span>
    )
  const quiet = colourBy === "state" ? colours.soft : colour
  return (
    <span className={cn(disc, "border-[1.5px]")} style={{ color: quiet, borderColor: quiet }}>
      <Minus className="size-3" strokeWidth={2.6} />
    </span>
  )
}

function PastIcon({ past, colours, now }: { past: PastNode; colours: GraphColours; now: number }) {
  const days = (now - past.lastActivity) / DAY
  return (
    <span
      className="grid size-3.5 place-items-center rounded-full"
      style={{
        background: colours.past[days <= 7 ? 0 : days <= 30 ? 1 : 2],
        color: colours.background,
      }}
    >
      <Check className="size-2.5" strokeWidth={3.4} />
    </span>
  )
}

/** A small arrowhead where a line reaches the icon below. */
function arrow(edge: TreeEdge, layout: TreeLayout): string {
  const end = layout.places.get(edge.to)
  return end ? `M${end.x - 4} ${end.y - 20}L${end.x} ${end.y - 15}L${end.x + 4} ${end.y - 20}` : ""
}

/** Lines, icons and names: all of them, or only the lit ones. */
const TreeLayer = memo(function TreeLayer({
  graph,
  layout,
  look,
  lit,
}: {
  graph: GraphProject[]
  layout: TreeLayout
  look: Look
  lit: ReadonlySet<string> | null
}) {
  const { colours } = look
  const now = Date.now()
  const shown = (id: string) => lit === null || lit.has(id)
  const edges = layout.edges.filter((edge) => shown(edge.from) && shown(edge.to))
  const lines = (extra: boolean) =>
    edges.flatMap((edge) => (edge.extra === extra ? [edge.path] : [])).join("")
  const arrows = lit
    ? edges.flatMap((edge) => (edge.to.startsWith("past:") ? [] : [arrow(edge, layout)])).join("")
    : ""
  return (
    <>
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 overflow-visible"
        width={layout.width}
        height={layout.height}
        fill="none"
        stroke={lit ? colours.working : blend(colours.background, colours.soft, 0.5)}
        strokeWidth={lit ? 2 : 1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={lines(false)} />
        <path d={lines(true)} strokeDasharray="1.5 5" />
        <path d={arrows} />
      </svg>
      {graph.map((project) => (
        <div key={project.id}>
          {project.nodes.map((node) => {
            const place = layout.places.get(node.id)
            if (!place || !shown(node.id)) return null
            const strong =
              node.kind === "project" || (isAgent(node) && node.state !== "idle") || lit !== null
            return (
              <div
                key={node.id}
                data-node={node.id}
                className="absolute flex cursor-pointer gap-1"
                style={{
                  left: place.x - CELL.left,
                  top: place.y - CELL.left,
                  width: CELL.left + CELL.right - 10,
                }}
              >
                <span className="grid size-7 shrink-0 place-items-center">
                  <NodeIcon node={node} projectId={project.id} look={look} />
                </span>
                <span
                  dir="auto"
                  className={cn(
                    "wrap-anywhere mt-1.5 line-clamp-2 min-w-0 text-left text-xs leading-4",
                    node.kind === "project" && "font-medium",
                  )}
                  style={{ color: strong ? colours.ink : colours.soft }}
                >
                  {node.name}
                </span>
              </div>
            )
          })}
          {project.past.map((past) => {
            const place = layout.places.get(past.id)
            if (!place || !shown(past.id)) return null
            return (
              <div
                key={past.id}
                data-node={past.id}
                className="absolute grid size-7 cursor-pointer place-items-center"
                style={{ left: place.x - PAST_CELL.left, top: place.y - PAST_CELL.left }}
              >
                <PastIcon past={past} colours={colours} now={now} />
              </div>
            )
          })}
        </div>
      ))}
    </>
  )
})

const nodeAt = (target: EventTarget): string | null =>
  target instanceof Element
    ? (target.closest<HTMLElement>("[data-node]")?.dataset.node ?? null)
    : null

/**
 * The same sessions as trees from top to bottom: a project, its agents, then
 * their subagents, tasks and branches. Choosing one lights the way to it. Only
 * the rings of working agents move, and the browser stops them in a hidden window.
 */
export function AgentTree({
  ref,
  graph,
  descriptions,
  areas,
  colourBy,
  agentIds,
  onOpen,
}: GraphBodyProps) {
  const t = useTranslate()
  const colours = useGraphColours()
  const [hoveredId, setHovered] = useState<string | null>(null)
  const [chosenId, setChosen] = useState<string | null>(null)
  const [onlyWaiting, setOnlyWaiting] = useState(false)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const hovered = hoveredId === null ? undefined : descriptions.get(hoveredId)
  const chosen = chosenId === null ? undefined : descriptions.get(chosenId)

  const surface = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const tip = useRef<HTMLDivElement>(null)
  const camera = useRef({ x: 0, y: 0, zoom: 1 })
  /** The user moved the view, so new agents must not move it again. */
  const moved = useRef(false)
  const press = useRef<{
    x: number
    y: number
    id: string | null
    dragging: boolean
    camera: { x: number; y: number }
  } | null>(null)
  const lastClick = useRef<{ time: number; x: number; y: number; id: string } | null>(null)

  const free = {
    width: size.width - 2 * MARGIN.side,
    height: size.height - MARGIN.top - MARGIN.bottom,
  }
  const layout = useMemo(
    () => layoutTrees(graph, free.width, free.height),
    [graph, free.width, free.height],
  )
  const hues = useRef(new Map<string, number>())
  const look = useMemo((): Look => {
    // A project keeps its colour while the view is open.
    for (const { id } of graph) if (!hues.current.has(id)) hues.current.set(id, hues.current.size)
    return { colours, colourBy, agentIds, projectHues: hues.current }
  }, [colours, colourBy, agentIds, graph])

  const nodes = useMemo(
    () => new Map(graph.flatMap((project) => project.nodes.map((node) => [node.id, node]))),
    [graph],
  )
  const agents = [...nodes.values()].filter(isAgent)
  const waiting = agents.filter((node) => node.state === "waiting").map((node) => node.id)
  const filtered = onlyWaiting && waiting.length > 0
  const focusId = hovered?.id ?? chosen?.id
  const waitingKey = filtered ? waiting.join("\n") : ""
  const lit = useMemo(() => {
    if (focusId !== undefined) return relatives(graph, [focusId], true)
    return waitingKey ? relatives(graph, waitingKey.split("\n"), false) : null
  }, [graph, focusId, waitingKey])

  /** Put the card and the tooltip beside their nodes, inside the view. */
  const placeBoxes = () => {
    const { x, y, zoom } = camera.current
    for (const [box, id] of [
      [card.current, chosenId],
      [tip.current, hoveredId],
    ] as const) {
      const at = id === null ? undefined : layout.places.get(id)
      if (!box || !at) continue
      const cell = id !== null && nodes.has(id) ? CELL : PAST_CELL
      const left = x + at.x * zoom - 20
      const below = y + (at.y + cell.below) * zoom + 6
      const above = y + (at.y - CELL.left) * zoom - 6 - box.offsetHeight
      const top = below + box.offsetHeight > size.height - 8 ? above : below
      const inside = (value: number, room: number) => Math.max(8, Math.min(room - 8, value))
      box.style.transform = `translate(${Math.round(inside(left, size.width - box.offsetWidth))}px, ${Math.round(inside(top, size.height - box.offsetHeight))}px)`
    }
  }
  /** Put the tree where the camera says. */
  const place = (duration: number) => {
    const { x, y, zoom } = camera.current
    if (!stage.current) return
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    stage.current.style.transition =
      duration > 0 && !still ? `transform ${duration}ms cubic-bezier(0.2, 0.8, 0.2, 1)` : "none"
    stage.current.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`
    placeBoxes()
  }
  const fit = (duration: number) => {
    const zoom = treeScale(layout, free.width, free.height)
    camera.current = { x: (size.width - layout.width * zoom) / 2, y: MARGIN.top, zoom }
    moved.current = false
    place(duration)
  }
  /** Bring a node near the edge into view, with room for its card. */
  const reveal = (id: string, duration: number) => {
    const at = layout.places.get(id)
    if (!at) return
    const { zoom } = camera.current
    const x = camera.current.x + at.x * zoom
    const y = camera.current.y + at.y * zoom
    if (x > 30 && x < size.width - 160 && y > MARGIN.top && y < size.height - 140) return
    moved.current = true
    camera.current = { x: size.width / 2 - at.x * zoom, y: size.height / 2 - at.y * zoom, zoom }
    place(duration)
  }
  const choose = (id: string | null) => {
    setChosen(id)
    if (id !== null) reveal(id, 350)
  }
  /** After a new layout, keep the chosen node, or the one nearest the middle, where it was. */
  const holdStill = (before: TreeLayout) => {
    const { x, y, zoom } = camera.current
    const away = ({ x: atX, y: atY }: { x: number; y: number }) =>
      Math.hypot(x + atX * zoom - size.width / 2, y + atY * zoom - size.height / 2)
    const kept = [...before.places].filter(([id]) => layout.places.has(id))
    const [anchor] =
      kept.find(([id]) => id === chosen?.id) ??
      kept.reduce<(typeof kept)[number] | []>(
        (best, one) => (best[1] && away(best[1]) <= away(one[1]) ? best : one),
        [],
      )
    const from = anchor === undefined ? undefined : before.places.get(anchor)
    const to = anchor === undefined ? undefined : layout.places.get(anchor)
    if (from && to)
      camera.current = { x: x + (from.x - to.x) * zoom, y: y + (from.y - to.y) * zoom, zoom }
    place(0)
    if (chosen) reveal(chosen.id, 0)
  }
  useImperativeHandle(ref, () => ({ hoverId: setHovered, chooseId: choose, fit }))

  useLayoutEffect(() => {
    const element = surface.current
    if (!element) return
    const measure = () => {
      const { width, height } = element.getBoundingClientRect()
      setSize({ width, height })
    }
    measure()
    const sizes = new ResizeObserver(measure)
    sizes.observe(element)
    return () => sizes.disconnect()
  }, [])
  const shownLayout = useRef(layout)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new layout or size moves the view
  useLayoutEffect(() => {
    if (moved.current || chosen) holdStill(shownLayout.current)
    else fit(0)
    shownLayout.current = layout
  }, [layout, size])
  // biome-ignore lint/correctness/useExhaustiveDependencies: the ids decide whether the boxes exist
  useLayoutEffect(placeBoxes, [hoveredId, chosenId, descriptions])
  // The card can appear under the pointer, so it lets the second click of a double click through.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new choice shows a new card
  useLayoutEffect(() => {
    const box = card.current
    const wait = lastClick.current
      ? DOUBLE_CLICK_MS - (performance.now() - lastClick.current.time)
      : 0
    if (!box || wait <= 0) return
    box.style.pointerEvents = "none"
    const timer = window.setTimeout(() => {
      box.style.pointerEvents = ""
    }, wait)
    return () => {
      window.clearTimeout(timer)
      box.style.pointerEvents = ""
    }
  }, [chosenId])
  // What is gone, or no longer waits, must not come back by itself.
  useEffect(() => {
    if (chosenId !== null && !descriptions.has(chosenId)) setChosen(null)
    if (hoveredId !== null && !descriptions.has(hoveredId)) setHovered(null)
  }, [descriptions, chosenId, hoveredId])
  const nobodyWaits = waiting.length === 0
  useEffect(() => {
    if (nobodyWaits) setOnlyWaiting(false)
  }, [nobodyWaits])

  const latestPlace = useRef(place)
  latestPlace.current = place
  useEffect(() => {
    const element = surface.current
    if (!element) return
    // React listens passively, and then the wheel would also scroll the page.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const box = element.getBoundingClientRect()
      const { x, y, zoom: before } = camera.current
      const speed = event.ctrlKey ? 0.012 : 0.0022
      const zoom = Math.max(0.1, Math.min(3, before * Math.exp(-event.deltaY * speed)))
      const [pointX, pointY] = [event.clientX - box.left, event.clientY - box.top]
      camera.current = {
        x: pointX - ((pointX - x) / before) * zoom,
        y: pointY - ((pointY - y) / before) * zoom,
        zoom,
      }
      moved.current = true
      latestPlace.current(0)
    }
    element.addEventListener("wheel", onWheel, { passive: false })
    return () => element.removeEventListener("wheel", onWheel)
  }, [])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const { x, y } = camera.current
    press.current = {
      x: event.clientX,
      y: event.clientY,
      id: nodeAt(event.target),
      dragging: false,
      camera: { x, y },
    }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const held = press.current
    if (!held) {
      setHovered(nodeAt(event.target))
      return
    }
    const [dx, dy] = [event.clientX - held.x, event.clientY - held.y]
    if (!held.dragging) {
      if (Math.hypot(dx, dy) < 4) return
      held.dragging = true
      event.currentTarget.setPointerCapture(event.pointerId)
      event.currentTarget.style.cursor = "grabbing"
    }
    moved.current = true
    camera.current = {
      x: held.camera.x + dx,
      y: held.camera.y + dy,
      zoom: camera.current.zoom,
    }
    place(0)
  }
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const held = press.current
    press.current = null
    event.currentTarget.style.cursor = ""
    if (!held || held.dragging) return
    // The first click can move the view, so the second one still opens the first node.
    const last = lastClick.current
    lastClick.current = null
    const now = performance.now()
    const { clientX: x, clientY: y } = event
    if (last && now - last.time < DOUBLE_CLICK_MS && Math.hypot(last.x - x, last.y - y) < 6) {
      const target = descriptions.get(last.id)?.open
      if (target) onOpen(target)
      return
    }
    if (held.id !== null) lastClick.current = { time: now, x, y, id: held.id }
    choose(held.id)
  }

  const chosenNode = chosenId === null ? undefined : nodes.get(chosenId)
  const chosenProject = graph.find(({ past }) => past.some(({ id }) => id === chosenId))
  const above = chosenNode
    ? [chosenNode.parentId, ...chosenNode.linkIds].flatMap((id) => nodes.get(id ?? "") ?? [])
    : (chosenProject?.nodes.slice(0, 1) ?? [])
  const projectOf = (id: string) =>
    graph.find((project) => project.nodes.some((node) => node.id === id))?.id ?? ""

  return (
    <div className="absolute inset-0">
      <div
        ref={surface}
        data-testid="agent-tree"
        aria-hidden
        className="absolute inset-0 cursor-grab touch-none overflow-hidden"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          press.current = null
        }}
        onPointerLeave={() => {
          if (press.current?.dragging) return
          press.current = null
          setHovered(null)
        }}
      >
        <div ref={stage} className="absolute top-0 left-0 origin-top-left">
          {areas
            ? layout.areas.map(({ id, x, y, width, height }) => (
                <div
                  key={id}
                  className="absolute rounded-2xl"
                  style={{
                    left: x,
                    top: y,
                    width,
                    height,
                    background: areaColour(
                      colours,
                      colourBy,
                      colours.hues[look.projectHues.get(id) ?? -1],
                    ),
                  }}
                />
              ))
            : null}
          <div className={cn("transition-opacity duration-150", lit && "opacity-30")}>
            <TreeLayer graph={graph} layout={layout} look={look} lit={null} />
          </div>
          {lit ? <TreeLayer graph={graph} layout={layout} look={look} lit={lit} /> : null}
        </div>
      </div>
      {agents.length > 0 ? (
        <div className="absolute top-13 left-3 flex gap-1">
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              aria-pressed={filtered === value}
              disabled={value && waiting.length === 0}
              className="flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-50 disabled:hover:text-muted-foreground aria-pressed:text-foreground"
              onClick={() => {
                setOnlyWaiting(value)
                setChosen(null)
              }}
            >
              {value ? (
                <span
                  aria-hidden
                  className="grid size-3.5 place-items-center rounded-full font-bold text-[10px] leading-none"
                  style={{ background: colours.waiting, color: colours.background }}
                >
                  !
                </span>
              ) : null}
              {t(value ? "Waiting" : "All")}
              <span className="text-muted-foreground tabular-nums">
                {value ? waiting.length : agents.length}
              </span>
            </button>
          ))}
        </div>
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
          className="absolute top-0 left-0 w-80 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg"
        >
          <div className="flex items-center gap-2">
            {chosenNode ? (
              <NodeIcon node={chosenNode} projectId={projectOf(chosenNode.id)} look={look} />
            ) : null}
            <span dir="auto" className="min-w-0 flex-1 truncate text-muted-foreground">
              {chosen.about}
            </span>
            <button
              type="button"
              className="shrink-0 cursor-pointer rounded-md bg-primary px-2 py-1 text-primary-foreground"
              onClick={() => onOpen(chosen.open)}
            >
              {t(chosen.open.kind === "project" ? "Open project" : "Open")}
            </button>
            <button
              type="button"
              aria-label={t("Close")}
              title={t("Close")}
              className="shrink-0 cursor-pointer rounded-md p-1 text-muted-foreground hover:text-foreground"
              onClick={() => setChosen(null)}
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </div>
          <p dir="auto" className="wrap-anywhere mt-2 line-clamp-3 font-medium text-sm">
            {chosen.name}
          </p>
          {above.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {above.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  className="flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md bg-muted px-1.5 py-1 text-muted-foreground hover:text-foreground"
                  onClick={() => choose(node.id)}
                >
                  <ArrowUp
                    aria-hidden
                    className="size-3 shrink-0"
                    style={{ color: colours.working }}
                  />
                  <span className="truncate">{node.name}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
