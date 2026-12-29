import { Badge, Button, cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown, ChevronRight, Pencil, Play, Trash2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useInterfaceLanguage, useTranslate } from "../../../../../../../i18n/language"
import { WindowNotice } from "../../../../../../../notifications/WindowNotice"
import { actionLabels, sourceLabels } from "../../../../../../../triggerLabels"
import { useTRPC } from "../../../../../../../trpc/react"
import type {
  AgentOption,
  AutomationListItem,
  ProjectListItem,
} from "../../../../../../../trpc/types"
import { CreateAutomationForm } from "../CreateAutomationForm"
import { RunsHistory } from "../RunsHistory"
import { CheckInterval } from "./CheckInterval"
import { type TriggerState, TriggerStatus } from "./TriggerStatus"

interface AutomationRowProps {
  automation: AutomationListItem
  projects: ProjectListItem[]
  agents: AgentOption[]
  state?: TriggerState
  /** Resolved display name of the target project, when known. */
  projectName?: string
  /** Called after any mutation that changes the list (toggle / delete / run). */
  onChanged: () => void
  /** Exact run targeted by a native-notification click. */
  targetRunId?: string
}

/** Format an epoch-ms next-run instant for the row, or a dash when none. */
function formatNextRun(nextRunAt: number | null, language: string): string {
  if (nextRunAt === null) return "—"
  return new Date(nextRunAt).toLocaleString(language, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

/** Present a stored check or firing time, or the empty state if it has never happened. */
function RoutineTime({
  timestamp,
  language,
  empty,
}: {
  timestamp: number | null
  language: string
  empty: string
}) {
  if (timestamp === null) return empty
  const date = new Date(timestamp)
  return (
    <time dateTime={date.toISOString()}>
      {date.toLocaleString(language, { dateStyle: "medium", timeStyle: "medium" })}
    </time>
  )
}

/**
 * One automation in the Workflows list: name + cadence summary +
 * next run + enabled and execution-mode controls, with run-now / delete actions
 * and an expandable run history. Mutations call back to refresh the list.
 */
export function AutomationRow({
  automation,
  projects,
  agents,
  state,
  projectName,
  onChanged,
  targetRunId,
}: AutomationRowProps) {
  const [language] = useInterfaceLanguage()
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const detail = useQuery(
    trpc.automations.get.queryOptions(
      { id: automation.id },
      { enabled: editing, staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false },
    ),
  )
  const edit = useMutation(
    trpc.automations.update.mutationOptions({
      onSuccess: () => {
        setEditing(false)
        onChanged()
        queryClient.removeQueries({
          queryKey: trpc.automations.get.queryKey({ id: automation.id }),
        })
      },
    }),
  )
  const trigger = automation.trigger
  const collectionKey = trigger?.source === "zotero" ? trigger.watch : ""
  const collection = useQuery(
    trpc.science.library.getCollection.queryOptions(
      { key: collectionKey },
      { enabled: Boolean(collectionKey) },
    ),
  )
  const rowRef = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (!targetRunId) return
    setExpanded(true)
    rowRef.current?.scrollIntoView?.({ block: "center" })
  }, [targetRunId])

  const setEnabled = useMutation(
    trpc.automations.setEnabled.mutationOptions({ onSuccess: () => onChanged() }),
  )
  const setExecutionMode = useMutation(
    trpc.automations.update.mutationOptions({ onSuccess: () => onChanged() }),
  )
  const remove = useMutation(
    trpc.automations.delete.mutationOptions({ onSuccess: () => onChanged() }),
  )
  const runNow = useMutation(
    trpc.automations.runNow.mutationOptions({
      onSuccess: () => {
        onChanged()
        // Refresh this automation's run history if it is open.
        void queryClient.invalidateQueries({
          queryKey: trpc.automations.listRuns.queryKey({ automationId: automation.id }),
        })
      },
    }),
  )

  // Lightweight latest-run peek for the status dot (only when collapsed; the
  // expanded history fetches the full list).
  const runsQuery = useQuery(
    trpc.automations.listRuns.queryOptions(
      { automationId: automation.id, limit: 1 },
      { staleTime: 0, refetchInterval: 5000 },
    ),
  )
  const latest = runsQuery.data?.[0]

  return (
    <li
      ref={rowRef}
      data-testid="automation-row"
      data-automation-id={automation.id}
      data-enabled={automation.enabled}
      data-highlighted={Boolean(targetRunId)}
      className={cn(
        "ux-panel flex flex-col rounded-lg border border-border bg-card/40",
        targetRunId && "ring-2 ring-brand/70",
      )}
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <button
          type="button"
          data-testid="toggle-runs"
          aria-label={t(expanded ? "Hide runs" : "Show runs")}
          data-feature-help={t("Expand or collapse this routine's recent run history")}
          className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span
              className="truncate font-medium text-foreground text-sm"
              data-testid="automation-name"
            >
              {automation.name}
            </span>
            {latest ? (
              <Badge
                data-testid="latest-run-state"
                variant={latest.state === "failed" ? "destructive" : "secondary"}
                className="shrink-0"
              >
                {t(latest.state)}
              </Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted-foreground text-xs">
            <span data-testid="schedule-summary">
              {trigger && trigger.source !== "time"
                ? t(sourceLabels[trigger.source])
                : automation.scheduleSummary}
            </span>
            {collectionKey && (
              <span className="truncate">· {collection.data?.name ?? collectionKey}</span>
            )}
            {projectName ? <span className="truncate">· {projectName}</span> : null}
            {trigger && <span>{t(actionLabels[trigger.action])}</span>}
            {(!trigger || trigger.action === "agent" || trigger.action === "skill") && (
              <label className="flex items-center gap-1">
                <span>· {t("Execution:")}</span>
                <select
                  data-testid="automation-row-execution-mode"
                  aria-label={`${t("Execution mode for")} ${automation.name}`}
                  data-feature-help={t(
                    "Interactive opens a session you can follow. Run to completion works in the background.",
                  )}
                  value={automation.executionMode}
                  disabled={setExecutionMode.isPending}
                  onChange={(event) =>
                    setExecutionMode.mutate({
                      id: automation.id,
                      executionMode: event.target.value as "interactive" | "noninteractive",
                    })
                  }
                  className="rounded border border-input bg-transparent px-1 py-0.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <option value="interactive">{t("Interactive")}</option>
                  <option value="noninteractive" disabled={trigger?.cwd === "worktree"}>
                    {t("Run to completion")}
                  </option>
                </select>
              </label>
            )}
            {trigger && trigger.source !== "time" ? (
              <>
                {automation.enabled ? (
                  <CheckInterval id={automation.id} minutes={trigger.intervalMinutes} />
                ) : (
                  <span>{t("paused")}</span>
                )}
                {state && (
                  <span data-testid="routine-last-checked">
                    {t("Last checked:")}{" "}
                    <RoutineTime
                      timestamp={state.checkedAt ?? null}
                      language={language}
                      empty={t("Never")}
                    />
                  </span>
                )}
              </>
            ) : (
              <span data-testid="next-run">
                · {t("Next:")}{" "}
                {automation.enabled ? formatNextRun(automation.nextRunAt, language) : t("paused")}
              </span>
            )}
            {runsQuery.isSuccess && (
              <span data-testid="routine-last-triggered">
                {t("Last triggered:")}{" "}
                <RoutineTime
                  timestamp={latest?.createdAt ?? null}
                  language={language}
                  empty={t("Never")}
                />
              </span>
            )}
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="edit-automation"
          title={t("Edit routine")}
          onClick={() => {
            edit.reset()
            setEditing(!editing)
          }}
        >
          <Pencil aria-hidden />
        </Button>
        {(!trigger || trigger.source === "time") && (
          <Button
            type="button"
            data-testid="run-now"
            variant="ghost"
            size="sm"
            disabled={runNow.isPending}
            onClick={() => runNow.mutate({ id: automation.id })}
            title={t("Run now")}
            data-feature-help={t("Start one run immediately without changing the routine schedule")}
          >
            <Play aria-hidden />
          </Button>
        )}{" "}
        <label
          data-testid="enabled-toggle"
          className="flex cursor-pointer select-none items-center gap-1.5 text-muted-foreground text-xs"
        >
          <input
            type="checkbox"
            data-testid="enabled-checkbox"
            aria-label={t(automation.enabled ? "Pause routine" : "Resume routine")}
            data-feature-help={t("Pause or resume future scheduled runs for this routine")}
            className="size-3.5 accent-brand"
            checked={automation.enabled}
            disabled={setEnabled.isPending}
            onChange={(e) => setEnabled.mutate({ id: automation.id, enabled: e.target.checked })}
          />
          {t(automation.enabled ? "On" : "Off")}
        </label>
        <Button
          type="button"
          data-testid="delete-automation"
          variant="ghost"
          size="sm"
          disabled={remove.isPending}
          onClick={() => remove.mutate({ id: automation.id })}
          title={t("Delete")}
          data-feature-help={t("Remove this scheduled routine from PI Lab")}
        >
          <Trash2 aria-hidden className="text-destructive" />
        </Button>
      </div>

      {[setExecutionMode, setEnabled, runNow, remove, edit].map(
        ({ error, submittedAt }) =>
          error && (
            <WindowNotice
              key={submittedAt}
              role="alert"
              testId="automation-action-error"
              message={`${automation.name}: ${error.message}`}
            />
          ),
      )}
      {state && <TriggerStatus state={state} />}
      {editing &&
        (detail.error ? (
          <WindowNotice
            role="alert"
            testId="automation-detail-error"
            message={detail.error.message}
          />
        ) : detail.data && !detail.isFetching ? (
          <CreateAutomationForm
            initial={{ ...detail.data, trigger: detail.data.trigger ?? undefined }}
            agents={agents}
            projects={projects}
            isPending={edit.isPending}
            onCancel={() => {
              edit.reset()
              setEditing(false)
            }}
            onSubmit={(values) => edit.mutate({ ...values, id: automation.id })}
          />
        ) : (
          <p>Loading…</p>
        ))}
      {expanded ? (
        <div className="border-border border-t px-4 py-3">
          <RunsHistory
            projects={projects}
            automationId={automation.id}
            timezone={automation.timezone}
            targetRunId={targetRunId}
          />
        </div>
      ) : null}
    </li>
  )
}
