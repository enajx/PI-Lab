import { DEFAULT_TASK_PRIORITY_FORMAT } from "@pi-lab/local-db/editor-settings"
import { Button, cn, Input } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import {
  AlarmClock,
  Ban,
  CalendarClock,
  CircleAlert,
  CircleEllipsis,
  Clock,
  FlaskConical,
  GitPullRequestArrow,
  Hourglass,
  Inbox,
  type LucideIcon,
  MessageCircleQuestion,
  Plus,
  Radar,
  RotateCcw,
  Search,
  Waypoints,
} from "lucide-react"
import { type KeyboardEvent, useMemo, useRef, useState } from "react"
import { ATTENTION_KINDS, type AttentionKind } from "../../shared/attention"
import { usePopupDismiss } from "../components/usePopupDismiss"
import { useTranslate } from "../i18n/language"
import { projectRoute } from "../machines/projectRoute"
import { agentCanOpen, navigateToAgent } from "../notifications/agentNavigation"
import { WindowNotice } from "../notifications/WindowNotice"
import {
  type AttentionGrouping,
  useAttentionGrouping,
  useAttentionProjects,
  useSidebarCollapsed,
} from "../preferences/preferences"
import {
  FilterSelect,
  PriorityFlag,
  shortAge,
} from "../routes/_shell/science/components/ScienceTasks/TaskFields"
import {
  TitleBarSystemControls,
  titleBarControlClass,
  titleBarHeaderClass,
} from "../routes/_shell/titleBar"
import { desktopIpc } from "../trpc/client"
import { useTRPC } from "../trpc/react"
import { LookMark } from "../visualLook/LookMark"
import { LookScene } from "../visualLook/LookScene"
import {
  filterItems,
  groupItems,
  type MachineItem,
  projectScopeId,
  sortItems,
} from "./attentionList"
import { Decision } from "./Decision"
import { SignalsPanel } from "./SignalsPanel"
import { snooze, TriageButtons } from "./TriageButtons"
import { type TriageAction, useAttentionItems } from "./useAttentionItems"

/** English name and icon of each kind (translated where shown). */
const KIND: Record<AttentionKind, { label: string; icon: LucideIcon; className: string }> = {
  "task-review": {
    label: "Waiting for your review",
    icon: CircleEllipsis,
    className: "text-amber-600 dark:text-amber-400",
  },
  "task-input": {
    label: "Needs your input",
    icon: MessageCircleQuestion,
    className: "text-amber-600 dark:text-amber-400",
  },
  "task-blocked": { label: "Blocked", icon: Ban, className: "text-muted-foreground" },
  "issue-sync": {
    label: "GitHub issue sync problem",
    icon: GitPullRequestArrow,
    className: "text-red-500",
  },
  "agent-waiting": {
    label: "Agent waiting",
    icon: MessageCircleQuestion,
    className: "text-amber-500",
  },
  "routine-failed": { label: "Routine failed", icon: Waypoints, className: "text-red-500" },
  "workflow-failed": { label: "Workflow failed", icon: CircleAlert, className: "text-red-500" },
  "experiments-failed": {
    label: "Failed experiments",
    icon: FlaskConical,
    className: "text-red-500",
  },
  deadline: { label: "Deadline soon", icon: CalendarClock, className: "text-orange-500" },
  stale: { label: "No activity for a week", icon: Hourglass, className: "text-muted-foreground" },
  signal: {
    label: "Custom signal",
    icon: Radar,
    className: "text-violet-600 dark:text-violet-400",
  },
}

/** English names of the project workflows (`project_workflow_runs.task`). */
const WORKFLOW_LABEL: Record<string, string> = {
  summary: "Project summary",
  "fetch-experiments": "Fetch remote experiments",
  "plan-research": "Plan research",
  "latex-merge": "LaTeX merge",
}

/** English text of an agent's waiting reason. */
const WAITING_LABEL: Record<string, string> = {
  permission: "Waits for your permission",
  question: "Asks you a question",
  "turn-complete": "Finished its turn",
}

/** The item's main line: its subject, named for the kinds whose subject is an id. */
function itemTitle(item: MachineItem, t: (english: string) => string): string {
  if (item.kind === "workflow-failed") return t(WORKFLOW_LABEL[item.title] ?? item.title)
  return item.title
}

/** The item's second line: what it waits for, and its detail. */
function itemDetail(item: MachineItem, t: (english: string) => string): string {
  const kind = t(KIND[item.kind].label)
  switch (item.kind) {
    case "agent-waiting":
      return t(WAITING_LABEL[item.detail ?? ""] ?? KIND[item.kind].label)
    case "experiments-failed":
      return t("{count} failed runs in {file}")
        .replace("{count}", item.detail ?? "0")
        .replace("{file}", item.title)
    case "deadline":
      return `${kind}: ${item.detail ?? ""}`
    case "task-blocked":
      return item.detail ? `${kind} ${t("by")} ${item.detail}` : kind
    case "signal": {
      const state = item.signal?.state
      if (state === "failed") return `${t("Signal failed")}: ${item.detail?.split("\n")[0] ?? ""}`
      if (state === "approval") return t("Signal needs approval")
      const name = item.signal?.name ?? kind
      return item.detail ? `${name}: ${item.detail.split("\n")[0]}` : name
    }
    default:
      return item.detail ? `${kind}: ${item.detail.split("\n")[0]}` : kind
  }
}

/**
 * Action needed: one list, Linear-inbox style, of everything across the user's
 * projects on every machine that waits on them. Filter by projects, kind,
 * priority and words; group by project or kind; dismiss an item until it
 * changes or snooze it. Keys: j/k move, Enter opens, e dismisses, s snoozes a day.
 */
export function AttentionView({ decisions }: { decisions: boolean }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const navigate = useNavigate()
  const [collapsed] = useSidebarCollapsed()
  const { items, sources, triage, approveSignal } = useAttentionItems()
  const settings = useQuery(trpc.settings.get.queryOptions())
  const format = settings.data?.editor.taskPriorityFormat ?? DEFAULT_TASK_PRIORITY_FORMAT
  const [projects, setProjects] = useAttentionProjects()
  const [grouping, setGrouping] = useAttentionGrouping()
  const [kind, setKind] = useState("")
  const [search, setSearch] = useState("")
  const [showTriaged, setTriaged] = useState(false)
  const triaged = !decisions && showTriaged
  const [focused, setFocused] = useState<string | null>(null)
  const [answered, setAnswered] = useState<string[]>([])
  if (!decisions && (focused !== null || answered.length)) {
    setFocused(null)
    setAnswered([])
  }
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [signals, setSignals] = useState<{ machineId: string | null; manage: boolean } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const projectChoices = useMemo(() => {
    const byId = new Map<string, { id: string; name: string; machineName: string | null }>()
    for (const item of items) {
      byId.set(projectScopeId(item), {
        id: projectScopeId(item),
        name: item.projectName,
        machineName: item.machineName,
      })
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [items])
  const filter = {
    projects,
    kind: (kind || null) as AttentionKind | null,
    search,
    triaged,
  }
  const shown = sortItems(filterItems(items, filter), format)
  const groups = groupItems(shown, grouping)
  const pile = decisions
    ? groups.flatMap((group) => group.items).filter((item) => !answered.includes(decisionId(item)))
    : []
  const position = Math.max(
    0,
    pile.findIndex((item) => rowId(item) === focused),
  )
  const current = pile[position]
  // Keep the same question under the user's fingers when a refresh adds earlier items.
  if (current && focused !== rowId(current)) setFocused(rowId(current))
  const inboxCount = filterItems(items, { ...filter, triaged: false }).length
  const triagedCount = filterItems(items, { ...filter, triaged: true }).length
  const selectedItem = shown.find((item) => rowId(item) === selected) ?? shown[0] ?? null

  const showList = (dismissed: boolean) => {
    setTriaged(dismissed)
    if (decisions) void navigate({ to: "/attention", search: {} })
  }

  const open = (item: MachineItem) => {
    const { link } = item
    if (item.signal && item.signal.state !== "items") {
      setSignals({ machineId: item.machineId ?? null, manage: true })
    } else if (link.to === "url") {
      setError(null)
      desktopIpc()
        .attention.openLink.mutate({ url: link.url })
        .catch((cause: Error) => setError(cause.message))
    } else if (link.to === "task") {
      void navigate({
        to: "/science/tasks",
        search: {
          projectId: item.projectId,
          ...(item.machineId ? { machineId: item.machineId } : {}),
        },
      })
    } else if (link.to === "agent" && item.machineId === null && agentCanOpen(link)) {
      navigateToAgent(
        navigate,
        {
          projectId: item.projectId,
          workspaceId: link.workspaceId,
          sessionId: link.sessionId,
          agentId: link.agentId,
          origin: link.origin,
          label: item.title,
        },
        crypto.randomUUID(),
      )
    } else if (link.to === "routine" && item.machineId === null) {
      void navigate({ to: "/automations" })
    } else {
      void navigate(projectRoute(item.machineId, item.projectId))
    }
  }

  const act = (item: MachineItem, change: TriageAction) => {
    setError(null)
    triage(item, change).catch((cause: Error) => setError(cause.message))
  }
  const approve = (item: MachineItem) => {
    setError(null)
    approveSignal(item).catch((cause: Error) => setError(cause.message))
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) {
      return
    }
    const index = selectedItem ? shown.indexOf(selectedItem) : -1
    const move = (next: number) => {
      const item = shown[Math.max(0, Math.min(shown.length - 1, next))]
      if (item) setSelected(rowId(item))
    }
    if (event.key === "j" || event.key === "ArrowDown") move(index + 1)
    else if (event.key === "k" || event.key === "ArrowUp") move(index - 1)
    else if (event.key === "Enter" && selectedItem) open(selectedItem)
    else if (event.key === "e" && selectedItem) {
      act(selectedItem, triaged ? { action: "restore" } : { action: "dismiss" })
    } else if (event.key === "s" && selectedItem && !triaged) {
      act(selectedItem, snooze(1))
    } else return
    event.preventDefault()
  }

  const now = Date.now()
  const offline = sources.filter((source) => source.error !== null)

  return (
    <section
      aria-label={t("Action needed")}
      data-testid="attention-view"
      className="flex h-full min-h-0 flex-col"
    >
      <header
        className={cn(
          "flex shrink-0 items-center gap-2 border-border border-b py-3",
          titleBarHeaderClass(collapsed),
        )}
      >
        <Inbox aria-hidden className="size-4 text-muted-foreground" />
        <h1 className="font-semibold text-sm">{t("Action needed")}</h1>
        <div className="app-no-drag ml-4 flex rounded-md border border-border p-0.5 text-xs">
          <ViewTab
            active={!decisions && !triaged}
            onClick={() => showList(false)}
            testId="attention-inbox-tab"
          >
            {t("Inbox")} <span className="text-muted-foreground">{inboxCount}</span>
          </ViewTab>
          <ViewTab active={triaged} onClick={() => showList(true)} testId="attention-triaged-tab">
            {t("Dismissed and snoozed")}{" "}
            <span className="text-muted-foreground">{triagedCount}</span>
          </ViewTab>
        </div>
        {decisions && (
          <span data-testid="decisions-mode" className="text-sm font-medium">
            {t("Decisions")}
          </span>
        )}
        <div className={cn("ms-auto", titleBarControlClass(collapsed))}>
          <TitleBarSystemControls />
        </div>
      </header>
      {signals ? <SignalsPanel initial={signals} onClose={() => setSignals(null)} /> : null}
      <div className="flex flex-wrap items-center gap-2 border-border border-b px-4 py-2">
        <div className="relative min-w-44 flex-1 sm:max-w-xs">
          <Search
            aria-hidden
            className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            data-testid="attention-search"
            aria-label={t("Search items")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Search items")}
            className="h-8 pl-8"
          />
        </div>
        <ProjectFilter choices={projectChoices} chosen={projects} onChange={setProjects} />
        <FilterSelect
          label={t("All kinds")}
          description={t("Show one kind of item")}
          value={kind}
          values={ATTENTION_KINDS}
          render={(value) => t(KIND[value as AttentionKind].label)}
          onChange={setKind}
        />
        <select
          aria-label={t("Group by")}
          data-testid="attention-grouping"
          value={grouping}
          onChange={(event) => setGrouping(event.target.value as AttentionGrouping)}
          className="h-8 rounded-md border border-border bg-background px-2 text-xs"
        >
          <option value="project">{t("Group by project")}</option>
          <option value="kind">{t("Group by kind")}</option>
          <option value="none">{t("No grouping")}</option>
        </select>
        <Button
          variant="ghost"
          size="sm"
          className="ms-auto"
          data-testid="attention-signals-toggle"
          aria-haspopup="dialog"
          title={t("Your own scripts that add items")}
          onClick={() => setSignals({ machineId: null, manage: false })}
        >
          <Plus className="size-3.5" /> {t("Add signal")}
        </Button>
      </div>
      {offline.map((source) => (
        <WindowNotice
          key={source.machineId ?? "local"}
          role="alert"
          testId="attention-source-error"
          message={`${source.name ?? t("This Mac")}: ${t("could not be read; showing its last items.")} ${source.error}`}
        />
      ))}
      {error ? <WindowNotice role="alert" testId="attention-error" message={error} /> : null}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the list takes j/k/e/s/Enter like Linear's inbox */}
      <div
        ref={listRef}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable for its keyboard shortcuts
        tabIndex={0}
        onKeyDown={decisions ? undefined : onKeyDown}
        data-testid="attention-list"
        className="min-h-0 flex-1 overflow-y-auto outline-none"
      >
        {decisions && current ? (
          <Decision
            key={decisionId(current)}
            item={current}
            title={itemTitle(current, t)}
            detail={itemDetail(current, t)}
            position={position + 1}
            total={pile.length}
            open={() => open(current)}
            act={(change) => triage(current, change)}
            advance={(completed) => {
              if (completed) setAnswered((previous) => [...previous, decisionId(current)])
              const next = pile[(position + 1) % pile.length]
              if (next) setFocused(rowId(next))
            }}
          />
        ) : decisions || groups.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground text-sm">
            <LookScene scene="calm">
              <Inbox aria-hidden className="size-8 opacity-50" />
            </LookScene>
            {sources.some((source) => source.loading)
              ? t("Loading…")
              : triaged
                ? t("Nothing dismissed or snoozed.")
                : t("Nothing needs you right now.")}
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.key} data-testid="attention-group">
              {grouping === "none" ? null : (
                <h2 className="sticky top-0 z-10 flex items-center gap-2 border-border border-b bg-background/95 px-4 py-1.5 font-medium text-xs backdrop-blur">
                  {grouping === "kind" ? t(KIND[group.key as AttentionKind].label) : group.label}
                  {group.machineName ? (
                    <span className="text-muted-foreground">· {group.machineName}</span>
                  ) : null}
                  <span className="text-muted-foreground">{group.items.length}</span>
                </h2>
              )}
              {group.items.map((item) => (
                <ItemRow
                  key={rowId(item)}
                  item={item}
                  title={itemTitle(item, t)}
                  detail={itemDetail(item, t)}
                  showProject={grouping !== "project"}
                  selected={selectedItem !== null && rowId(item) === rowId(selectedItem)}
                  priority={<PriorityFlag priority={item.priority} format={format} />}
                  age={item.since === null ? null : shortAge(item.since, now)}
                  onSelect={() => {
                    setSelected(rowId(item))
                    listRef.current?.focus()
                  }}
                  onOpen={() => open(item)}
                  onAction={(change) => act(item, change)}
                  onApprove={() => approve(item)}
                />
              ))}
            </div>
          ))
        )}
      </div>
    </section>
  )
}

/** A row's id across machines. */
function rowId(item: MachineItem): string {
  return `${item.machineId ?? "local"}\u0000${item.key}`
}

/** A new question in the same agent session is a new decision. */
function decisionId(item: MachineItem): string {
  return JSON.stringify([rowId(item), item.fingerprint])
}

function ViewTab({
  active,
  onClick,
  testId,
  children,
}: {
  active: boolean
  onClick: () => void
  testId: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "rounded px-2 py-0.5",
        active ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  )
}

/** One item: kind icon, priority, title, what it waits for, project, age and triage buttons. */
function ItemRow({
  item,
  title,
  detail,
  showProject,
  selected,
  priority,
  age,
  onSelect,
  onOpen,
  onAction,
  onApprove,
}: {
  item: MachineItem
  title: string
  detail: string
  showProject: boolean
  selected: boolean
  priority: React.ReactNode
  age: string | null
  onSelect: () => void
  onOpen: () => void
  onAction: (change: TriageAction) => void
  onApprove: () => void
}) {
  const t = useTranslate()
  const kind = KIND[item.kind]
  const Icon = kind.icon
  const icon = <Icon aria-hidden className={cn("size-4", kind.className)} />
  const snoozedUntil = item.triage?.snoozedUntil ?? null
  return (
    // biome-ignore lint/a11y: a row is picked by click; the list handles the keys (j/k/Enter)
    <div
      data-selected={selected}
      data-testid="attention-item"
      data-kind={item.kind}
      data-key={item.key}
      onClick={onSelect}
      onDoubleClick={onOpen}
      className={cn(
        "hover-overlay group flex cursor-default items-center gap-3 border-border/60 border-b px-4 py-2",
        selected && "bg-muted",
      )}
    >
      <span role="img" aria-label={t(kind.label)} className="flex shrink-0">
        {item.kind === "agent-waiting" ? (
          <LookMark kind="waiting" className={cn("size-4", kind.className)}>
            {icon}
          </LookMark>
        ) : (
          icon
        )}
      </span>
      <span className="flex w-4 shrink-0 justify-center">{priority}</span>
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 flex-col text-left"
        data-testid="attention-item-open"
      >
        <span className="truncate text-sm">{title}</span>
        <span className="truncate text-muted-foreground text-xs" title={item.detail ?? undefined}>
          {detail}
        </span>
      </button>
      {showProject ? (
        <span className="max-w-40 shrink-0 truncate text-muted-foreground text-xs">
          {item.projectName}
          {item.machineName ? ` · ${item.machineName}` : ""}
        </span>
      ) : null}
      {snoozedUntil !== null ? (
        <span className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs">
          <AlarmClock aria-hidden className="size-3" />
          {new Date(snoozedUntil).toLocaleDateString()}
        </span>
      ) : age !== null ? (
        <span className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs">
          <Clock aria-hidden className="size-3" />
          {age}
        </span>
      ) : null}
      {item.signal?.state === "approval" ? (
        <code
          data-testid="attention-approval-command"
          className="max-w-md shrink-0 whitespace-pre-wrap break-all rounded bg-muted px-1.5 py-0.5 text-[11px]"
        >
          {item.signal.command}
        </code>
      ) : null}
      {item.signal?.state === "approval" ? (
        <Button
          variant="outline"
          size="sm"
          data-testid="attention-approve"
          title={t("Run this command in this project from now on")}
          onClick={onApprove}
        >
          {t("Approve")}
        </Button>
      ) : null}
      <div className="flex shrink-0 gap-0.5 opacity-0 group-hover:opacity-100 group-data-[selected=true]:opacity-100">
        {item.triage !== null ? (
          <Button
            variant="ghost"
            size="sm"
            data-testid="attention-restore"
            title={t("Back to the inbox")}
            aria-label={t("Back to the inbox")}
            onClick={() => onAction({ action: "restore" })}
          >
            <RotateCcw className="size-3.5" />
          </Button>
        ) : (
          <TriageButtons onAction={onAction} disabled={false} />
        )}
      </div>
    </div>
  )
}

/** A multi-select of the projects to show; none chosen shows every project. */
function ProjectFilter({
  choices,
  chosen,
  onChange,
}: {
  choices: { id: string; name: string; machineName: string | null }[]
  chosen: readonly string[]
  onChange: (next: string[]) => void
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  usePopupDismiss(open, [buttonRef, menuRef], () => setOpen(false))
  const set = new Set(chosen)
  const label =
    chosen.length === 0
      ? t("All projects")
      : t("{count} projects").replace("{count}", String(chosen.length))
  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        data-testid="attention-project-filter"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="h-8 rounded-md border border-border bg-background px-2 text-xs"
      >
        {label}
      </button>
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          className="absolute top-9 left-0 z-20 max-h-80 w-64 overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-md"
        >
          <button
            type="button"
            className="w-full rounded px-2 py-1 text-left text-muted-foreground text-xs hover:bg-muted"
            onClick={() => onChange([])}
          >
            {t("Show every project")}
          </button>
          {choices.map((choice) => (
            <label
              key={choice.id}
              className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted"
            >
              <input
                type="checkbox"
                data-testid="attention-project-option"
                checked={set.has(choice.id)}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...chosen, choice.id]
                      : chosen.filter((id) => id !== choice.id),
                  )
                }
              />
              <span className="truncate">{choice.name}</span>
              {choice.machineName ? (
                <span className="truncate text-muted-foreground">· {choice.machineName}</span>
              ) : null}
            </label>
          ))}
        </div>
      ) : null}
    </div>
  )
}
