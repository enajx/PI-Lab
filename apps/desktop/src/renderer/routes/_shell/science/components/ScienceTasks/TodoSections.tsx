import { cn, Input } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { Check, CornerLeftUp } from "lucide-react"
import { useState } from "react"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../trpc/react"
import type { TaskRecord, TaskStatus } from "./TasksWorkspace"

/** Status labels as the TODO view shows them. */
const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  planned: "Planned",
  wip: "WIP",
  review: "Waiting for review",
  done: "Done",
}

/**
 * The sub-tasks part of the TODO view. A task lists its sub-tasks (status
 * checkbox and title, which opens the sub-task in the same place) and has an
 * "Add sub-task" field; a sub-task links to its parent instead (two levels).
 */
export function SubTasks({
  task,
  subTasks,
  parent,
  busy,
  report,
  onOpen,
  onAdd,
  onToggle,
}: {
  task: TaskRecord
  subTasks: TaskRecord[]
  /** The parent of a sub-task, or null (a top-level task, or a parent not in the list). */
  parent: TaskRecord | null
  busy: boolean
  report: (cause: unknown) => void
  onOpen: (task: TaskRecord) => void
  onAdd: (title: string) => Promise<void>
  onToggle: (subTask: TaskRecord) => Promise<void>
}) {
  const t = useTranslate()
  const [title, setTitle] = useState("")
  if (task.parentKey !== null) {
    return parent ? (
      <div data-testid="todo-parent" className="mt-6 flex items-center gap-1.5 text-xs">
        <CornerLeftUp className="size-3.5 text-muted-foreground" aria-hidden />
        <span className="text-muted-foreground">{t("Sub-task of")}</span>
        <button
          type="button"
          className="min-w-0 truncate font-medium hover:underline"
          data-feature-help={t("Open the parent task")}
          onClick={() => onOpen(parent)}
        >
          {parent.title}
        </button>
      </div>
    ) : null
  }
  const add = () => {
    const trimmed = title.trim()
    if (!trimmed) return
    void onAdd(trimmed)
      .then(() => setTitle(""))
      .catch(report)
  }
  return (
    <section data-testid="todo-subtasks" className="mt-6 flex flex-col gap-2">
      <h3 className="text-muted-foreground text-xs">
        {t("Sub-tasks")}
        {subTasks.length > 0 ? ` · ${subTasks.length}` : ""}
      </h3>
      {subTasks.length > 0 ? (
        <ul className="flex flex-col rounded-md border border-border">
          {subTasks.map((subTask) => (
            <li
              key={subTask.key}
              className="flex items-center gap-2 border-border border-b px-3 py-1.5 last:border-b-0"
            >
              <button
                type="button"
                aria-label={t(subTask.status === "done" ? "Mark planned" : "Mark done")}
                disabled={busy}
                onClick={() => void onToggle(subTask).catch(report)}
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded border",
                  subTask.status === "done"
                    ? "border-primary bg-primary text-primary-foreground"
                    : subTask.status === "wip" || subTask.status === "review"
                      ? "border-amber-500 bg-amber-500/15 text-amber-600"
                      : "border-muted-foreground/50",
                )}
              >
                {subTask.status === "done" ? <Check className="size-3" /> : null}
                {subTask.status === "wip" || subTask.status === "review" ? (
                  <span className="text-[10px]">~</span>
                ) : null}
              </button>
              <button
                type="button"
                data-feature-help={t("Open this sub-task")}
                onClick={() => onOpen(subTask)}
                className={cn(
                  "min-w-0 flex-1 truncate text-left text-sm hover:underline",
                  subTask.status === "done" && "text-muted-foreground line-through",
                )}
              >
                {subTask.title}
              </button>
              <span className="shrink-0 text-muted-foreground text-xs">
                {t(STATUS_LABEL[subTask.status])}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <Input
        aria-label={t("Add sub-task")}
        placeholder={t("Add sub-task")}
        value={title}
        disabled={busy}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return
          event.preventDefault()
          add()
        }}
        className="h-8 text-sm"
      />
    </section>
  )
}

/** One change a commit made to a task (main `science/tasks/activity.ts`). */
type TaskChange =
  | { kind: "created" }
  | { kind: "status"; from: TaskStatus; to: TaskStatus }
  | { kind: "title" | "priority" | "owner"; from: string | null; to: string | null }
  | { kind: "moved"; from: string; to: string }
  | { kind: "edited" }

/**
 * The read-only activity of the TODO view: the commits that changed the task in
 * the TODO file's git history, newest first. A task with no `#id/` has none yet.
 */
export function Activity({ task }: { task: TaskRecord }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const id = task.id
  const activity = useQuery({
    ...trpc.science.tasks.activity.queryOptions({
      projectId: task.projectId,
      relPath: task.relPath,
      id: id ?? "",
    }),
    enabled: id !== null,
    // New commits show when the view opens again or the window gets focus.
    staleTime: 0,
  })
  const describe = (change: TaskChange): string => {
    const none = t("none")
    switch (change.kind) {
      case "created":
        return t("Created")
      case "status":
        return `${t("Status")}: ${t(STATUS_LABEL[change.from])} → ${t(STATUS_LABEL[change.to])}`
      case "title":
        return `${t("Title")}: ${change.from ?? none} → ${change.to ?? none}`
      case "priority":
        return `${t("Priority")}: ${change.from ?? none} → ${change.to ?? none}`
      case "owner":
        return `${t("Assignee")}: ${change.from ?? none} → ${change.to ?? none}`
      case "moved":
        return `${t("Moved")}: ${change.from || none} → ${change.to || none}`
      case "edited":
        return t("Edited")
    }
  }
  const message = (text: string) => <p className="text-muted-foreground text-xs">{text}</p>
  let body: React.ReactNode
  if (id === null) body = message(t("No activity yet"))
  else if (activity.error)
    body = (
      <WindowNotice role="alert" testId="todo-activity-error" message={activity.error.message} />
    )
  else if (!activity.data) body = message(t("Loading activity…"))
  else if (activity.data.state === "not-git") {
    body = message(t("This project is not a git repository, so there is no activity to show."))
  } else if (activity.data.entries.length === 0) body = message(t("No activity yet"))
  else {
    body = (
      <ol className="flex flex-col gap-2">
        {activity.data.entries.map((entry) => (
          <li key={entry.commit} className="flex flex-col text-xs">
            <span className="text-muted-foreground">
              {new Date(entry.date).toLocaleDateString()} · {entry.author}
            </span>
            <span>{entry.changes.map(describe).join("; ")}</span>
          </li>
        ))}
      </ol>
    )
  }
  return (
    <section data-testid="todo-activity" className="mt-6 flex flex-col gap-2">
      <h3 className="text-muted-foreground text-xs">{t("Activity")}</h3>
      {body}
    </section>
  )
}
