import { cn } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { liveAgentLabel } from "../../../../../../shared/agentStatus"
import { visibleSubagents } from "../../../../../../shared/subagents"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../trpc/react"
import type { AgentOption } from "../../../../../trpc/types"
import { useAgentStatus } from "../../../-ProjectActivity"

interface GraphNode {
  id: string
  parentId: string | null
  label: string
  level: number
  kind: "project" | "live" | "subagent" | "saved"
  state: string
  storage: "saved" | "unsaved" | "unknown"
  persistent?: boolean
  orchestrator: boolean
}

const ROOT = "project"
const NODE_WIDTH = 104
const ROW_HEIGHT = 56
const HISTORY_PAGE = 12

/** Space nodes in rows so their labels and parent connections stay readable. */
function layout(nodes: GraphNode[]) {
  const rows = new Map<number, GraphNode[]>()
  for (const node of nodes) {
    const row = rows.get(node.level) ?? []
    row.push(node)
    rows.set(node.level, row)
  }
  const width = Math.max(2, ...Array.from(rows.values(), (row) => row.length)) * NODE_WIDTH
  const height = (Math.max(...rows.keys()) + 1) * ROW_HEIGHT
  const points = new Map(
    Array.from(rows).flatMap(([level, row]) =>
      row.map(
        (node, index) =>
          [
            node.id,
            { x: width * ((index + 0.5) / row.length), y: level * ROW_HEIGHT + 15 },
          ] as const,
      ),
    ),
  )
  return { width, height, points }
}

interface GraphProps {
  projectId: string
  orchestratorId: string | null
  agents: AgentOption[]
}

/** Graph the project's live sessions, verified parent links and optionally saved sessions. */
export function LabManagerGraph({ projectId, orchestratorId, agents }: GraphProps) {
  const t = useTranslate()
  const trpc = useTRPC()
  const status = useAgentStatus()
  const [deeper, setDeeper] = useState(false)
  const [history, setHistory] = useState(false)
  const [historyLimit, setHistoryLimit] = useState(HISTORY_PAGE)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const children = useQuery(
    trpc.sessions.subagents.queryOptions({ projectId }, { staleTime: 0, refetchInterval: 2500 }),
  )
  const saved = useQuery(
    trpc.chat.pastSessions.queryOptions(
      { projectId },
      { enabled: history, staleTime: 0, refetchInterval: 5000 },
    ),
  )
  const liveSaved = useQuery(
    trpc.chat.activeSavedSessions.queryOptions(
      { projectId },
      { enabled: selectedId?.startsWith("live:") === true, staleTime: 0, refetchInterval: 2500 },
    ),
  )

  const nodes: GraphNode[] = [
    {
      id: ROOT,
      parentId: null,
      label: t("Project"),
      level: 0,
      kind: "project",
      state: "",
      storage: "unknown",
      orchestrator: false,
    },
  ]
  const live = (status.data ?? []).filter((row) => row.projectId === projectId)
  const liveIds = new Set(live.map((row) => row.sessionId))
  for (const session of live) {
    const orchestrator = session.sessionId === orchestratorId
    const agent =
      agents.find((candidate) => candidate.id === session.agentId)?.label ?? session.agentId
    const storage = liveSaved.data
      ? liveSaved.data.includes(session.sessionId)
        ? "saved"
        : "unsaved"
      : "unknown"
    nodes.push({
      id: `live:${session.sessionId}`,
      parentId: ROOT,
      label: orchestrator
        ? `${t("Orchestrator")} · ${agent}`
        : `${agent} · ${session.sessionId.slice(-6)}`,
      level: 1,
      kind: "live",
      state: t(liveAgentLabel(session)),
      storage,
      orchestrator,
    })
  }

  const subagents = (children.data ?? []).filter((row) => liveIds.has(row.sessionId))
  for (const child of visibleSubagents(subagents, deeper)) {
    nodes.push({
      id: `worker:${child.sessionId}:${child.id}`,
      parentId:
        child.depth === 1
          ? `live:${child.sessionId}`
          : `worker:${child.sessionId}:${child.parentId}`,
      label: child.name,
      level: child.depth + 1,
      kind: "subagent",
      state:
        child.status === "working"
          ? t("Working")
          : child.status === "idle"
            ? t("Idle")
            : t("Activity unknown"),
      storage: child.savedHistory ? "saved" : "unknown",
      persistent: child.persistent,
      orchestrator: false,
    })
  }

  if (history) {
    for (const chat of saved.data?.slice(0, historyLimit) ?? []) {
      nodes.push({
        id: `saved:${chat.chatId}`,
        parentId: ROOT,
        label: chat.title,
        level: 1,
        kind: "saved",
        state: `${t("Past session")} · ${chat.agentLabel}`,
        storage: "saved",
        orchestrator: false,
      })
    }
  }
  const { width, height, points } = layout(nodes)
  const selected = nodes.find((node) => node.id === selectedId)
  const parent = nodes.find((node) => node.id === selected?.parentId)
  const error =
    status.error ??
    children.error ??
    (history ? saved.error : null) ??
    (selected?.kind === "live" ? liveSaved.error : null)

  return (
    <section
      aria-label={t("Agent graph")}
      className="shrink-0 space-y-2 border-border border-t pt-3"
    >
      <h2 className="font-medium">{t("Agent graph")}</h2>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={deeper}
            onChange={(event) => setDeeper(event.target.checked)}
          />
          {t("Show deeper agents")}
        </label>
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={history}
            onChange={(event) => setHistory(event.target.checked)}
          />
          {t("Show past sessions")}
        </label>
      </div>
      {error && <WindowNotice role="alert" testId="lab-graph-error" message={error.message} />}
      {history && saved.isPending && <p className="text-xs">{t("Loading…")}</p>}
      {nodes.length > 1 ? (
        <div
          className="max-h-64 overflow-auto rounded-md border border-border bg-muted/25"
          dir="ltr"
        >
          <div className="relative mx-auto" style={{ width, height }}>
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              width={width}
              height={height}
            >
              {nodes.map((node) => {
                const from = node.parentId && points.get(node.parentId)
                const to = points.get(node.id)
                if (!from || !to) return null
                return (
                  <line
                    className={
                      selected?.id === node.id ? "stroke-primary" : "stroke-muted-foreground/50"
                    }
                    key={node.id}
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    data-parent={node.parentId}
                    data-child={node.id}
                  />
                )
              })}
            </svg>
            {nodes.map((node) => {
              const point = points.get(node.id)
              if (!point) return null
              const style = { left: point.x - NODE_WIDTH / 2, top: point.y - 10, width: NODE_WIDTH }
              const dot = cn(
                "m-auto block size-3 shrink-0 rounded-full border-2 border-background ring-1",
                node.kind === "project" || node.kind === "saved"
                  ? "bg-muted-foreground ring-muted-foreground"
                  : node.kind === "live"
                    ? "bg-primary ring-primary"
                    : "bg-background ring-primary",
              )
              const label = (
                <span
                  className="mx-1 block truncate rounded-sm bg-background/90 px-1 leading-5"
                  dir="auto"
                >
                  {node.label}
                </span>
              )
              if (node.kind === "project") {
                return (
                  <div className="absolute pt-1 text-center text-xs" key={node.id} style={style}>
                    <span className={dot} />
                    {label}
                  </div>
                )
              }
              return (
                <button
                  key={node.id}
                  type="button"
                  title={node.label}
                  aria-pressed={selected?.id === node.id}
                  className="absolute rounded-md pt-1 text-xs hover:text-primary focus-visible:outline-primary aria-pressed:bg-accent"
                  style={style}
                  onClick={() => setSelectedId(node.id)}
                >
                  <span className={dot} aria-hidden="true" />
                  {label}
                </button>
              )
            })}
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground text-xs">
          {status.data === undefined || (history && saved.isPending)
            ? t("Loading…")
            : t("No sessions to show.")}
        </p>
      )}
      {history && (saved.data?.length ?? 0) > historyLimit && (
        <button
          type="button"
          className="text-xs underline"
          onClick={() => setHistoryLimit(historyLimit + HISTORY_PAGE)}
        >
          {t("Show more past sessions")}
        </button>
      )}
      {selected && (
        <div className="space-y-1 rounded-md bg-muted p-2 text-xs" aria-live="polite">
          <p className="break-words font-medium">{selected.label}</p>
          <p>{selected.state}</p>
          {parent && parent.kind !== "project" && (
            <p>
              {t("Parent")}: {parent.label}
            </p>
          )}
          {selected.orchestrator && <p>{t("Persistent project setup")}</p>}
          {selected.kind === "subagent" && (
            <p>
              {t(
                selected.persistent === undefined
                  ? "Persistence unknown"
                  : selected.persistent
                    ? "Persistent agent"
                    : "Temporary agent",
              )}
            </p>
          )}
          {(selected.kind !== "subagent" || selected.storage === "saved") && (
            <p>
              {selected.storage === "saved"
                ? t("Saved history")
                : selected.storage === "unsaved"
                  ? t("No saved history")
                  : t("Persistence unknown")}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
