import { Button, cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Plus, Workflow } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useSidebarCollapsed } from "../../../../../preferences/preferences"
import { QuickFind, type QuickFindItem } from "../../../../../QuickFind"
import { eventMatchesShortcut } from "../../../../../shortcuts/shortcuts"
import { useTRPC } from "../../../../../trpc/react"
import {
  TitleBarSystemControls,
  titleBarControlClass,
  titleBarHeaderClass,
} from "../../../titleBar"
import { AutomationRow } from "./components/AutomationRow"
import { AutomationsEmptyState } from "./components/AutomationsEmptyState"
import { CreateAutomationForm } from "./components/CreateAutomationForm"

/** One page for timed and event-driven routines, including missed events. */
export function AutomationsView({
  activation,
}: {
  activation?: { workflowId: string; runId: string }
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [collapsed] = useSidebarCollapsed()

  const listQuery = useQuery(trpc.automations.list.queryOptions(undefined, { staleTime: 0 }))
  const states = useQuery(
    trpc.automations.triggerState.queryOptions(undefined, { refetchInterval: 5000 }),
  )
  const projectsQuery = useQuery(trpc.projects.list.queryOptions())
  const agentsQuery = useQuery(trpc.agents.list.queryOptions(undefined, { staleTime: 0 }))

  const invalidateList = () =>
    queryClient.invalidateQueries({ queryKey: trpc.automations.list.queryKey() })

  const create = useMutation(
    trpc.automations.create.mutationOptions({
      onSuccess: () => {
        setCreating(false)
        void invalidateList()
      },
    }),
  )

  const automations = listQuery.data ?? []
  const projects = projectsQuery.data ?? []
  const agents = agentsQuery.data ?? []
  const canCreate = projects.length > 0
  const findItems = useMemo<QuickFindItem[]>(
    () =>
      automations.map((automation) => ({
        id: automation.id,
        label: automation.name,
        hint: automation.scheduleSummary,
        icon: Workflow,
      })),
    [automations],
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!eventMatchesShortcut(event, "quick-open")) return
      event.preventDefault()
      setFindOpen(true)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  return (
    <div data-testid="automations-view" className="flex h-full w-full flex-col overflow-hidden">
      <header
        className={cn(
          "flex shrink-0 items-center justify-between gap-4 border-border border-b py-3",
          titleBarHeaderClass(collapsed),
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Workflow className="size-4 shrink-0 text-brand" aria-hidden />
          <div className="flex min-w-0 flex-col gap-0.5">
            <h1 className="truncate text-foreground text-sm tracking-tight">{t("Routines")}</h1>
            <p className="truncate text-muted-foreground text-xs">
              {t("Run an action on a schedule or when something changes")}
            </p>
          </div>
        </div>
        <div className={cn("flex shrink-0 items-center gap-2", titleBarControlClass(collapsed))}>
          <Button
            data-testid="new-automation"
            size="sm"
            disabled={!canCreate || creating}
            onClick={() => setCreating(true)}
            title={canCreate ? undefined : t("Open a project first")}
            data-feature-help={t("Choose a project, trigger and action")}
          >
            <Plus aria-hidden />
            {t("New routine")}
          </Button>
          <TitleBarSystemControls />
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
        {listQuery.error && (
          <WindowNotice
            role="alert"
            testId="automation-list-error"
            message={listQuery.error.message}
            persistent={!listQuery.data}
            action={
              <Button size="sm" onClick={() => void listQuery.refetch()}>
                {t("Retry")}
              </Button>
            }
          />
        )}
        {states.error && (
          <WindowNotice
            role="alert"
            testId="automation-trigger-state-error"
            message={states.error.message}
          />
        )}
        {create.error && (
          <WindowNotice
            role="alert"
            key={create.submittedAt}
            testId="automation-create-error"
            message={create.error.message}
          />
        )}
        {creating ? (
          <CreateAutomationForm
            projects={projects}
            agents={agents}
            isPending={create.isPending}
            onCancel={() => {
              create.reset()
              setCreating(false)
            }}
            onSubmit={(values) => create.mutate(values)}
          />
        ) : null}

        {listQuery.data && automations.length === 0 && !creating ? (
          <AutomationsEmptyState canCreate={canCreate} onCreate={() => setCreating(true)} />
        ) : (
          <ul data-testid="automations-list" className="flex flex-col gap-2">
            {automations.map((automation) => (
              <AutomationRow
                key={automation.id}
                automation={automation}
                projects={projects}
                agents={agents}
                state={states.data?.find((s) => s.id === automation.id)}
                projectName={projects.find((p) => p.id === automation.projectId)?.name}
                onChanged={() => void invalidateList()}
                targetRunId={
                  activation?.workflowId === automation.id ? activation.runId : undefined
                }
              />
            ))}
          </ul>
        )}
      </div>
      {findOpen ? (
        <QuickFind
          ariaLabel={t("Find a routine")}
          placeholder={t("Find a routine…")}
          scopeLabel={t("Routines")}
          allowGlobalSearch
          items={findItems}
          emptyText={t("No matching routines")}
          onSelect={(item) =>
            document
              .querySelector<HTMLElement>(`[data-automation-id="${item.id}"]`)
              ?.scrollIntoView({
                block: "nearest",
              })
          }
          onClose={() => setFindOpen(false)}
        />
      ) : null}
    </div>
  )
}
