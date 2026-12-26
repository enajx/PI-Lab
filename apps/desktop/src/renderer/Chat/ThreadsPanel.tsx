import { useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { type LiveAgentStatus, needsAgentInput } from "../../shared/agentStatus"
import { type Subagent, visibleSubagents } from "../../shared/subagents"
import { useWaitingAgents } from "../Attention/useAttentionItems"
import { useTranslate } from "../i18n/language"
import { useMachineScope } from "../machines/machines"
import { WindowNotice } from "../notifications/WindowNotice"
import { useAgentStatus } from "../routes/_shell/-ProjectActivity"
import { useTRPC, useTRPCClient } from "../trpc/react"
import { ChatView } from "./ChatView"
import { ChildThread } from "./ChildThread"
import { StructuredView } from "./StructuredView"
import { ThreadArtifacts } from "./ThreadArtifacts"
import { ThreadConnections } from "./ThreadConnections"

type ThreadProps = { projectId: string; session: LiveAgentStatus; child: Subagent | null }
type Selection = { projectId: string; sessionId: string; childId: string | null }

/** A provider child never inherits the parent's model or its chat composer. */
export function ThreadModel({
  projectId,
  sessionId,
  child,
}: {
  projectId: string
  sessionId: string
  child: Subagent | null
}) {
  const trpc = useTRPC()
  const t = useTranslate()
  const model = useQuery({
    ...trpc.sessions.threadModel.queryOptions({ projectId, sessionId, childId: child?.id }),
    refetchInterval: 10000,
  })
  return (
    <div
      data-testid="thread-model"
      className="shrink-0 border-border border-t px-3 py-1 text-muted-foreground text-xs wrap-anywhere"
    >
      {t("Model")} · {model.data ?? child?.model ?? t("Not reported")}
      {child && (
        <>
          {child.savedHistory && <> · {t("Saved history")}</>}
          {" · "}
          {t(
            child.persistent === undefined
              ? "Persistence unknown"
              : child.persistent
                ? "Persistent agent"
                : "Temporary agent",
          )}
        </>
      )}
      {model.error && (
        <WindowNotice role="alert" testId="thread-model-error" message={model.error.message} />
      )}
    </div>
  )
}

/** Attach to an existing chat without opening a second terminal or resizing the first. */
export function ThreadBody({ projectId, session, child }: ThreadProps) {
  const client = useTRPCClient()
  const { sessionId } = session
  return (
    <>
      {child ? (
        <ChildThread projectId={projectId} session={session} child={child} />
      ) : sessionId.startsWith("structured:") ? (
        <StructuredView projectId={projectId} sessionId={sessionId} client={client} visible />
      ) : (
        <ChatView projectId={projectId} sessionId={sessionId} client={client} visible />
      )}
      <ThreadModel projectId={projectId} sessionId={sessionId} child={child} />
    </>
  )
}

/** Common details and conversation for Project and Lab manager. */
export function ThreadView({ projectId, session, child }: ThreadProps) {
  return (
    <>
      <ThreadArtifacts
        projectId={projectId}
        sessionId={session.sessionId}
        childId={child?.id ?? null}
      />
      <ThreadConnections projectId={projectId} session={session} />
      <ThreadBody projectId={projectId} session={session} child={child} />
    </>
  )
}

/** Show direct children by default. Unknown activity stays explicit. */
export function ThreadsPanel({
  projectId,
  sessionId,
}: {
  projectId: string
  sessionId: string | null
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const status = useAgentStatus()
  const machineId = useMachineScope()?.machineId ?? null
  const waiting = new Set(
    useWaitingAgents().flatMap((item) =>
      item.machineId === machineId && item.projectId === projectId ? [item.link.sessionId] : [],
    ),
  )
  const agents = useQuery(trpc.agents.list.queryOptions())
  const children = useQuery({
    ...trpc.sessions.subagents.queryOptions({ projectId }),
    refetchInterval: 2500,
  })
  const [deep, setDeep] = useState(false)
  const [target, setTarget] = useState<Selection | null>(null)
  useEffect(() => {
    function open(event: Event) {
      const requested = (event as CustomEvent<Selection>).detail
      if (requested?.projectId === projectId) setTarget(requested)
    }
    window.addEventListener("pi-lab:open-thread", open)
    return () => window.removeEventListener("pi-lab:open-thread", open)
  }, [projectId])
  const sessions = status.data?.filter((s) => s.projectId === projectId) ?? []
  const all = children.data ?? []
  const selected = sessions.find((s) => s.sessionId === target?.sessionId)
  const chosen = all.find(
    (row) => row.sessionId === target?.sessionId && row.id === target?.childId,
  )
  const label = (s: LiveAgentStatus) =>
    `${agents.data?.find((a) => a.id === s.agentId)?.label ?? s.agentId} · ${s.sessionId.slice(-6)}`
  const needsInput = (session: LiveAgentStatus) =>
    needsAgentInput(session) && waiting.has(session.sessionId)
  const rows = sessions
    .filter((s) => s.sessionId !== sessionId)
    .map((session) => ({
      session,
      child: null as Subagent | null,
      group: needsInput(session) ? "Needs you" : session.state === "working" ? "Working" : "Idle",
    }))
  for (const child of visibleSubagents(all, deep)) {
    const session = sessions.find((s) => s.sessionId === child.sessionId)
    if (session)
      rows.push({
        session,
        child,
        group:
          child.pendingDecision && needsInput(session)
            ? "Needs you"
            : child.status === "working"
              ? "Working"
              : child.status === "idle"
                ? "Idle"
                : "Status unknown",
      })
  }
  const error = status.error ?? children.error ?? agents.error
  return (
    <div
      data-testid="panel-threads"
      className="flex min-h-0 flex-1 flex-col border-border border-t text-sm"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 p-2">
        {target ? (
          <button
            type="button"
            className="font-medium hover:underline"
            onClick={() => setTarget(null)}
          >
            {t("All threads")}
          </button>
        ) : (
          <h2 className="font-medium">{t("Threads")}</h2>
        )}
        {!target && all.some((c) => c.depth > 1) && (
          <label className="flex items-center gap-1 text-xs">
            <input type="checkbox" checked={deep} onChange={(e) => setDeep(e.target.checked)} />
            {t("Show deeper levels")}
          </label>
        )}
      </div>
      {error && <WindowNotice role="alert" testId="thread-list-error" message={error.message} />}
      {target ? (
        selected && (!target.childId || chosen) && (chosen || selected.sessionId !== sessionId) ? (
          <>
            <h3 className="truncate px-2 pb-2 text-xs">{chosen?.name ?? label(selected)}</h3>
            <ThreadView
              key={chosen?.id ?? selected.sessionId}
              projectId={projectId}
              session={selected}
              child={chosen ?? null}
            />
          </>
        ) : (
          <p role="status">{t("Thread unavailable")}</p>
        )
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-2">
          {["Needs you", "Working", "Idle", "Status unknown"].map((group) => {
            const items = rows.filter((row) => row.group === group)
            if (!items.length) return null
            return (
              <fieldset className="min-w-0" aria-label={t(group)} key={group}>
                <h3 className="mt-2 mb-1 font-medium text-muted-foreground text-xs">
                  {t(group)} · {items.length}
                </h3>
                {items.map(({ session, child }) => (
                  <button
                    key={child?.id ?? session.sessionId}
                    aria-label={child?.name ?? label(session)}
                    type="button"
                    className="block w-full rounded p-1.5 text-left hover:bg-muted"
                    onClick={() =>
                      setTarget({
                        projectId,
                        sessionId: session.sessionId,
                        childId: child?.id ?? null,
                      })
                    }
                  >
                    <span className="block truncate">{child?.name ?? label(session)}</span>
                    {child && (
                      <span className="block truncate text-muted-foreground text-xs">
                        {t("From")}{" "}
                        {all.find((c) => c.id === child.parentId)?.name ?? label(session)}
                      </span>
                    )}
                  </button>
                ))}
              </fieldset>
            )
          })}
          {!rows.length && status.data && !children.isPending && !error && (
            <p className="text-muted-foreground text-xs">
              {t("No other active agents in this project.")}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
