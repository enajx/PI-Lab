import { useMutation, useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { Waypoints } from "lucide-react"
import { Fragment, type ReactNode } from "react"
import { useTranslate } from "../../i18n/language"
import { type HeaderShortcutsView, useHeaderShortcuts } from "../../preferences/preferences"
import { useTRPC } from "../../trpc/react"

/** One of a view's own top bar buttons. */
export interface BuiltinShortcut {
  /** Saved id (see `DEFAULT_HEADER_SHORTCUTS`). */
  id: string
  /** User facing label, already translated. */
  label: string
  /** The button itself, rendered by the view so its launch state stays there. */
  node: ReactNode
}

/** A skill session a top bar button started, for the view to open as a tab. */
export interface StartedSkillSession {
  sessionId: string
  agentId: string
  label: string
  kind: "branch" | "worktree"
}

const ROUTINE_PREFIX = "routine:"

/** The data-testid prefix of each view's shortcut elements. */
const TEST_ID_PREFIX: Record<HeaderShortcutsView, string> = {
  project: "project-view",
  latex: "latex",
  tasks: "tasks",
  analysis: "analysis",
}

/**
 * The top bars' square icon-only buttons (project view, LaTeX Editor, Analysis,
 * Tasks). Each names itself in `aria-label`, `title` and `data-feature-label`.
 */
export const headerIconButtonClass =
  "flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-hover-foreground focus-visible:bg-accent/60 disabled:cursor-not-allowed disabled:opacity-50"

const shortcutButtonClass =
  "flex items-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-hover-foreground focus-visible:bg-accent/60 disabled:cursor-not-allowed disabled:opacity-50"

/**
 * Keeps non-navigation actions and the project picker in the top bar. The
 * shortcut menu, skill launches, and navigation actions are removed.
 */
export function HeaderShortcuts({
  view,
  picker,
  builtins,
  onError,
}: {
  view: HeaderShortcutsView
  projectId: string | null
  /** A view's project selector, or null. */
  picker: ReactNode
  builtins: BuiltinShortcut[]
  onSkillSessionStarted: (session: StartedSkillSession) => void
  onError: (message: string | null) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const navigate = useNavigate()
  const [shortcuts] = useHeaderShortcuts(view)
  const testId = TEST_ID_PREFIX[view]

  const hasRoutine = shortcuts.some((id) => id.startsWith(ROUTINE_PREFIX))
  const routinesQuery = useQuery({
    ...trpc.automations.list.queryOptions(),
    enabled: hasRoutine,
  })
  const runRoutine = useMutation(trpc.automations.runNow.mutationOptions())

  const routines = routinesQuery.data ?? []

  const onRoutine = (automationId: string) => {
    onError(null)
    runRoutine.mutate(
      { id: automationId },
      {
        onSuccess: (result) =>
          void navigate({
            to: "/automations",
            search: result.runId
              ? {
                  notificationId: `header-shortcut-${result.runId}`,
                  notificationWorkflowId: automationId,
                  notificationRunId: result.runId,
                }
              : {},
          }),
        onError: (error) => onError(error.message),
      },
    )
  }

  const renderShortcut = (id: string): ReactNode => {
    if (id.startsWith("skill:")) return null
    const builtin = builtins.find((entry) => entry.id === id)
    if (builtin)
      return ["tasks", "paper"].includes(id) ? null : <Fragment key={id}>{builtin.node}</Fragment>
    if (id.startsWith(ROUTINE_PREFIX)) {
      const automationId = id.slice(ROUTINE_PREFIX.length)
      const routine = routines.find((entry) => entry.id === automationId)
      const missing = routinesQuery.isSuccess && !routine
      const reason = routinesQuery.isError
        ? `${t("Could not read routines:")} ${routinesQuery.error.message}`
        : missing
          ? t("This routine no longer exists")
          : `${t("Run the routine now:")} ${routine?.name ?? ""}`
      return (
        <button
          key={id}
          type="button"
          data-testid={`${testId}-shortcut-routine-${automationId}`}
          title={reason}
          data-feature-label={routine?.name ?? t("Routine")}
          aria-busy={runRoutine.isPending}
          disabled={!routine || runRoutine.isPending}
          onClick={() => onRoutine(automationId)}
          className={shortcutButtonClass}
        >
          <Waypoints className="size-3.5 shrink-0" aria-hidden />
          <span>{routine?.name ?? t("Routine")}</span>
        </button>
      )
    }
    return null
  }

  return (
    <>
      {picker}
      {shortcuts.map(renderShortcut)}
    </>
  )
}
