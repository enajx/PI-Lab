import { useMutation, useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { FlaskConical, NotebookPen, Plus, Waypoints } from "lucide-react"
import { Fragment, type ReactNode, useId, useRef, useState } from "react"
import { useTranslate } from "../../i18n/language"
import {
  type HeaderShortcutsView,
  useHeaderShortcuts,
  useSkillShortcuts,
} from "../../preferences/preferences"
import { withLaunchId } from "../../trpc/launch"
import { useTRPC } from "../../trpc/react"
import { usePopupDismiss } from "../usePopupDismiss"
import { SkillShortcutPicker } from "./SkillShortcutPicker"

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

type Menu = "skills" | "add" | "routines" | null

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

const menuClass =
  "absolute top-9 right-0 z-50 max-h-[70vh] w-max min-w-48 max-w-72 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl [&>button]:h-auto [&>button]:w-full [&>button]:justify-start [&>button]:gap-2 [&>button]:border-0 [&>button]:px-2 [&>button]:py-1.5 [&>button]:text-left [&>button]:text-sm [&>button]:text-foreground [&>button]:after:truncate [&>button]:after:content-[attr(data-feature-label)]"

/** Project actions share a skills menu. Routines always run against their own project. */
export function HeaderShortcuts({
  view,
  projectId,
  onSkillSessionStarted,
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
  const menuId = useId()
  const testId = TEST_ID_PREFIX[view]
  const [saved, setSaved] = useSkillShortcuts()
  const [menu, setMenu] = useState<Menu>(null)
  const host = useRef<HTMLFieldSetElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const routineToggle = useRef<HTMLButtonElement>(null)
  usePopupDismiss(menu !== null, [host], () => setMenu(null))

  const routinesQuery = useQuery(
    trpc.automations.list.queryOptions(undefined, { enabled: menu === "routines", staleTime: 0 }),
  )
  const routines = routinesQuery.data?.filter((entry) => entry.projectId === projectId) ?? []
  const runRoutine = useMutation(trpc.automations.runNow.mutationOptions())
  const runSkill = useMutation(withLaunchId(trpc.sessions.startSkill.mutationOptions()))
  const onRoutine = (automationId: string) => {
    onError(null)
    setMenu(null)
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

  const skillButton = (slug: string) => {
    const journal = slug === "research-diary"
    const label = journal ? t("Update research journal") : slug
    const Icon = journal ? NotebookPen : FlaskConical
    return (
      <button
        key={slug}
        type="button"
        data-testid={`${testId}-shortcut-skill-${slug}`}
        title={label}
        aria-label={label}
        data-feature-label={label}
        disabled={!projectId || runSkill.isPending}
        className={shortcutButtonClass}
        onClick={() => {
          if (!projectId) return
          onError(null)
          runSkill.mutate(
            { projectId, skillSlug: slug, origin: view },
            {
              onSuccess: (result) => {
                onSkillSessionStarted(result)
                if (result.warning) onError(result.warning)
              },
              onError: (error) => onError(error.message),
            },
          )
        }}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden />
      </button>
    )
  }

  const skillsOpen = menu === "skills" || menu === "add"
  const actions = shortcuts.filter(
    (id) => !["sync", "research-diary", "project-status"].includes(id),
  )
  const builtIn = (id: string) => builtins.find((entry) => entry.id === id)?.node
  return (
    <>
      {picker}
      <fieldset
        ref={host}
        className="app-no-drag relative flex shrink-0 gap-2"
        onKeyDown={(event) => {
          if (event.key === "Escape") (skillsOpen ? toggle : routineToggle).current?.focus()
        }}
      >
        <button
          type="button"
          ref={toggle}
          title={t("Skills")}
          aria-label={t("Skills")}
          data-testid={`${testId}-actions`}
          aria-expanded={skillsOpen}
          aria-controls={menu === "add" ? `${menuId}-add` : menuId}
          className={headerIconButtonClass}
          onClick={() => setMenu(skillsOpen ? null : "skills")}
        >
          <FlaskConical className="size-4" aria-hidden />
        </button>
        {/* Keep active workflows and their portalled dialogs mounted after closing. */}
        <fieldset
          id={menuId}
          hidden={menu !== "skills"}
          aria-label={t("Skills")}
          onClickCapture={(event) => {
            if (
              event.target instanceof Element &&
              event.currentTarget.contains(event.target) &&
              event.target.closest("button:enabled")
            ) {
              setMenu(null)
              toggle.current?.focus()
            }
          }}
          className={menuClass}
        >
          {builtIn("project-status")}
          {actions.map((id) => (
            <Fragment key={id}>{builtIn(id)}</Fragment>
          ))}
          {skillButton("research-diary")}
          {saved.map(skillButton)}
          <hr className="mx-2 my-1 border-border" />
          <button
            type="button"
            data-testid={`${testId}-shortcuts-add`}
            aria-label={t("Add skill shortcut")}
            data-feature-label={t("Add skill shortcut")}
            disabled={!projectId}
            className={shortcutButtonClass}
            onClick={() => setMenu("add")}
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
        </fieldset>
        {menu === "add" && projectId && (
          <div id={`${menuId}-add`} className={menuClass}>
            <SkillShortcutPicker
              projectId={projectId}
              saved={saved}
              onBack={() => setMenu("skills")}
              onSave={(slugs) => {
                setSaved(slugs)
                setMenu("skills")
                toggle.current?.focus()
              }}
            />
          </div>
        )}
        <button
          type="button"
          ref={routineToggle}
          title={t("Routines")}
          aria-label={t("Routines")}
          data-testid={`${testId}-routines`}
          aria-expanded={menu === "routines"}
          aria-controls={menu === "routines" ? `${menuId}-routines` : undefined}
          className={headerIconButtonClass}
          disabled={!projectId}
          onClick={() => setMenu(menu === "routines" ? null : "routines")}
        >
          <Waypoints className="size-4" aria-hidden />
        </button>
        {menu === "routines" && (
          <fieldset id={`${menuId}-routines`} className={menuClass} aria-label={t("Routines")}>
            {routinesQuery.isError ? (
              <p role="alert" className="p-2 text-sm">
                {t("Could not read routines:")} {routinesQuery.error.message}
              </p>
            ) : routinesQuery.isLoading ? (
              <p className="p-2 text-sm">{t("Loading…")}</p>
            ) : !routines.length ? (
              <p className="p-2 text-sm">{t("No routines for this project")}</p>
            ) : (
              routines.map((routine) => (
                <button
                  type="button"
                  key={routine.id}
                  data-testid={`${testId}-shortcut-routine-${routine.id}`}
                  title={`${t("Run the routine now:")} ${routine.name}`}
                  data-feature-label={routine.name}
                  aria-label={routine.name}
                  disabled={runRoutine.isPending}
                  className={shortcutButtonClass}
                  onClick={() => onRoutine(routine.id)}
                >
                  <Waypoints className="size-3.5 shrink-0" aria-hidden />
                </button>
              ))
            )}
          </fieldset>
        )}
      </fieldset>
      {shortcuts.includes("sync") ? builtIn("sync") : null}
    </>
  )
}
