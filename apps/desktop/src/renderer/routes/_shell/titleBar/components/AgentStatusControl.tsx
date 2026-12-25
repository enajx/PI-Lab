import { getAgent } from "@pi-lab/shared/agents/catalog"
import { Button } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { Bot, Wrench } from "lucide-react"
import { useRef, useState } from "react"
import { useAgentRun } from "../../../../components/AgentRun/AgentRun"
import { usePopupDismiss } from "../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../i18n/language"
import { navigateToProjectAgent } from "../../../../notifications/agentNavigation"
import { useTRPC } from "../../../../trpc/react"
import { useAgentStatus } from "../../-ProjectActivity"
import { rememberCurrentSettingsReturnRoute } from "../../-settingsReturnRoute"

const AUTH_LABELS = {
  authenticated: "Signed in",
  unauthenticated: "Sign in needed",
  missing: "Not installed",
  error: "Status check failed",
} as const

const SESSION_LABELS = {
  working: "Working",
  waiting: "Waiting",
  idle: "Idle",
  exited: "Exited",
} as const

/** Title bar view of local CLI sign-in and live agent sessions. */
export function AgentStatusControl() {
  const t = useTranslate()
  const trpc = useTRPC()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const environment = useQuery(
    trpc.setup.environment.queryOptions(undefined, { staleTime: 30_000, refetchInterval: 60_000 }),
  )
  const sessions = useAgentStatus()
  const agentRun = useAgentRun()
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
          className="absolute top-10 right-0 z-50 max-h-[calc(100vh-5rem)] w-80 overflow-y-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl"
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
            <p role="alert" className="mt-2 text-destructive text-xs">
              Could not check agents: {environment.error.message}
            </p>
          ) : (
            <ul className="mt-2 space-y-2">
              {environment.data.harnesses
                .filter(
                  (agent) => agent.state !== "missing" || agent.configured || agent.desktopApp,
                )
                .map((agent) =>
                  agent.state === "missing" ? (
                    <li key={agent.id} className="space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">
                          {agent.label} · {t("CLI not found")}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-6 px-2 text-xs"
                          title={getAgent(agent.id)?.installCommands?.[0]}
                          data-testid={`agent-status-install-${agent.id}`}
                          onClick={() => agentRun.start(agent.id, agent.label, "install")}
                        >
                          {t("Install")}
                        </Button>
                      </div>
                      <p className="text-muted-foreground">
                        {agent.desktopApp ? `${agent.desktopApp} ${t("app detected")}. ` : ""}
                        {t(getAgent(agent.id)?.about ?? "")}
                      </p>
                    </li>
                  ) : (
                    <li key={agent.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium">{agent.label}</span>
                      <span className="flex items-center gap-2">
                        <span
                          className={
                            agent.state === "authenticated"
                              ? "text-muted-foreground"
                              : "text-amber-600 dark:text-amber-400"
                          }
                        >
                          {AUTH_LABELS[agent.state]}
                          {agent.method && agent.state === "authenticated"
                            ? ` · ${agent.method}`
                            : ""}
                        </span>
                        {agent.state === "unauthenticated" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-6 px-2 text-xs"
                            data-testid={`agent-status-sign-in-${agent.id}`}
                            onClick={() => agentRun.start(agent.id, agent.label, "sign-in")}
                          >
                            {t("Sign in")}
                          </Button>
                        ) : null}
                      </span>
                    </li>
                  ),
                )}
            </ul>
          )}
          <button
            type="button"
            className="mt-3 text-xs underline underline-offset-4 hover:text-hover-foreground"
            onClick={() => {
              setOpen(false)
              void navigate({ to: "/setup" })
            }}
          >
            {t("Set up new agents")}
          </button>
          <h2 className="mt-4 border-border border-t pt-3 font-semibold text-sm">
            Current sessions
          </h2>
          {!sessions.data && !sessions.error ? (
            <p className="mt-2 text-muted-foreground text-xs">Checking sessions…</p>
          ) : sessions.error ? (
            <p role="alert" className="mt-2 text-destructive text-xs">
              Could not check sessions: {sessions.error?.message}
            </p>
          ) : sessions.data?.length === 0 ? (
            <p className="mt-2 text-muted-foreground text-xs">No current sessions.</p>
          ) : (
            <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto">
              {sessions.data?.map((session) => {
                const agentLabel =
                  environment.data?.harnesses.find((agent) => agent.id === session.agentId)
                    ?.label ?? session.agentId
                return (
                  <li key={session.sessionId}>
                    <button
                      type="button"
                      className="flex w-full items-start justify-between gap-2 rounded px-1 py-1 text-left text-xs hover:bg-accent/60"
                      onClick={() => {
                        setOpen(false)
                        navigateToProjectAgent(
                          navigate,
                          { ...session, label: agentLabel },
                          crypto.randomUUID(),
                        )
                      }}
                    >
                      <span className="min-w-0">
                        <strong
                          className="block truncate font-medium text-sm"
                          title={session.projectName}
                        >
                          {session.projectName}
                        </strong>
                        <small className="block truncate text-muted-foreground text-xs">
                          {agentLabel}
                        </small>
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {SESSION_LABELS[session.state] ?? session.state}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      ) : null}
      {agentRun.dialog}
    </div>
  )
}
