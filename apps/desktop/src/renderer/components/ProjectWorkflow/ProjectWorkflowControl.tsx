import type { WorkflowTask } from "@pi-lab/local-db"
import { cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CloudDownload, FileText, GitMerge, type LucideIcon } from "lucide-react"
import { lazy, Suspense, useState } from "react"
import { useTranslate } from "../../i18n/language"
import { useTRPC } from "../../trpc/react"
import type { RouterOutputs } from "../../trpc/types"
import { useSkillLink } from "./SkillNotLinkedDialog"

type ProjectWorkflowStatusData = RouterOutputs["workflows"]["status"]
type ProjectWorkflowRecordData = ProjectWorkflowStatusData["summary"]

const WorkflowResultDialog = lazy(() =>
  import("./WorkflowResultDialog").then((module) => ({ default: module.WorkflowResultDialog })),
)

/**
 * The stateful control for a background project workflow ("Project summary" /
 * "Fetch remote experiments"), used on both the Dashboard card (compact,
 * icon-only), the project-view header (icon: a square icon-only button) and
 * the Analysis top bar (labeled). It is driven entirely by
 * `workflows.status`, so both surfaces reflect the same live state and a run
 * started on one shows as running on the other.
 *
 * Every click opens the result window immediately, so the user can watch the run
 * live from the very first click. States:
 *   - `idle`    — never run; clicking starts a background run AND opens the window
 *                 on the live activity stream.
 *   - `running` — a run is in flight; the control shows a moving orange underline.
 *                 Clicking opens the result window to watch the agent's live output.
 *   - `done`    — a cached result exists; clicking opens the result window (the
 *                 report rendered as markdown, plus the run's log) AND re-checks
 *                 (the run returns the cache when the git state is unchanged, or
 *                 re-runs when it changed).
 *   - `error`   — the last run failed / timed out; clicking opens the window
 *                 (showing the failure) and re-checks.
 * The window also carries a Recheck button that forces a fresh run in place.
 */

type WorkflowControlState = "idle" | "running" | "done" | "error"

interface TaskMeta {
  icon: LucideIcon
  label: string
  /** Heading shown above the markdown-rendered report in the result window. */
  reportHeading: string
  guidance: string
}

const TASK_META: Record<WorkflowTask, TaskMeta> = {
  "plan-research": {
    icon: FileText,
    label: "Plan research",
    reportHeading: "Research plan",
    guidance: "",
  },
  summary: {
    icon: FileText,
    label: "Project summary",
    reportHeading: "Project status",
    guidance: "Check RESEARCH.md for the updated status.",
  },
  "latex-merge": {
    icon: GitMerge,
    label: "Agent merge",
    reportHeading: "Agent merge",
    guidance: "",
  },
  "fetch-experiments": {
    icon: CloudDownload,
    label: "Fetch experiments",
    reportHeading: "Fetch results",
    guidance: "Fetched — check Analysis for the results.",
  },
}

/** The user-facing label of a background workflow task, e.g. "Plan research". */
export function workflowTaskLabel(task: WorkflowTask): string {
  return TASK_META[task].label
}

/** The status record of one task in a `workflows.status` result. */
function taskRecord(
  status: ProjectWorkflowStatusData | undefined,
  task: WorkflowTask,
): ProjectWorkflowRecordData | undefined {
  if (!status) return undefined
  if (task === "summary") return status.summary
  if (task === "plan-research") return status.planResearch
  if (task === "latex-merge") return status.latexMerge
  return status.fetchExperiments
}

/**
 * The result/progress window of one background workflow, opened from outside
 * its control (the Project Agents box). Same window and Recheck as the control.
 */
export function ProjectWorkflowDialog({
  projectId,
  projectName,
  task,
  onClose,
}: {
  projectId: string
  projectName: string
  task: WorkflowTask
  onClose: () => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const statusQuery = useQuery(
    trpc.workflows.status.queryOptions(
      { projectId },
      {
        staleTime: 0,
        refetchInterval: (query) => (taskRecord(query.state.data, task)?.running ? 800 : false),
      },
    ),
  )
  const run = useMutation(
    trpc.workflows.run.mutationOptions({
      onSettled: () =>
        void queryClient.invalidateQueries({
          queryKey: trpc.workflows.status.queryKey({ projectId }),
        }),
    }),
  )
  const record = taskRecord(statusQuery.data, task)
  const meta = TASK_META[task]
  return (
    <Suspense fallback={<div role="status">{t("Loading routine result…")}</div>}>
      <WorkflowResultDialog
        projectId={projectId}
        task={task}
        title={t(meta.label)}
        reportHeading={t(meta.reportHeading)}
        projectName={projectName}
        running={run.isPending || Boolean(record?.running)}
        result={record?.result ?? ""}
        requestError={statusQuery.error?.message ?? run.error?.message}
        errorMessage={record?.errorMessage ?? null}
        lastCheckedAt={record?.lastCheckedAt ?? 0}
        guidance={t(meta.guidance)}
        onRecheck={() => run.mutateAsync({ projectId, task, force: true })}
        onClose={onClose}
      />
    </Suspense>
  )
}

// State tints. Only a *running* control is coloured — a brand-orange underline
// moves beneath it, so "thinking" is the one thing that stands out.
// Completed and failed attempts stay neutral; the popup preserves their result.
const STATE_TINT: Record<WorkflowControlState, string> = {
  idle: "border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
  running: "border-brand/60 text-foreground",
  done: "border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
  error: "border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
}

export function ProjectWorkflowControl({
  projectId,
  projectName,
  task,
  variant,
  testId,
  instructions,
  disabled,
  disabledReason,
  label,
}: {
  projectId: string
  projectName: string
  task: WorkflowTask
  variant: "compact" | "icon" | "labeled"
  /** Stable data-testid for the control (e.g. `project-card-summary`). */
  testId: string
  /** Extra prompt instructions for the fetch task (from Settings); ignored otherwise. */
  instructions?: string
  disabled?: boolean
  disabledReason?: string
  /** Button text in place of the task's own label (e.g. "Generate project summary"). */
  label?: string
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const [dialogOpen, setDialogOpen] = useState(false)
  // Plan research needs a skill linked in Settings; without one it shows a popup instead.
  const skillLink = useSkillLink("plan-research")

  const statusQuery = useQuery(
    trpc.workflows.status.queryOptions(
      { projectId },
      {
        staleTime: 0,
        // Poll only while a run is in flight, so both surfaces converge to the
        // completed state without polling forever.
        refetchInterval: (query) => {
          const data = query.state.data
          const anyRunning = Boolean(
            data?.summary?.running ||
              data?.fetchExperiments?.running ||
              data?.planResearch?.running,
          )
          return anyRunning ? 800 : false
        },
      },
    ),
  )

  const record =
    task === "summary"
      ? statusQuery.data?.summary
      : task === "plan-research"
        ? statusQuery.data?.planResearch
        : statusQuery.data?.fetchExperiments

  const invalidateStatus = () =>
    void queryClient.invalidateQueries({ queryKey: trpc.workflows.status.queryKey({ projectId }) })

  const run = useMutation(trpc.workflows.run.mutationOptions({ onSettled: invalidateStatus }))

  const running = run.isPending || Boolean(record?.running)
  const state: WorkflowControlState = running
    ? "running"
    : record?.errorMessage
      ? "error"
      : record
        ? "done"
        : "idle"

  const triggerRun = () => {
    if (running || disabled) return
    run.mutate({ projectId, task, ...(instructions !== undefined ? { instructions } : {}) })
  }

  const onClick = () => {
    if (disabled) return
    if (task === "plan-research" && !skillLink.linked) {
      skillLink.showNotLinked()
      return
    }
    // Every click opens the window so the run is watchable from the first click.
    // triggerRun is a no-op while a run is already in flight (it guards on
    // `running`), so a running control just opens the window to watch; an idle
    // control starts a run and watches; a done/error control re-checks and shows
    // its cached result.
    setDialogOpen(true)
    triggerRun()
  }

  // Force a fresh run from inside the window (the Recheck button), bypassing the
  // git-state cache. Returns the mutation promise so the window can re-subscribe
  // to the new run's live stream once it has started.
  const recheck = () =>
    run.mutateAsync({
      projectId,
      task,
      force: true,
      ...(instructions !== undefined ? { instructions } : {}),
    })

  const meta = TASK_META[task]
  const Icon = meta.icon
  const buttonLabel = label ?? t(meta.label)

  const ariaLabel =
    state === "running"
      ? `${buttonLabel} ${t("for")} ${projectName} — ${t("working")}`
      : state === "done"
        ? `${buttonLabel} ${t("for")} ${projectName} — ${t("done, view result")}`
        : state === "error"
          ? `${buttonLabel} ${t("for")} ${projectName} — ${t("failed, view error")}`
          : `${buttonLabel} ${t("for")} ${projectName}`

  const compact =
    "relative inline-flex h-7 flex-1 items-center justify-center rounded-md border outline-none transition-colors focus-visible:bg-accent/60 disabled:cursor-not-allowed"
  const icon =
    "relative flex size-7 items-center justify-center rounded-md border outline-none transition-colors focus-visible:bg-accent/60 disabled:cursor-not-allowed"
  const labeled =
    "relative flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-xs outline-none transition-colors disabled:cursor-not-allowed"

  return (
    <>
      {skillLink.dialog}
      <button
        type="button"
        data-testid={testId}
        data-state={state}
        disabled={disabled}
        aria-label={ariaLabel}
        title={disabledReason ?? buttonLabel}
        data-feature-label={buttonLabel}
        data-feature-help={
          disabledReason ??
          `${buttonLabel} ${t("for")} ${projectName} — ${t("Runs as a background task; click while running to watch its live output, or when done to view the result and re-check")}`
        }
        onClick={onClick}
        className={cn(
          variant === "compact" ? compact : variant === "icon" ? icon : labeled,
          STATE_TINT[state],
        )}
      >
        {variant === "compact" ? (
          <Icon
            className={cn("size-4 shrink-0", state === "running" && "opacity-70")}
            aria-hidden
          />
        ) : variant === "icon" ? (
          <Icon
            className={cn("size-3.5 shrink-0", state === "running" && "opacity-70")}
            aria-hidden
          />
        ) : (
          <>
            <Icon
              className={cn("size-3.5 shrink-0", state === "running" && "opacity-70")}
              aria-hidden
            />
            <span>{state === "running" ? t("Working") : buttonLabel}</span>
          </>
        )}
        {/* A compositor-friendly moving underline — only while working. */}
        {state === "running" ? <span className="pi-lab-workflow-sweep" aria-hidden /> : null}
      </button>

      {dialogOpen ? (
        <Suspense fallback={<div role="status">{t("Loading routine result…")}</div>}>
          <WorkflowResultDialog
            projectId={projectId}
            task={task}
            title={t(meta.label)}
            reportHeading={t(meta.reportHeading)}
            projectName={projectName}
            running={state === "running"}
            result={record?.result ?? ""}
            requestError={run.error?.message ?? statusQuery.error?.message}
            errorMessage={record?.errorMessage ?? null}
            lastCheckedAt={record?.lastCheckedAt ?? 0}
            guidance={t(meta.guidance)}
            onRecheck={recheck}
            onClose={() => setDialogOpen(false)}
          />
        </Suspense>
      ) : null}
    </>
  )
}
