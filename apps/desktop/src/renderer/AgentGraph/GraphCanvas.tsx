import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react"
import { useTranslate } from "../i18n/language"
import { GraphScene } from "./GraphScene"
import type { ColourBy, GraphProject, OpenTarget } from "./graphModel"
import { NodeText } from "./NodeText"
import type { Description } from "./useDescriptions"

/** What the toolbar, the keyboard and the node list do with the view that is shown. */
export interface GraphHandle {
  hoverId: (id: string | null) => void
  chooseId: (id: string | null) => void
  /** Show everything again. */
  fit: (duration: number) => void
}

export interface GraphBodyProps {
  ref: Ref<GraphHandle>
  graph: GraphProject[]
  /** The first data has not arrived yet. */
  pending: boolean
  descriptions: Map<string, Description>
  areas: boolean
  colourBy: ColourBy
  agentIds: string[]
  onOpen: (target: OpenTarget) => void
}

/** The free graph on two canvases, with its tooltip and card. */
export function GraphCanvas({
  ref,
  graph,
  pending,
  descriptions,
  areas,
  colourBy,
  agentIds,
  onOpen,
}: GraphBodyProps) {
  const t = useTranslate()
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
    if (target) onOpen(target)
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
  useImperativeHandle(
    ref,
    () => ({
      hoverId: (id) => scene.current?.hoverId(id),
      chooseId: (id) => scene.current?.chooseId(id),
      fit: (duration) => scene.current?.fit(duration),
    }),
    [],
  )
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

  return (
    <div ref={host} className="absolute inset-0">
      <canvas ref={still} aria-hidden className="absolute inset-0 size-full" />
      <canvas
        ref={moving}
        aria-hidden
        className="absolute inset-0 size-full cursor-grab touch-none"
      />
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
            onClick={() => onOpen(chosen.open)}
          >
            {t(chosen.open.kind === "project" ? "Open project" : "Open")}
          </button>
        </div>
      ) : null}
    </div>
  )
}
