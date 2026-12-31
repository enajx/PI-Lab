import { useQuery } from "@tanstack/react-query"
import {
  ArrowUpRight,
  ChevronRight,
  FileCode2,
  GitCompare,
  Laptop,
  Maximize2,
  PanelsTopLeft,
  Server,
  Terminal,
} from "lucide-react"
import { lazy, Suspense, useState } from "react"
import type { ExperimentItem, ExperimentRun } from "../../../shared/experimentPanel"
import { experimentMachine, experimentStatus } from "../../../shared/experimentView"
import { workDuration } from "../../Chat/promptButtons"
import { useTranslate } from "../../i18n/language"
import { WindowNotice } from "../../notifications/WindowNotice"
import { menuHandlers } from "../../routes/_shell/components/PaperMenu"
import { useTRPC } from "../../trpc/react"
import { ExperimentSetup } from "./ExperimentSetup"
import { LiveMetric } from "./LiveMetric"
import { usePanelInput } from "./panelInput"
import { ResultWarnings } from "./ResultWarnings"
import { type ExperimentTarget, useExperimentActions } from "./useExperimentActions"

const OverviewDialog = lazy(() =>
  import("./TrackingDialog").then((m) => ({ default: m.OverviewDialog })),
)
const TrackingDialog = lazy(() =>
  import("./TrackingDialog").then((m) => ({ default: m.TrackingDialog })),
)

interface PanelProps {
  projectId: string
  onOpen: (id: string) => void
}

const heading = "font-medium text-foreground text-[13px]"
const section = "flex flex-col gap-2 border-t border-border py-3"
const button =
  "flex items-center gap-1.5 rounded-md border border-border px-2 py-1 hover:bg-muted aria-pressed:bg-muted"

/** The project's list knows its own project. Archived experiments are not listed here. */
function actionTarget(projectId: string, item: ExperimentItem): ExperimentTarget {
  return {
    projectId,
    id: item.id,
    title: item.title,
    status: experimentStatus(item),
    machine: experimentMachine(item),
    command: item.command,
    folder: item.folder ?? null,
    archived: false,
  }
}

/** The sidebar mounts only the selected tab. */
function usePanel(projectId: string, id: string | undefined) {
  const input = usePanelInput(projectId)
  const trpc = useTRPC()
  return useQuery(
    trpc.science.experiments.panel.queryOptions(
      { ...input, id },
      { retry: false, refetchInterval: 5000 },
    ),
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

/** Open each experiment in its own right-panel tab. */
export function ExperimentsList({ projectId, onOpen }: PanelProps) {
  const t = useTranslate()
  const [overview, setOverview] = useState(false)
  const query = usePanel(projectId, undefined)
  const actions = useExperimentActions({
    onOpen: ({ id }) => onOpen(id),
    onLeave: () => undefined,
  })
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
          <OverviewDialog
            projectId={projectId}
            onOpen={onOpen}
            onClose={() => setOverview(false)}
          />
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
          title={item.title}
          {...menuHandlers((place) => actions.openMenu(actionTarget(projectId, item), place))}
          data-testid={`experiment-row-${item.id}`}
          type="button"
          onClick={() => onOpen(item.id)}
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

const actions = { Logs: Terminal, Code: FileCode2, Diff: GitCompare }
type Action = keyof typeof actions

/** Read log tails and source only after a request. Keep an open log current. */
function Inspect({ projectId, id, run }: { projectId: string; id: string; run: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const input = usePanelInput(projectId)
  const [kind, setKind] = useState<Action | null>(null)
  const query = useQuery(
    trpc.science.experiments.inspect.queryOptions(
      { ...input, id, run, kind: kind ?? "Logs" },
      {
        enabled: kind !== null,
        refetchInterval: kind === "Logs" ? 5000 : false,
        retry: false,
        gcTime: 0,
      },
    ),
  )
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(actions) as Action[]).map((action) => {
          const Icon = actions[action]
          return (
            <button
              key={action}
              type="button"
              className={button}
              aria-pressed={kind === action}
              onClick={() => setKind(kind === action ? null : action)}
            >
              <Icon aria-hidden className="size-3.5" />
              {t(action)}
            </button>
          )
        })}
      </div>
      {kind &&
        (query.isError ? (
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
        ) : (
          <pre className="max-h-72 overflow-auto rounded-md border border-border bg-muted/40 p-2 text-[11px]">
            {query.isPending ? t("Loading…") : query.data || t("No data available.")}
          </pre>
        ))}
    </>
  )
}

/** Keep the latest run and history rows consistent. */
function RunRow({ run }: { run: ExperimentRun }) {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span>{run.name}</span>
      <Status status={run.status} />
      {run.step != null && (
        <span className="text-muted-foreground tabular-nums">
          {t("Step")} {run.step}
          {run.totalSteps != null ? ` / ${run.totalSteps}` : null}
        </span>
      )}
      {run.duration != null && (
        <span className="ml-auto tabular-nums">{workDuration(run.duration * 1000)}</span>
      )}
    </div>
  )
}

/** The newest run, on the machine it ran on. */
function LatestRun({ run, host }: { run: ExperimentRun; host: string }) {
  const t = useTranslate()
  const local = host.toLowerCase() === "local"
  const Icon = local ? Laptop : Server
  return (
    <section className={section}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={heading}>{t("Latest run")}</h3>
        {host && (
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <Icon aria-hidden className="size-3.5 shrink-0" />
            {local ? t("This machine") : host}
          </span>
        )}
      </div>
      <RunRow run={run} />
      {run.phases.length > 0 && (
        <ol className="flex flex-wrap gap-1.5 text-muted-foreground">
          {run.phases.map((phase, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: Phases can repeat and carry no component state.
            <li key={`${i}-${phase}`} className="flex items-center gap-1">
              {i > 0 && <ChevronRight aria-hidden className="size-3" />}
              {phase}
            </li>
          ))}
        </ol>
      )}
      {run.metrics.length === 0 && (
        <p className="text-muted-foreground">{t("No metrics recorded yet.")}</p>
      )}
      {run.metrics.map((metric, index) => (
        <LiveMetric key={metric.name} metric={metric} index={index} count={run.metrics.length} />
      ))}
    </section>
  )
}

/** Prefer values recorded at launch over the experiment defaults. */
function GitInfo({ item }: { item: ExperimentItem }) {
  const t = useTranslate()
  const run = item.runs[0]
  const fields = [
    [t("Branch"), run?.branch || item.branch],
    [t("Commit"), run?.commit || item.commit],
    [t("Parent branch"), item.parentBranch],
    [t("Created"), item.created],
    [t("Run command"), run?.command || item.command],
  ]
  return (
    <section className={section}>
      <h3 className={heading}>{t("Git")}</h3>
      {fields.some(([, value]) => value) ? (
        <dl className="flex flex-col gap-1.5">
          {fields.map(
            ([name, value]) =>
              value && (
                <div key={name} className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground">{name}</dt>
                  <dd className="whitespace-pre-wrap font-mono">{value}</dd>
                </div>
              ),
          )}
        </dl>
      ) : (
        <p className="text-muted-foreground">{t("No Git details recorded.")}</p>
      )}
    </section>
  )
}

/** Show only the selected experiment, including runs from earlier launches. */
export function ExperimentDetail({ projectId, id, onOpen }: PanelProps & { id: string }) {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const query = usePanel(projectId, id)
  const item = query.data?.experiments.find((entry) => entry.id === id)
  const latest = item?.runs[0]
  // The ID names the experiment, so its title or question belongs with the description.
  const description = [...new Set([item?.title, item?.description])].filter(
    (text): text is string => Boolean(text) && text !== id,
  )
  return (
    <article
      data-testid="experiment-detail"
      className="min-h-0 flex-1 select-text overflow-y-auto px-3 text-xs leading-relaxed [overflow-wrap:anywhere]"
    >
      <Feedback query={query} />
      {!item && query.isSuccess && (
        <p className="py-3 text-muted-foreground">
          {t("Experiment not found.")} {id}
        </p>
      )}
      {item && (
        <>
          <header className="flex flex-col gap-3 py-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="font-semibold text-base leading-snug">{id}</h2>
              </div>
              <Status status={experimentStatus(item)} />
            </div>
            <button
              type="button"
              data-testid="experiment-workspace"
              className={`${button} justify-center py-1.5`}
              onClick={() => setExpanded(true)}
            >
              <Maximize2 className="size-3.5" aria-hidden />
              {t("Explore experiment")}
            </button>
            {expanded && (
              <Suspense fallback={t("Loading…")}>
                <TrackingDialog
                  key={JSON.stringify([projectId, id])}
                  projectId={projectId}
                  id={id}
                  section="runs"
                  onClose={() => setExpanded(false)}
                />
              </Suspense>
            )}
            <Inspect projectId={projectId} id={id} run={latest?.name ?? ""} />
          </header>
          {description.length > 0 && (
            <section className={section}>
              <h3 className={heading}>{t("Description")}</h3>
              {description.map((text) => (
                <p key={text} className="whitespace-pre-wrap">
                  {text}
                </p>
              ))}
            </section>
          )}
          {latest && <LatestRun run={latest} host={experimentMachine(item)} />}
          <section className={section} data-testid="experiment-history">
            <h3 className={heading}>{t("Run history")}</h3>
            {!latest && <p className="text-muted-foreground">{t("No runs recorded yet.")}</p>}
            {item.runs.map((run) => (
              <div key={run.name}>
                <RunRow run={run} />
                {run.result && <p className="text-muted-foreground">{run.result}</p>}
              </div>
            ))}
          </section>
          {item.parents.length > 0 && (
            <section className={section}>
              <h3 className={heading}>{t("Lineage")}</h3>
              {item.parents.map((parent) => (
                <button
                  key={parent}
                  type="button"
                  className="flex items-center gap-1 self-start text-left hover:underline"
                  onClick={() => onOpen(parent)}
                >
                  {parent}
                  <ArrowUpRight aria-hidden className="size-3.5 shrink-0" />
                </button>
              ))}
            </section>
          )}
          <GitInfo item={item} />
        </>
      )}
    </article>
  )
}
