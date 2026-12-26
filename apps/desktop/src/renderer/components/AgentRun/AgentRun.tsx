import { Button } from "@pi-lab/ui"
import { useQueryClient } from "@tanstack/react-query"
import { X } from "lucide-react"
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react"
import { useTranslate } from "../../i18n/language"
import { WindowNotice } from "../../notifications/WindowNotice"
import { useTRPC, useTRPCClient } from "../../trpc/react"

const Terminal = lazy(async () => ({
  default: (await import("../../Terminal/Terminal")).Terminal,
}))

/** The agents PI Lab can sign in to and install (the setup wizard's agents). */
export const SETUP_AGENT_IDS = ["claude-code", "codex", "gemini", "opencode", "pi", "omp"] as const
export type SetupAgentId = (typeof SETUP_AGENT_IDS)[number]

/** Sign in runs the agent's own login command; Install runs its official install command. */
export type AgentRunKind = "sign-in" | "install"

type AgentState = "missing" | "authenticated" | "unauthenticated" | "error"

interface AgentRun {
  /** This run's number in the window's hook. */
  id: number
  agentId: SetupAgentId
  label: string
  kind: AgentRunKind
  /** starting: the PTY is being spawned; running: the command runs; checking: it ended and PI Lab checks again. */
  phase: "starting" | "running" | "checking" | "done"
  sessionId: string | null
  command: string | null
  /** The agent's state after the run ended, from the check. */
  result: { state: AgentState; message?: string } | null
  error: string | null
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Sign in and Install for an agent CLI, in a small terminal window inside PI
 * Lab. `start` spawns the agent's own login command (or its install command)
 * in a PTY; the window shows it, so the user sees the CLI, its browser link,
 * and can paste a code. When the command ends PI Lab checks the agent again and
 * shows the result; after an install that found the agent, Sign in follows.
 * PI Lab never reads or stores the login: the CLI keeps it. Each screen that
 * offers the buttons renders `dialog`.
 */
export function useAgentRun(): {
  start: (agentId: SetupAgentId, label: string, kind: AgentRunKind) => void
  dialog: ReactNode
} {
  const trpc = useTRPC()
  const client = useTRPCClient()
  const queryClient = useQueryClient()
  const [run, setRun] = useState<AgentRun | null>(null)
  /** Each run's number; a late reply for an earlier (closed or replaced) run is dropped. */
  const nextId = useRef(0)
  /** The session of the shown run, ended when the screen that owns the window goes away. */
  const liveSession = useRef<string | null>(null)
  useEffect(
    () => () => {
      // A start still on its way sees the new number and ends its session.
      nextId.current += 1
      const sessionId = liveSession.current
      if (sessionId)
        client.terminal.kill
          .mutate({ sessionId })
          .catch((error: unknown) =>
            console.error(
              `Could not stop the agent sign-in or install command: ${messageOf(error)}`,
            ),
          )
    },
    [client],
  )

  const start = (agentId: SetupAgentId, label: string, kind: AgentRunKind): void => {
    const previous = liveSession.current
    liveSession.current = null
    nextId.current += 1
    const id = nextId.current
    setRun({
      id,
      agentId,
      label,
      kind,
      phase: "starting",
      sessionId: null,
      command: null,
      result: null,
      error: null,
    })
    void (async () => {
      // A new run (Try again, or Sign in after Install) replaces the ended one.
      if (previous) await client.terminal.kill.mutate({ sessionId: previous })
      const started = await client.setup.startAgentRun.mutate({ agentId, kind })
      if (nextId.current !== id) {
        // The window was closed (or another run started) while this one started: end it.
        await client.terminal.kill.mutate({ sessionId: started.sessionId })
        return
      }
      liveSession.current = started.sessionId
      setRun((current) =>
        current?.id === id
          ? { ...current, phase: "running", sessionId: started.sessionId, command: started.command }
          : current,
      )
    })().catch((error: unknown) => {
      setRun((current) =>
        current?.id === id ? { ...current, phase: "done", error: messageOf(error) } : current,
      )
    })
  }

  /** Check the agent again (after the command ended, or Recheck). */
  const check = (current: AgentRun): void => {
    setRun((value) => (value?.id === current.id ? { ...value, phase: "checking" } : value))
    void client.setup.checkAgent
      .mutate({ agentId: current.agentId, kind: current.kind })
      .then(async (status) => {
        setRun((value) =>
          value?.id === current.id
            ? {
                ...value,
                phase: "done",
                result: {
                  state: status.state,
                  ...(status.message ? { message: status.message } : {}),
                },
              }
            : value,
        )
        // Every screen that shows the agent's state reads it again, also screens
        // not shown now. A check still running from before this run is cancelled
        // first: a refetch would otherwise reuse it while the query has no data yet.
        const keys = [
          trpc.setup.harnesses.queryKey(),
          trpc.setup.environment.queryKey(),
          trpc.agents.list.queryKey(),
        ]
        await Promise.all(keys.map((queryKey) => queryClient.cancelQueries({ queryKey })))
        await Promise.all(
          keys.map((queryKey) => queryClient.invalidateQueries({ queryKey, refetchType: "all" })),
        )
      })
      .catch((error: unknown) => {
        setRun((value) =>
          value?.id === current.id
            ? { ...value, phase: "done", error: `Check failed: ${messageOf(error)}` }
            : value,
        )
      })
  }

  const close = (): void => {
    const sessionId = liveSession.current
    // A start still on its way sees the new number and ends its session.
    nextId.current += 1
    if (!sessionId) {
      setRun(null)
      return
    }
    // Ends the command if it still runs, and frees the ended session in the daemon.
    client.terminal.kill.mutate({ sessionId }).then(
      () => {
        liveSession.current = null
        setRun(null)
      },
      (error: unknown) => {
        liveSession.current = null
        setRun((value) =>
          value
            ? {
                ...value,
                sessionId: null,
                error: `Could not stop the command: ${messageOf(error)}`,
              }
            : null,
        )
      },
    )
  }

  const dialog = run ? (
    <AgentRunDialog run={run} onCheck={check} onStart={start} onClose={close} />
  ) : null
  return { start, dialog }
}

function AgentRunDialog({
  run,
  onCheck,
  onStart,
  onClose,
}: {
  run: AgentRun
  onCheck: (run: AgentRun) => void
  onStart: (agentId: SetupAgentId, label: string, kind: AgentRunKind) => void
  onClose: () => void
}) {
  const t = useTranslate()
  const title =
    run.kind === "sign-in" ? `${t("Sign in to")} ${run.label}` : `${t("Install")} ${run.label}`
  return (
    <div className="app-no-drag fixed inset-0 z-[200] flex items-center justify-center bg-black/40 p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="agent-run-dialog"
        className="flex h-[min(480px,85vh)] w-[min(760px,92vw)] flex-col rounded-lg border border-border bg-background text-foreground shadow-xl"
      >
        <header className="flex items-center gap-2 border-border border-b px-3 py-2">
          <h2 className="font-medium text-sm">{title}</h2>
          {run.command ? (
            <code
              className="min-w-0 flex-1 truncate font-mono text-muted-foreground text-xs"
              dir="ltr"
              title={run.command}
            >
              {run.command}
            </code>
          ) : (
            <span className="flex-1" />
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t("Close")}
            data-testid="agent-run-close"
            onClick={onClose}
          >
            <X className="size-4" aria-hidden />
          </Button>
        </header>
        <p className="px-3 pt-2 text-muted-foreground text-xs">
          {run.kind === "sign-in" && run.agentId === "pi"
            ? t("Run /login, then exit Pi to check your login.")
            : run.kind === "sign-in"
              ? t(
                  "This is the agent's own login. If it asks for a code from the browser, paste it here. The CLI keeps your login; PI Lab never reads or stores it.",
                )
              : t("This runs the official install command. When it ends, PI Lab checks again.")}
        </p>
        <div className="min-h-0 flex-1 p-3">
          {run.sessionId ? (
            <div className="h-full overflow-hidden rounded-md border border-border">
              <Suspense fallback={<p>{t("Loading terminal…")}</p>}>
                <Terminal
                  key={run.sessionId}
                  sessionId={run.sessionId}
                  inputKind="terminal"
                  visible
                  takesPaneSize
                  onExit={() => onCheck(run)}
                />
              </Suspense>
            </div>
          ) : null}
        </div>
        <footer
          data-testid="agent-run-result"
          className="flex min-h-11 items-center gap-2 border-border border-t px-3 py-2 text-xs"
        >
          <RunResult run={run} onCheck={onCheck} onStart={onStart} onClose={onClose} />
        </footer>
      </div>
    </div>
  )
}

function RunResult({
  run,
  onCheck,
  onStart,
  onClose,
}: {
  run: AgentRun
  onCheck: (run: AgentRun) => void
  onStart: (agentId: SetupAgentId, label: string, kind: AgentRunKind) => void
  onClose: () => void
}) {
  const t = useTranslate()
  if (run.error) {
    return (
      <>
        <WindowNotice role="alert" testId="agent-run-error" message={run.error} />
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {t("Close")}
        </Button>
      </>
    )
  }
  if (run.phase === "starting" || run.phase === "running") {
    return (
      <span className="text-muted-foreground">
        {run.phase === "starting" ? t("Starting…") : t("Running. Follow the steps above.")}
      </span>
    )
  }
  if (run.phase === "checking" || !run.result) {
    return <span className="text-muted-foreground">{t("Checking…")}</span>
  }
  const { state } = run.result
  const retry = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="agent-run-retry"
      onClick={() => onStart(run.agentId, run.label, run.kind)}
    >
      {t("Try again")}
    </Button>
  )
  // Checks again without running the command (after a PATH change, say).
  const recheck = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="agent-run-recheck"
      onClick={() => onCheck(run)}
    >
      {t("Recheck")}
    </Button>
  )
  const done = (
    <Button type="button" size="sm" data-testid="agent-run-done" onClick={onClose}>
      {t("Done")}
    </Button>
  )
  if (state === "authenticated") {
    return (
      <>
        <span className="min-w-0 flex-1 text-emerald-600">
          {run.kind === "sign-in"
            ? `${t("Signed in to")} ${run.label}.`
            : `${run.label} ${t("is installed and signed in.")}`}
        </span>
        {done}
      </>
    )
  }
  if (state === "unauthenticated") {
    return run.kind === "sign-in" ? (
      <>
        <span className="min-w-0 flex-1 text-amber-600 dark:text-amber-400">
          {run.label} {t("is still not signed in.")}
        </span>
        {retry}
      </>
    ) : (
      <>
        <span className="min-w-0 flex-1 text-emerald-600">
          {run.label} {t("is installed. Sign in next.")}
        </span>
        <Button
          type="button"
          size="sm"
          data-testid="agent-run-sign-in"
          onClick={() => onStart(run.agentId, run.label, "sign-in")}
        >
          {t("Sign in")}
        </Button>
      </>
    )
  }
  if (state === "missing") {
    return (
      <>
        <span className="min-w-0 flex-1 text-amber-600 dark:text-amber-400">
          {run.kind === "install"
            ? `${t("PI Lab cannot find")} ${run.label} ${t("yet. If the installer asked you to add a folder to your PATH, do that, then Recheck.")}`
            : `${t("PI Lab cannot find")} ${run.label}.`}
        </span>
        {recheck}
        {retry}
      </>
    )
  }
  return (
    <>
      <WindowNotice
        role="alert"
        testId="agent-status-error"
        message={run.result.message ?? t("Status check failed")}
      />
      {recheck}
      {retry}
    </>
  )
}
