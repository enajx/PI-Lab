import { providerChoiceReady, providerKeyId } from "@pi-lab/shared/providers/catalog"
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { Bot, CirclePause, LoaderCircle, MessageCircleQuestion, Wrench } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { liveAgentLabel } from "../../../../../shared/agentStatus"
import { elapsedSince } from "../../../../components/elapsed"
import { usePopupDismiss } from "../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../i18n/language"
import { navigateToProjectAgent } from "../../../../notifications/agentNavigation"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../trpc/react"
import { LookMark } from "../../../../visualLook/LookMark"
import { useAgentStatus } from "../../-ProjectActivity"
import { rememberCurrentSettingsReturnRoute } from "../../-settingsReturnRoute"

/** Short elapsed time for the narrow last-activity column. */
function age(timestamp: number, now: number, justNow: string): string {
  const elapsed = elapsedSince(timestamp, now)
  return elapsed.unit === "now" ? justNow : `${elapsed.count}${elapsed.unit[0]}`
}

/** Title bar view of CLI sign-in and live agent sessions on the current machine. */
export function AgentStatusControl() {
  const t = useTranslate()
  const trpc = useTRPC()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const environment = useQuery(
    trpc.setup.environment.queryOptions(undefined, { staleTime: 30_000, refetchInterval: 60_000 }),
  )
  // The status feed contains main sessions only. Subagents belong to the graph.
  const sessions = useAgentStatus()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [open])
  const counts = new Map<string, number>()
  if (open && sessions.data) {
    for (const session of sessions.data) {
      const key = `${session.agentId}:${session.projectName}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  const settings = useQuery(trpc.settings.get.queryOptions(undefined, { enabled: open }))
  const keys = useQuery(trpc.providers.keys.queryOptions(undefined, { enabled: open }))
  const available = environment.data?.harnesses.flatMap((agent) => {
    if (agent.state === "missing" || agent.state === "error") return []
    const choice = settings.data?.agents?.launchDefaults?.[agent.id]
    const method = choice?.authMethod ?? "subscription"
    let status: string
    if (method === "subscription") {
      if (agent.state !== "authenticated") return []
      status = agent.method ? `${t("Signed in")} · ${agent.method}` : t("Signed in")
    } else if (method === "shell-key") {
      if (agent.id !== "opencode" && !agent.shellConfigured) return []
      status = t("Shell settings")
    } else if (method === "api-key" && agent.id !== "opencode") {
      if (!environment.data?.apiConfigured[agent.id]) return []
      status = t("API key")
    } else {
      if (!choice?.provider) return []
      const id = providerKeyId(choice.provider, choice.providerUrl)
      if (!providerChoiceReady(agent.id, choice, Boolean(id && keys.data?.[id]))) return []
      status = t("Provider")
    }
    return [{ id: agent.id, label: agent.label, status }]
  })
  const label = t("Agents status")
  const settingsLabel = t("Agents & worktrees")
  const attention = !open && sessions.unreadWaiting.size > 0

  usePopupDismiss(open, [hostRef], () => setOpen(false))

  return (
    <div ref={hostRef} className="app-no-drag relative shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        data-testid="agent-status-control"
        data-attention={attention}
        title={label}
        data-feature-label={label}
        data-feature-help={t("See which CLI agents are signed in and the current agent sessions")}
        onClick={() => {
          sessions.acknowledgeWaiting()
          setOpen((current) => !current)
        }}
        className="app-no-drag relative inline-flex h-7 w-7 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted hover:text-hover-foreground"
      >
        <Bot className="size-4" aria-hidden />
        {attention ? (
          <span className="absolute -top-1 -right-1 size-2 rounded-full bg-amber-500" aria-hidden />
        ) : null}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label={label}
          data-testid="agent-status-panel"
          className="absolute top-10 right-0 z-50 max-h-[calc(100vh-5rem)] w-90 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold text-sm">CLI agents</h2>
            <button
              type="button"
              aria-label={settingsLabel}
              title={settingsLabel}
              onClick={() => {
                rememberCurrentSettingsReturnRoute()
                setOpen(false)
                void navigate({ to: "/settings", search: { section: "agents" } })
              }}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-hover-foreground"
            >
              <Wrench className="size-4" aria-hidden />
            </button>
          </div>
          {environment.isPending ? (
            <p className="mt-2 text-muted-foreground text-xs">Checking agents…</p>
          ) : environment.isError ? (
            <WindowNotice
              role="alert"
              testId="agent-status-error"
              message={`Could not check agents: ${environment.error.message}`}
            />
          ) : available?.length ? (
            <ul className="mt-2 space-y-2">
              {available.map((agent) => (
                <li key={agent.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium">{agent.label}</span>
                  <span className="text-muted-foreground">{agent.status}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <h2 className="mt-4 border-border border-t pt-3 font-semibold text-sm">
            {t("Current sessions")}
            {sessions.data?.length ? (
              <span className="ms-2 font-normal text-muted-foreground text-xs tabular-nums">
                {sessions.data.length}
              </span>
            ) : null}
          </h2>
          {!sessions.data && !sessions.error ? (
            <p className="mt-2 text-muted-foreground text-xs">Checking sessions…</p>
          ) : sessions.error ? (
            <WindowNotice
              role="alert"
              testId="agent-sessions-error"
              message={`Could not check sessions: ${sessions.error.message}`}
            />
          ) : sessions.data?.length === 0 ? (
            <p className="mt-2 text-muted-foreground text-xs">No current sessions.</p>
          ) : (
            <ul className="mt-2 max-h-64 overflow-y-auto overscroll-contain">
              {sessions.data?.map((session) => {
                const agentLabel =
                  environment.data?.harnesses.find((agent) => agent.id === session.agentId)
                    ?.label ?? session.agentId
                const count = counts.get(`${session.agentId}:${session.projectName}`) ?? 0
                const suffix = count > 1 ? session.sessionId.slice(-6) : null
                const activity = liveAgentLabel(session)
                const state = t(activity)
                const lastActive = session.lastActiveAt
                return (
                  <li key={session.sessionId}>
                    <button
                      type="button"
                      title={`${session.projectName} · ${agentLabel} · ${state}${suffix ? ` · ${suffix}` : ""}`}
                      className="grid h-7 w-full grid-cols-[14px_minmax(0,1fr)_26%_3rem_2rem] items-center gap-2 rounded px-1 text-start text-xs hover:bg-accent hover:text-accent-foreground"
                      onClick={() => {
                        setOpen(false)
                        navigateToProjectAgent(
                          navigate,
                          { ...session, machineId: sessions.machineId, label: agentLabel },
                          crypto.randomUUID(),
                        )
                      }}
                    >
                      {activity === "Working" ? (
                        <LookMark kind="working" className="size-3.5 text-emerald-500">
                          <LoaderCircle
                            aria-hidden
                            className="size-3.5 text-emerald-500 motion-safe:animate-spin"
                          />
                        </LookMark>
                      ) : activity === "Waiting" ? (
                        <LookMark kind="waiting" className="size-3.5 text-amber-500">
                          <MessageCircleQuestion aria-hidden className="size-3.5 text-amber-500" />
                        </LookMark>
                      ) : (
                        <LookMark kind="idle" className="size-3.5 text-muted-foreground">
                          <CirclePause aria-hidden className="size-3.5 text-muted-foreground" />
                        </LookMark>
                      )}
                      <span className="flex items-baseline gap-1">
                        <strong className="truncate font-medium">{session.projectName}</strong>
                        {suffix && (
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                            {suffix}
                          </span>
                        )}
                      </span>
                      <small className="truncate text-[11px] text-muted-foreground">
                        {agentLabel}
                      </small>
                      <span className="truncate text-[11px] text-muted-foreground">{state}</span>
                      {activity === "Working" || lastActive !== undefined ? (
                        <time
                          className="text-end text-[11px] text-muted-foreground tabular-nums"
                          dateTime={
                            lastActive === undefined
                              ? undefined
                              : new Date(lastActive).toISOString()
                          }
                          title={
                            lastActive === undefined
                              ? undefined
                              : new Date(lastActive).toLocaleString()
                          }
                        >
                          {lastActive === undefined ? t("now") : age(lastActive, now, t("now"))}
                        </time>
                      ) : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  )
}
