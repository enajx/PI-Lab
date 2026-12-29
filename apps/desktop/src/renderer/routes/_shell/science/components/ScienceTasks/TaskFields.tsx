import type { TaskPriorityFormat } from "@pi-lab/local-db/editor-settings"
import { cn } from "@pi-lab/ui"
import {
  Circle,
  CircleCheck,
  CircleDashed,
  CircleEllipsis,
  Flag,
  LoaderCircle,
  type LucideIcon,
} from "lucide-react"
import type { ReactNode } from "react"
import { useTranslate } from "../../../../../i18n/language"
import type { TaskRecord, TaskStatus } from "./TasksWorkspace"
import { PRIORITY_COLOR, PRIORITY_LABEL, taskPriorityLevel } from "./taskMeta"

/** Status icons of rows, cards and Kanban columns (lucide shapes). */
const STATUS_ICON: Record<TaskStatus, { icon: LucideIcon; className: string; label: string }> = {
  backlog: { icon: CircleDashed, className: "text-muted-foreground", label: "Backlog" },
  planned: { icon: Circle, className: "text-muted-foreground", label: "To do" },
  wip: { icon: LoaderCircle, className: "text-blue-600 dark:text-blue-400", label: "In progress" },
  review: {
    icon: CircleEllipsis,
    className: "text-amber-600 dark:text-amber-400",
    label: "Waiting for review",
  },
  done: { icon: CircleCheck, className: "text-emerald-600 dark:text-emerald-400", label: "Done" },
}

/** A task status as an icon: To do a grey circle, In progress blue, Review amber, Done green. */
export function StatusIcon({ status, className }: { status: TaskStatus; className?: string }) {
  const t = useTranslate()
  const { icon: Icon, className: color, label } = STATUS_ICON[status]
  return (
    <Icon
      role="img"
      aria-label={t(label)}
      data-testid="task-status-icon"
      data-status={status}
      className={cn("size-3.5 shrink-0", color, className)}
    />
  )
}

/** A round field pill of a card: an icon and an optional value. */
export function FieldPill({
  testId,
  title,
  children,
}: {
  testId?: string
  title?: string
  children: ReactNode
}) {
  return (
    <span
      data-testid={testId}
      title={title}
      className="inline-flex h-6 max-w-full shrink-0 items-center gap-1 rounded-full border border-border bg-background px-2 text-[11px] text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {children}
    </span>
  )
}

/** Dot colors of labels; a label always gets the same one. */
const LABEL_DOTS = [
  "bg-blue-500",
  "bg-purple-500",
  "bg-teal-500",
  "bg-orange-600",
  "bg-pink-500",
  "bg-lime-600",
  "bg-sky-500",
  "bg-rose-500",
]

function labelDot(label: string): string {
  let hash = 0
  for (const char of label) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return LABEL_DOTS[hash % LABEL_DOTS.length] ?? "bg-muted-foreground"
}

/** A label as a round pill with a colored dot. */
export function LabelPill({ label }: { label: string }) {
  return (
    <span
      data-testid="task-label-pill"
      className="inline-flex h-5 max-w-40 shrink-0 items-center gap-1.5 rounded-full border border-border bg-background px-2 text-[11px] text-foreground/80"
    >
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", labelDot(label))} />
      <span data-testid="task-label" className="truncate">
        {label}
      </span>
    </span>
  )
}

/** Initials of an agent's name: the first letters of two words, or the first two letters of one. */
export function agentInitials(name: string): string {
  const words = name.split(/[\s_-]+/).filter(Boolean)
  const initials =
    words.length >= 2
      ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`
      : (words[0] ?? "").slice(0, 2)
  return initials.toUpperCase()
}

/** A short age: "now", "5m", "3h", "2d", "4w", "5mo" or "1y". */
export function shortAge(since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  if (days < 30) return `${Math.floor(days / 7)}w`
  if (days < 365) return `${Math.floor(days / 30)}mo`
  return `${Math.floor(days / 365)}y`
}

/**
 * Tasks in the same order, with done tasks last: a done top-level task moves to
 * the end with its sub-tasks, and a done sub-task to the end of its parent's
 * sub-tasks, so sub-tasks stay under their parent.
 */
export function doneLast(tasks: TaskRecord[]): TaskRecord[] {
  const shown = new Set(tasks.map((task) => task.key))
  const groups: { root: TaskRecord; children: TaskRecord[] }[] = []
  for (const task of tasks) {
    const group = groups.at(-1)
    if (
      task.parentKey !== null &&
      shown.has(task.parentKey) &&
      group?.root.key === task.parentKey
    ) {
      group.children.push(task)
    } else {
      groups.push({ root: task, children: [] })
    }
  }
  const byDone = <T,>(items: T[], done: (item: T) => boolean): T[] => [
    ...items.filter((item) => !done(item)),
    ...items.filter(done),
  ]
  return byDone(groups, (group) => group.root.status === "done").flatMap((group) => [
    group.root,
    ...byDone(group.children, (child) => child.status === "done"),
  ])
}

/** A `#priority/` value as a flag colored by level, as plain text when it matches no level, or nothing. */
export function PriorityFlag({
  priority,
  format,
}: {
  priority: string | null
  format: TaskPriorityFormat
}) {
  const t = useTranslate()
  const level = taskPriorityLevel(priority, format)
  if (!level) {
    return priority ? (
      <span className="max-w-16 truncate text-[10px] text-muted-foreground">{priority}</span>
    ) : null
  }
  return (
    <Flag
      role="img"
      aria-label={`${t("Priority")}: ${t(PRIORITY_LABEL[level])}`}
      className={cn("size-3.5 shrink-0", PRIORITY_COLOR[level])}
    />
  )
}

/** A filter as a native select whose empty choice shows the filter's name; nothing when there are no values. */
export function FilterSelect({
  label,
  description,
  value,
  values,
  render = (item) => item,
  onChange,
}: {
  label: string
  description: string
  value: string
  values: readonly string[]
  render?: (value: string) => string
  onChange: (value: string) => void
}) {
  if (values.length === 0) return null
  return (
    <select
      aria-label={label}
      title={description}
      data-feature-label={label}
      data-feature-help={description}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-7 min-w-0 max-w-26 truncate rounded-md border border-border bg-background px-1.5 text-xs"
    >
      <option value="">{label}</option>
      {values.map((item) => (
        <option key={item} value={item}>
          {render(item)}
        </option>
      ))}
    </select>
  )
}
