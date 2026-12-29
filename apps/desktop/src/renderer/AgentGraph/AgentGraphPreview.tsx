import { useNavigate } from "@tanstack/react-router"
import { useEffect, useRef } from "react"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { GraphScene } from "./GraphScene"
import { useAgentGraph } from "./useAgentGraph"

const NOTHING = { onHover: () => {}, onChoose: () => {}, onOpen: () => {} }

/** A small still picture of all live agents. It is redrawn when they change and opens the full graph. */
export function AgentGraphPreview() {
  const t = useTranslate()
  const navigate = useNavigate()
  const { graph, agentIds, pending, error } = useAgentGraph({
    projectId: null,
    subagents: true,
    work: false,
    history: "off",
  })
  const host = useRef<HTMLButtonElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const scene = useRef<GraphScene | null>(null)
  useEffect(() => {
    if (!host.current || !canvas.current) return
    const created = new GraphScene(host.current, canvas.current, null, NOTHING)
    scene.current = created
    return () => {
      scene.current = null
      created.destroy()
    }
  }, [])
  useEffect(() => scene.current?.setLook({ areas: true, colourBy: "state", agentIds }), [agentIds])
  useEffect(() => scene.current?.setGraph(graph, Date.now()), [graph])
  return (
    <section
      aria-label={t("Agent graph")}
      className="shrink-0 space-y-2 border-border border-t pt-3"
    >
      <h2 className="font-medium">{t("Agent graph")}</h2>
      {error ? (
        <WindowNotice role="alert" testId="agent-graph-preview-error" message={error.message} />
      ) : null}
      <button
        ref={host}
        type="button"
        data-testid="agent-graph-preview"
        aria-label={t("Open agent graph")}
        title={t("Open agent graph")}
        className="relative block h-40 w-full cursor-pointer overflow-hidden rounded-md border border-border"
        onClick={() => void navigate({ to: "/agent-graph" })}
      >
        <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full" />
        {graph.length === 0 ? (
          <span className="absolute inset-0 grid place-items-center text-muted-foreground text-xs">
            {pending ? t("Loading…") : t("No sessions to show.")}
          </span>
        ) : null}
      </button>
    </section>
  )
}
