import { cn } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { Bell, Circle, CircleCheck, Eye, LoaderCircle, MessageCircleQuestion } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { formatRelativeTime } from "../../../../../../../components/ProjectWorkflow/relativeTime"
import { translateKnownError } from "../../../../../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../../../../../i18n/language"
import { WindowNotice } from "../../../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../../../trpc/react"
import { LookMark } from "../../../../../../../visualLook/LookMark"
import type {
  TaskRecord,
  TaskSessionInfo,
} from "../../../../../science/components/ScienceTasks/TasksWorkspace"
import {
  STATUS_GROUPS,
  type TodoRow,
  type TodoRowStatus,
  type TodoWorkspace,
  todoRows,
  worktreeGroups,
} from "./groupTodos"

/** How the grouped view groups the tasks. */
export type TodoGroupBy = "status" | "worktree"

const STATUS_ICON: Record<TodoRowStatus, ReactNode> = {
  waiting: (
    <LookMark kind="waiting" className="size-3.5 text-amber-500">
      <MessageCircleQuestion className="text-amber-500" />
    </LookMark>
  ),
  working: (
    <LookMark kind="working" className="size-3.5 text-emerald-500">
      <LoaderCircle className="animate-spin text-emerald-500" />
    </LookMark>
  ),
  review: <Eye className="text-amber-500" />,
  todo: <Circle className="text-muted-foreground" />,
  done: <CircleCheck className="text-muted-foreground" />,
}

/**
 * The project's TODO items grouped by status (Waiting for input, Working, In
 * review, To do, Done) or by the worktree of their newest agent session.
 */
export function GroupedTodos({
  projectId,
  projectName,
  workspaceId,
  tasks,
  groupBy,
}: {
  projectId: string
  projectName: string
  workspaceId: string
  /** The tasks of the project's selected TODO file. */
  tasks: TaskRecord[]
  groupBy: TodoGroupBy
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const sessions = useQuery({
    ...trpc.sessions.taskSessions.queryOptions(undefined, { staleTime: 0 }),
    refetchInterval: 2_000,
  })
  const workspaces = useQuery(trpc.workspaces.list.queryOptions({ projectId }))
  const agents = useQuery(trpc.agents.list.queryOptions())
  // Re-render every 30 seconds so the relative times stay right on a quiet list.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  const failed = sessions.error ?? workspaces.error ?? agents.error
  if (failed)
    return (
      <WindowNotice
        role="alert"
        testId="grouped-todos-error"
        message={translateKnownError(language, failed.message)}
      />
    )
  if (!sessions.data || !workspaces.data || !agents.data)
    return <p className="px-4 py-3 text-muted-foreground text-sm">{t("Loading tasks…")}</p>
  const workspaceList: TodoWorkspace[] = workspaces.data
  const rows = todoRows(tasks, sessions.data as TaskSessionInfo[])
  const agentLabel = (agentId: string) =>
    agents.data.find((agent) => agent.id === agentId)?.label ?? agentId
  const branchOf = (session: TaskSessionInfo) =>
    workspaceList.find((workspace) => workspace.id === session.workspaceId)?.branch ??
    t("Removed worktree")
  const renderRow = (row: TodoRow) => (
    <TodoRowView
      key={row.task.key}
      row={row}
      meta={row.session ? `${branchOf(row.session)} · ${agentLabel(row.session.agentId)}` : null}
      time={row.session ? formatRelativeTime(row.session.createdAt, language, now) : null}
    />
  )

  return (
    <div data-testid="panel-todos" className="min-h-0 flex-1 overflow-y-auto py-1">
      {groupBy === "status"
        ? STATUS_GROUPS.map(({ status, label }) => {
            const members = rows.filter((row) => row.status === status)
            return (
              <TodoGroup key={status} header={t(label)} count={members.length}>
                {members.map(renderRow)}
              </TodoGroup>
            )
          })
        : worktreeGroups(rows, workspaceList, workspaceId).map((group) => (
            <TodoGroup
              key={group.key}
              header={
                group.workspace ? (
                  <>
                    <span className="font-medium">{projectName}</span>
                    <span className="truncate font-mono text-muted-foreground">
                      {group.workspace.branch}
                    </span>
                    {group.current ? (
                      <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
                        {t("current")}
                      </span>
                    ) : null}
                  </>
                ) : group.removed ? (
                  t("Removed worktree")
                ) : (
                  t("No agent session")
                )
              }
              count={group.rows.length}
            >
              {group.rows.map(renderRow)}
            </TodoGroup>
          ))}
    </div>
  )
}

/** One group: a header with its count, then its rows. */
function TodoGroup({
  header,
  count,
  children,
}: {
  header: ReactNode
  count: number
  children: ReactNode
}) {
  return (
    <section data-testid="todo-group" className="pb-1">
      <h3
        data-testid="todo-group-header"
        className="flex items-center gap-1.5 px-4 pt-2 pb-1 text-muted-foreground text-xs"
      >
        <span className="flex min-w-0 items-center gap-1.5">{header}</span>
        <span className="ml-auto tabular-nums">{count}</span>
      </h3>
      <ul>{children}</ul>
    </section>
  )
}

/** A row: status icon, title, branch · agent, relative time and attention bell. */
function TodoRowView({
  row,
  meta,
  time,
}: {
  row: TodoRow
  meta: string | null
  time: string | null
}) {
  const t = useTranslate()
  return (
    <li
      data-testid="todo-row"
      data-status={row.status}
      className="flex items-start gap-2 px-4 py-1.5 text-sm"
    >
      <span className="mt-0.5 shrink-0 [&_svg]:size-3.5">{STATUS_ICON[row.status]}</span>
      <div className="min-w-0 flex-1">
        <div
          data-testid="todo-row-title"
          className={cn("truncate", row.status === "done" && "text-muted-foreground line-through")}
        >
          {row.task.title}
        </div>
        {meta ? (
          <div data-testid="todo-row-meta" className="truncate text-muted-foreground text-xs">
            {meta}
          </div>
        ) : null}
      </div>
      {time ? (
        <span data-testid="todo-row-time" className="shrink-0 text-muted-foreground text-xs">
          {time}
        </span>
      ) : null}
      {row.attention ? (
        <Bell
          data-testid="todo-row-attention"
          aria-label={t(row.status === "review" ? "Waiting for review" : "Waiting for input")}
          className="mt-0.5 size-3.5 shrink-0 text-amber-500"
        />
      ) : null}
    </li>
  )
}
