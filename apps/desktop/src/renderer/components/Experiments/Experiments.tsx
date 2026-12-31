import { useQuery } from "@tanstack/react-query"
import { ChevronRight, PanelsTopLeft } from "lucide-react"
import { lazy, Suspense, useState } from "react"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import { experimentMachine, experimentStatus } from "../../../shared/experimentView"
import { useTranslate } from "../../i18n/language"
import { WindowNotice } from "../../notifications/WindowNotice"
import { menuHandlers } from "../../routes/_shell/components/PaperMenu"
import { useTRPC } from "../../trpc/react"
import { ExperimentSetup } from "./ExperimentSetup"
import { usePanelInput } from "./panelInput"
import { ResultWarnings } from "./ResultWarnings"
import { type ExperimentTarget, useExperimentActions } from "./useExperimentActions"

const OverviewDialog = lazy(() =>
  import("./OverviewDialog").then((m) => ({ default: m.OverviewDialog })),
)

const heading = "font-medium text-foreground text-[13px]"
const button = "flex items-center gap-1.5 rounded-md border border-border px-2 py-1 hover:bg-muted"

/** The project's list knows its own project. Archived experiments are not listed here. */
function actionTarget(projectId: string, item: ExperimentItem): ExperimentTarget {
  return {
    projectId,
    id: item.id,
    title: item.title,
    machine: experimentMachine(item),
    command: item.command,
    folder: item.folder ?? null,
    archived: false,
  }
}

/** The sidebar mounts only the selected tab. */
function usePanel(projectId: string) {
  const input = usePanelInput(projectId)
  const trpc = useTRPC()
  return useQuery(
    trpc.science.experiments.panel.queryOptions(input, { retry: false, refetchInterval: 5000 }),
  )
}

/** Keep partial results visible while a notice names the problems. */
function Feedback({ query }: { query: ReturnType<typeof usePanel> }) {
  const t = useTranslate()
  if (query.isPending) return <p className="py-3 text-muted-foreground">{t("Loading…")}</p>
  if (query.isError)
    return (
      <WindowNotice
        role="alert"
        persistent
        message={query.error.message}
        action={
          <button type="button" className={button} onClick={() => void query.refetch()}>
            {t("Retry")}
          </button>
        }
      />
    )
  return <ResultWarnings warnings={query.data.warnings} />
}

const colors: Record<string, string> = {
  RUNNING: "bg-sky-500",
  COMPLETED: "bg-emerald-500",
  FAILED: "bg-destructive",
  ABORTED: "bg-destructive",
  STALLED: "bg-amber-500",
  QUEUED: "bg-amber-500",
}

/** Preserve the actual status reported for this row or run. */
function Status({ status }: { status: string }) {
  const t = useTranslate()
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px]">
      <span
        aria-hidden
        className={`size-1.5 shrink-0 rounded-full ${colors[status.toUpperCase()] ?? "bg-muted-foreground"}`}
      />
      {status || t("Unknown")}
    </span>
  )
}

/** The project's experiments. A click on one opens its folder in Analysis. */
export function ExperimentsList({ projectId }: { projectId: string }) {
  const t = useTranslate()
  const [overview, setOverview] = useState(false)
  const query = usePanel(projectId)
  const actions = useExperimentActions({ onLeave: () => undefined })
  const { open } = actions
  return (
    <div
      data-testid="experiments-list"
      className="min-h-0 flex-1 overflow-y-auto text-xs [overflow-wrap:anywhere]"
    >
      <button
        type="button"
        data-testid="experiment-overview"
        className="flex w-full items-center gap-2 border-border border-b px-3 py-2 text-xs hover:bg-muted"
        onClick={() => setOverview(true)}
      >
        <PanelsTopLeft aria-hidden className="size-3.5 text-muted-foreground" />
        {t("All experiments")}
        <ChevronRight aria-hidden className="ml-auto size-3.5 text-muted-foreground" />
      </button>
      {overview && (
        <Suspense fallback={t("Loading…")}>
          <OverviewDialog projectId={projectId} onClose={() => setOverview(false)} />
        </Suspense>
      )}
      <ExperimentSetup projectId={projectId} />
      <div className="px-3">
        <Feedback query={query} />
        {query.data?.experiments.length === 0 && (
          <p className="py-3 text-muted-foreground">
            {t(
              "No experiments found. Check the project paths in Experiment settings or create a template.",
            )}
          </p>
        )}
      </div>
      {actions.element}
      {query.data?.experiments.map((item) => (
        <button
          key={item.id}
          title={open ? item.title : t("Analysis is turned off")}
          aria-disabled={!open}
          {...menuHandlers((place) => actions.openMenu(actionTarget(projectId, item), place))}
          data-testid={`experiment-row-${item.id}`}
          type="button"
          onClick={() => open?.(actionTarget(projectId, item))}
          className="flex w-full items-center gap-2 border-b border-border px-3 py-2.5 text-left hover:bg-muted"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className={heading}>{item.id}</span>
            <span className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
              {experimentMachine(item) && <span>{experimentMachine(item)}</span>}
              <span>
                {t("Runs")} {item.runs.length}
              </span>
            </span>
          </span>
          <Status status={experimentStatus(item)} />
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      ))}
    </div>
  )
}
