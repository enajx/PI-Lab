import { TASK_PRIORITY_LEVELS, type TaskPriorityFormat } from "@pi-lab/local-db/editor-settings"
import { fuzzyMatch } from "@pi-lab/shared/search/fuzzy"
import { Button, cn, Input } from "@pi-lab/ui"
import {
  Bot,
  Check,
  ChevronRight,
  Columns3,
  CornerDownRight,
  Eye,
  EyeOff,
  Flag,
  Heading2,
  List,
  ListTree,
  PanelRight,
  Plus,
  Search,
  SquareKanban,
  Ungroup,
  X,
} from "lucide-react"
import {
  createContext,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { translateKnownError } from "../../../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../../../i18n/language"
import { AgentMenu, type BuildPlace, type LaunchChoice } from "./AgentMenu"
import { SpecCheckMark, type TaskCheck } from "./SpecCheck"
import {
  blockedTaskKeys,
  PRIORITY_COLOR,
  PRIORITY_LABEL,
  taskPriorityLevel,
  taskPrompt,
} from "./taskMeta"

/** `review`: an agent's work waits for the user's review (`#status/review`). */
export type TaskStatus = "backlog" | "planned" | "wip" | "review" | "done"

export interface TaskHeading {
  key: string
  label: string
  path: string[]
}

export interface TaskRecord {
  key: string
  id: string | null
  projectId: string
  projectName: string
  relPath: string
  revision: string
  title: string
  details: string
  status: TaskStatus
  priority: string | null
  labels: string[]
  owner: string | null
  rq: string | null
  /** Outcome of the last review (`#review/`): `approved`, `changes` (sent back), or another value. */
  review: string | null
  /** Ids of the tasks this task blocks (`#blocks/<id>`). */
  blocks: string[]
  /** Ids of the tasks that block this task (`#blocked-by/<id>`). */
  blockedBy: string[]
  /** Ids of related tasks (`#related/<id>`). */
  related: string[]
  /** Documents, web links and files of the task: `#resource/` tags and its "Resources:" list. */
  resources: TaskResource[]
  heading: TaskHeading | null
  boardHeadingKey: string | null
  /** Key of the task this one is a sub-task of, or null for a top-level task. */
  parentKey: string | null
  source: { start: number; end: number; line: number }
  /** The kept spec check verdict for the task's current text (`science.tasks.list`), or null. */
  check?: TaskCheck | null
}

/** A resource of a task: a web link or a path, from a `#resource/` tag or a "Resources:" list. */
export interface TaskResource {
  target: string
  label: string
  style: "list" | "tag"
}

/** Where a drop puts a task next to another: before or after it at its level, or under it. */
export type DropPosition = "before" | "after" | "child"

/** Where a dragged task goes. */
export type TaskMoveTarget =
  | { kind: "status"; status: TaskStatus }
  | { kind: "heading"; headingKey: string }
  | { kind: "place"; anchor: TaskRecord; position: DropPosition }

export interface TaskSource {
  projectId: string
  projectName: string
  state: "ready" | "missing" | "ambiguous" | "error"
  relPath: string | null
  /** Full path of the task file in the main checkout, or null when none is selected. */
  path: string | null
  candidates: string[]
  revision: string | null
  headings: TaskHeading[]
  boardHeadings: TaskHeading[]
  error?: string
}

export interface TaskDraft {
  title: string
  details: string
  status: TaskStatus
  priority: string | null
  labels: string[]
  owner: string | null
  rq: string | null
}

export interface AgentChoice {
  id: string
  label: string
}

/** The latest agent session started for a task (`sessions.taskSessions`). */
export interface TaskSessionInfo {
  sessionId: string
  projectId: string
  workspaceId: string | null
  agentId: string
  taskRelPath: string
  taskId: string
  baseCommit: string | null
  live: boolean
  state: "working" | "waiting" | "exited"
  waitingReason: "initial-prompt" | "permission" | "question" | "turn-complete" | "idle" | null
  createdAt: number
}

/** The latest agent session started for `task`, found by its project, TODO file and id. */
export function sessionOfTask(
  sessions: TaskSessionInfo[],
  task: Pick<TaskRecord, "projectId" | "relPath" | "id">,
): TaskSessionInfo | null {
  if (!task.id) return null
  return (
    sessions.find(
      (session) =>
        session.projectId === task.projectId &&
        session.taskRelPath === task.relPath &&
        session.taskId === task.id,
    ) ?? null
  )
}

/** The pull request of a task session's branch (`science.tasks.pullRequests`). */
export interface TaskPullRequest {
  sessionId: string
  number: number
  url: string
}

/** The pull request of the latest agent session started for `task`, or null. */
export function pullRequestOf(
  pullRequests: TaskPullRequest[],
  sessions: TaskSessionInfo[],
  task: Pick<TaskRecord, "projectId" | "relPath" | "id">,
): TaskPullRequest | null {
  const session = sessionOfTask(sessions, task)
  if (!session) return null
  return pullRequests.find((pr) => pr.sessionId === session.sessionId) ?? null
}

interface TasksWorkspaceProps {
  tasks: TaskRecord[]
  sources: TaskSource[]
  /** The project chosen in the top bar picker, or "" for all projects. */
  projectId: string
  agents: AgentChoice[]
  defaultAgentId: string
  busy?: boolean
  error?: string | null
  /** How `#priority/` values map to the four priority levels. */
  priorityFormat: TaskPriorityFormat
  onCreate: (projectId: string, relPath: string, draft: TaskDraft) => Promise<void>
  onUpdate: (task: TaskRecord, draft: TaskDraft) => Promise<void>
  /** Open the task's TODO view. */
  onOpen: (task: TaskRecord) => void
  onMove: (task: TaskRecord, target: TaskMoveTarget) => Promise<void>
  onRun: (task: TaskRecord, agentId: string, prompt: string) => Promise<void>
  /** The latest agent session of each task that had one. */
  taskSessions: TaskSessionInfo[]
  /** The pull requests of those sessions' branches. */
  pullRequests: TaskPullRequest[]
  /** A card's Agent button: start an agent on the task and show its session in Tasks. */
  onAgent: (
    task: TaskRecord,
    agentId: string,
    place: BuildPlace,
    choice: LaunchChoice,
  ) => Promise<void>
  /** A card's Agent button in Autonomous mode: check the spec, then start in the background. */
  onAutonomous: (task: TaskRecord, agentId: string) => Promise<void>
  /** Show a task's running agent session in Tasks. */
  onShowSession: (task: TaskRecord, session: TaskSessionInfo) => void
  /** Open the review of the agent's work on a task waiting for review. */
  onReview: (task: TaskRecord) => void
  /** Shown at the right end of the toolbar row (the collapsed right panel's expand button). */
  toolbarEnd: ReactNode
}

/** The priority format of the open Tasks view, for the priority flags of rows and cards. */
const PriorityFormatContext = createContext<TaskPriorityFormat | null>(null)

/** Every listed task by key, unfiltered, to find a sub-task's parent. */
const TaskIndexContext = createContext<Map<string, TaskRecord>>(new Map())

/** The blocked task keys of each task index (see {@link blockedTaskKeys}), worked out once per listing. */
const blockedByIndex = new WeakMap<Map<string, TaskRecord>, Set<string>>()

function blockedKeys(index: Map<string, TaskRecord>): Set<string> {
  const cached = blockedByIndex.get(index)
  if (cached) return cached
  const keys = blockedTaskKeys([...index.values()])
  blockedByIndex.set(index, keys)
  return keys
}

/** The task being dragged, the drop place shown, and the move to run on drop. */
interface DragState {
  dragged: TaskRecord | null
  /**
   * True once the drag has moved over the view. Drop places that change the
   * layout (the list end zones) show only then: rows that shift under the
   * pointer at drag start end the drag.
   */
  moved: boolean
  start: (task: TaskRecord) => void
  end: () => void
  /** The row or card a drop would land on (`end:<id>` for a list's end zone). */
  hint: { key: string; position: DropPosition } | null
  setHint: (hint: { key: string; position: DropPosition } | null) => void
  move: (target: TaskMoveTarget) => void
}

const DragContext = createContext<DragState | null>(null)

/** What a card needs for its Agent button and its running-agent mark. */
interface CardAgentState {
  agents: AgentChoice[]
  defaultAgentId: string
  busy: boolean
  taskSessions: TaskSessionInfo[]
  pullRequests: TaskPullRequest[]
  onAgent: (
    task: TaskRecord,
    agentId: string,
    place: BuildPlace,
    choice: LaunchChoice,
  ) => Promise<void>
  onAutonomous: (task: TaskRecord, agentId: string) => Promise<void>
  onShowSession: (task: TaskRecord, session: TaskSessionInfo) => void
  onReview: (task: TaskRecord) => void
}

const CardAgentContext = createContext<CardAgentState | null>(null)

function useDrag(): DragState {
  const drag = useContext(DragContext)
  if (!drag) throw new Error("Task rows and cards need the drag state")
  return drag
}

/** Two tasks of the same TODO file, so one can be moved next to the other. */
function sameFile(a: TaskRecord, b: TaskRecord): boolean {
  return a.projectId === b.projectId && a.relPath === b.relPath
}

type ViewMode = "list" | "board"
type ListMode = "plain" | "headings"
type BoardMode = "headings" | "status"

const STATUS_ORDER: TaskStatus[] = ["backlog", "planned", "wip", "review", "done"]
const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  planned: "Planned",
  wip: "WIP",
  review: "Waiting for review",
  done: "Done",
}

interface KanbanLane {
  key: "todo" | "in-progress" | "done"
  title: string
  statuses: TaskStatus[]
  destination: TaskStatus
}

const KANBAN_LANES: KanbanLane[] = [
  {
    key: "todo",
    title: "Todo",
    statuses: ["backlog", "planned"],
    destination: "planned",
  },
  {
    key: "in-progress",
    title: "In Progress",
    statuses: ["wip", "review"],
    destination: "wip",
  },
  {
    key: "done",
    title: "Done",
    statuses: ["done"],
    destination: "done",
  },
]

function taskMatches(
  task: TaskRecord,
  filters: {
    query: string
    projectId: string
    status: string
    priority: string
    owner: string
    label: string
  },
): boolean {
  if (filters.projectId && task.projectId !== filters.projectId) return false
  if (filters.status && task.status !== filters.status) return false
  if (filters.priority && task.priority !== filters.priority) return false
  if (filters.owner && task.owner !== filters.owner) return false
  if (filters.label && !task.labels.includes(filters.label)) return false
  const query = filters.query.trim().toLocaleLowerCase()
  if (!query) return true
  const searchable = [
    task.title,
    task.details,
    task.projectName,
    task.heading?.label,
    task.owner,
    ...task.labels,
  ]
    .filter((value): value is string => Boolean(value))
    .join(" ")
  return fuzzyMatch(query, searchable) !== null
}

export function TasksWorkspace({
  tasks,
  sources,
  projectId,
  agents,
  defaultAgentId,
  busy = false,
  error,
  priorityFormat,
  onCreate,
  onUpdate,
  onOpen,
  onMove,
  onRun,
  taskSessions,
  pullRequests,
  onAgent,
  onAutonomous,
  onShowSession,
  onReview,
  toolbarEnd,
}: TasksWorkspaceProps) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const [view, setView] = useState<ViewMode>("board")
  const [listMode, setListMode] = useState<ListMode>("plain")
  const [boardMode, setBoardMode] = useState<BoardMode>("headings")
  const [query, setQuery] = useState("")
  const [status, setStatus] = useState("")
  const [priority, setPriority] = useState("")
  const [owner, setOwner] = useState("")
  const [label, setLabel] = useState("")
  const [showDone, setShowDone] = useState(false)
  const [creating, setCreating] = useState(false)
  const [running, setRunning] = useState<TaskRecord | null>(null)
  const [draggedKey, setDraggedKey] = useState<string | null>(null)
  const [dropHint, setDropHint] = useState<{ key: string; position: DropPosition } | null>(null)
  const [dragMoved, setDragMoved] = useState(false)
  const [headingSelections, setHeadingSelections] = useState<Record<string, string[]>>({})

  const shownSources = sources.filter((source) => !projectId || source.projectId === projectId)
  const writableSources = sources.filter(
    (source) => source.state === "ready" || source.state === "missing",
  )
  const filtered = useMemo(
    () =>
      tasks.filter(
        (task) =>
          (showDone || task.status !== "done") &&
          taskMatches(task, { query, projectId, status, priority, owner, label }),
      ),
    [tasks, showDone, query, projectId, status, priority, owner, label],
  )
  const priorities = unique(tasks.map((task) => task.priority).filter(isString))
  const owners = unique(tasks.map((task) => task.owner).filter(isString))
  const labels = unique(tasks.flatMap((task) => task.labels))
  const taskIndex = useMemo(() => new Map(tasks.map((task) => [task.key, task])), [tasks])
  const dragged = draggedKey ? (taskIndex.get(draggedKey) ?? null) : null
  const endDrag = () => {
    setDraggedKey(null)
    setDropHint(null)
    setDragMoved(false)
  }
  const drag: DragState = {
    dragged,
    moved: dragMoved,
    start: (task) => setDraggedKey(task.key),
    end: endDrag,
    hint: dropHint,
    setHint: setDropHint,
    move: (target) => {
      if (dragged) void onMove(dragged, target).catch(reportTaskActionFailure)
      endDrag()
    },
  }

  /**
   * A drop on a Kanban column's empty part. A sub-task dropped on its own
   * column leaves its parent: it becomes the task right after the parent.
   */
  const dropOn = (event: DragEvent, target: Exclude<TaskMoveTarget, { kind: "place" }>) => {
    event.preventDefault()
    if (!dragged) return endDrag()
    const parent = dragged.parentKey ? taskIndex.get(dragged.parentKey) : undefined
    const ownColumn =
      target.kind === "status"
        ? alreadyInStatusLane(dragged.status, target)
        : dragged.boardHeadingKey === target.headingKey
    if (parent && ownColumn) drag.move({ kind: "place", anchor: parent, position: "after" })
    else if (!alreadyInStatusLane(dragged.status, target)) drag.move(target)
    else endDrag()
  }

  return (
    <PriorityFormatContext.Provider value={priorityFormat}>
      <TaskIndexContext.Provider value={taskIndex}>
        <DragContext.Provider value={drag}>
          <CardAgentContext.Provider
            value={{
              agents,
              defaultAgentId,
              busy,
              taskSessions,
              pullRequests,
              onAgent,
              onAutonomous,
              onShowSession,
              onReview,
            }}
          >
            <section
              aria-label={t("Tasks")}
              className="flex min-h-0 flex-1 flex-col"
              data-testid="tasks-workspace"
              onDragOver={() => {
                if (dragged && !dragMoved) setDragMoved(true)
              }}
            >
              <div className="flex flex-wrap items-center gap-2 border-border border-b px-4 py-2">
                <div className="relative min-w-44 flex-1 sm:max-w-xs">
                  <Search
                    aria-hidden
                    className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    data-testid="tasks-search"
                    aria-label={t("Search tasks")}
                    title={t("Search task titles, details, projects, headings, owners, and labels")}
                    data-feature-help={t(
                      "Search task titles, details, projects, headings, owners, and labels",
                    )}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("Search tasks")}
                    className="h-8 pl-8"
                  />
                </div>
                <FilterSelect
                  label={t("All statuses")}
                  description={t("Filter tasks by status")}
                  value={status}
                  values={STATUS_ORDER}
                  render={(value) => t(STATUS_LABEL[value as TaskStatus])}
                  onChange={setStatus}
                />
                <FilterSelect
                  label={t("All priorities")}
                  description={t("Filter tasks by priority")}
                  value={priority}
                  values={priorities}
                  onChange={setPriority}
                />
                <FilterSelect
                  label={t("All owners")}
                  description={t("Filter tasks by owner")}
                  value={owner}
                  values={owners}
                  onChange={setOwner}
                />
                <FilterSelect
                  label={t("All labels")}
                  description={t("Filter tasks by label")}
                  value={label}
                  values={labels}
                  onChange={setLabel}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t(showDone ? "Hide done" : "Show done")}
                  data-feature-help={t(
                    showDone
                      ? "Hide completed tasks from this view"
                      : "Reveal completed tasks in this view",
                  )}
                  aria-pressed={showDone}
                  onClick={() => setShowDone((current) => !current)}
                  className="h-8 gap-1.5 text-muted-foreground"
                >
                  {showDone ? <EyeOff /> : <Eye />}
                  {t(showDone ? "Hide done" : "Show done")}
                </Button>
                <div
                  data-testid="tasks-toolbar-controls"
                  className="ml-auto flex shrink-0 items-center gap-1.5"
                >
                  <fieldset
                    aria-label={t("Grouping")}
                    data-testid="tasks-group-toggle"
                    className="flex rounded-md border border-border bg-muted/30 p-0.5"
                  >
                    {view === "list" ? (
                      <>
                        <ViewButton
                          active={listMode === "plain"}
                          label={t("No grouping")}
                          description={t("Show all tasks in one flat list")}
                          onClick={() => setListMode("plain")}
                        >
                          <Ungroup />
                        </ViewButton>
                        <ViewButton
                          active={listMode === "headings"}
                          label={t("Group by headings")}
                          description={t("Organize tasks using the TODO Markdown headings")}
                          onClick={() => setListMode("headings")}
                        >
                          <ListTree />
                        </ViewButton>
                      </>
                    ) : (
                      <>
                        <ViewButton
                          active={boardMode === "headings"}
                          label={t("Group by headings")}
                          description={t("Organize tasks using the TODO Markdown headings")}
                          onClick={() => setBoardMode("headings")}
                        >
                          <Heading2 />
                        </ViewButton>
                        <ViewButton
                          active={boardMode === "status"}
                          label={t("Group by Kanban")}
                          description={t("Organize tasks into Todo, In Progress, and Done")}
                          onClick={() => setBoardMode("status")}
                        >
                          <SquareKanban />
                        </ViewButton>
                      </>
                    )}
                  </fieldset>
                  <fieldset
                    aria-label={t("View")}
                    data-testid="tasks-view-toggle"
                    className="flex rounded-md border border-border bg-muted/30 p-0.5"
                  >
                    <ViewButton
                      active={view === "list"}
                      label={t("List view")}
                      description={t("Show tasks as compact rows")}
                      onClick={() => setView("list")}
                    >
                      <List />
                    </ViewButton>
                    <ViewButton
                      active={view === "board"}
                      label={t("Kanban view")}
                      description={t("Show tasks as draggable columns")}
                      onClick={() => setView("board")}
                    >
                      <Columns3 />
                    </ViewButton>
                  </fieldset>
                </div>
                <Button
                  size="sm"
                  className="h-8 gap-1.5"
                  disabled={writableSources.length === 0 || busy}
                  data-feature-help={t("Create a task in a project's TODO Markdown")}
                  onClick={() => setCreating(true)}
                >
                  <Plus className="size-4" />
                  {t("New task")}
                </Button>
                {toolbarEnd ? <div className="-me-2 flex shrink-0">{toolbarEnd}</div> : null}
              </div>

              {error ? <ErrorBanner message={translateKnownError(language, error)} /> : null}
              <SourceNotices sources={shownSources} />

              <div className="min-h-0 flex-1 overflow-auto">
                {filtered.length === 0 && view === "list" ? (
                  <div
                    data-testid="tasks-empty"
                    className="grid h-full place-items-center p-8 text-center"
                  >
                    <div>
                      <p className="font-medium text-sm">{t("No tasks found")}</p>
                      <p className="mt-1 text-muted-foreground text-xs">
                        {t("Tasks remain ordinary checkbox items in each project's TODO Markdown.")}
                      </p>
                    </div>
                  </div>
                ) : view === "list" && listMode === "plain" ? (
                  <TaskList
                    tasks={filtered}
                    onEdit={onOpen}
                    onRun={setRunning}
                    onToggle={(task) =>
                      void onUpdate(task, {
                        ...taskToDraft(task),
                        status: task.status === "done" ? "planned" : "done",
                      }).catch(reportTaskActionFailure)
                    }
                  />
                ) : view === "list" ? (
                  <HeadingTaskList
                    tasks={filtered}
                    sources={shownSources}
                    showProjectHeadings={!projectId}
                    onEdit={onOpen}
                    onRun={setRunning}
                    onToggle={(task) =>
                      void onUpdate(task, {
                        ...taskToDraft(task),
                        status: task.status === "done" ? "planned" : "done",
                      }).catch(reportTaskActionFailure)
                    }
                  />
                ) : boardMode === "status" ? (
                  <StatusBoard tasks={filtered} onDrop={dropOn} onEdit={onOpen} />
                ) : (
                  <HeadingBoard
                    tasks={filtered}
                    sources={shownSources}
                    selections={headingSelections}
                    onSelectionChange={(selectedProjectId, keys) =>
                      setHeadingSelections((current) => ({ ...current, [selectedProjectId]: keys }))
                    }
                    onDrop={dropOn}
                    onEdit={onOpen}
                  />
                )}
              </div>

              {creating ? (
                <TaskEditorDialog
                  sources={writableSources}
                  initialProjectId={projectId}
                  busy={busy}
                  onClose={() => setCreating(false)}
                  onSave={async (selectedProjectId, relPath, draft) => {
                    await onCreate(selectedProjectId, relPath, draft)
                    setCreating(false)
                  }}
                />
              ) : null}
              {running ? (
                <RunTaskDialog
                  task={running}
                  agents={agents}
                  defaultAgentId={defaultAgentId}
                  busy={busy}
                  onClose={() => setRunning(null)}
                  onRun={async (agentId, prompt) => {
                    await onRun(running, agentId, prompt)
                    setRunning(null)
                  }}
                />
              ) : null}
            </section>
          </CardAgentContext.Provider>
        </DragContext.Provider>
      </TaskIndexContext.Provider>
    </PriorityFormatContext.Provider>
  )
}

function TaskList({
  tasks,
  onEdit,
  onRun,
  onToggle,
}: {
  tasks: TaskRecord[]
  onEdit: (task: TaskRecord) => void
  onRun: (task: TaskRecord) => void
  onToggle: (task: TaskRecord) => void
}) {
  return (
    <div className="divide-y divide-border" data-testid="tasks-list">
      <TaskRows tasks={tasks} onEdit={onEdit} onRun={onRun} onToggle={onToggle} />
      <ListEndZone id="list" tasks={tasks} headingKey={null} />
    </div>
  )
}

function HeadingTaskList({
  tasks,
  sources,
  showProjectHeadings,
  onEdit,
  onRun,
  onToggle,
}: {
  tasks: TaskRecord[]
  sources: TaskSource[]
  showProjectHeadings: boolean
  onEdit: (task: TaskRecord) => void
  onRun: (task: TaskRecord) => void
  onToggle: (task: TaskRecord) => void
}) {
  const t = useTranslate()
  return (
    <div data-testid="tasks-heading-list">
      {sources.map((source) => {
        const projectTasks = tasks.filter((task) => task.projectId === source.projectId)
        if (projectTasks.length === 0) return null
        const taskGroups = groupBy(projectTasks, (task) => task.heading?.key ?? "ungrouped")
        const groups = source.headings
          .map((heading) => ({
            key: heading.key,
            title: heading.path.join(" / "),
            tasks: taskGroups.get(heading.key) ?? [],
          }))
          .filter((group) => group.tasks.length > 0)
        const knownHeadingKeys = new Set(source.headings.map((heading) => heading.key))
        for (const task of projectTasks) {
          const heading = task.heading
          if (!heading || knownHeadingKeys.has(heading.key)) continue
          knownHeadingKeys.add(heading.key)
          groups.push({
            key: heading.key,
            title: heading.path.join(" / "),
            tasks: taskGroups.get(heading.key) ?? [],
          })
        }
        const ungrouped = taskGroups.get("ungrouped")
        if (ungrouped?.length) {
          groups.push({ key: "ungrouped", title: t("Ungrouped"), tasks: ungrouped })
        }
        return (
          <section
            key={source.projectId}
            data-testid="task-list-project"
            aria-label={source.projectName}
          >
            {showProjectHeadings ? (
              <h2 className="border-border border-b bg-muted/40 px-4 py-2 font-medium text-panel-title text-xs uppercase tracking-wide">
                {source.projectName}
              </h2>
            ) : null}
            {groups.map((group) => (
              <section key={group.key} data-testid="task-list-group">
                <h3
                  data-testid="task-list-heading"
                  className="border-border border-b bg-muted/20 px-4 py-2 font-medium text-xs"
                >
                  {group.title}
                </h3>
                <div className="divide-y divide-border">
                  <TaskRows tasks={group.tasks} onEdit={onEdit} onRun={onRun} onToggle={onToggle} />
                  <ListEndZone
                    id={`${source.projectId}:${group.key}`}
                    tasks={group.tasks}
                    headingKey={group.key === "ungrouped" ? null : group.key}
                  />
                </div>
              </section>
            ))}
          </section>
        )
      })}
    </div>
  )
}

/**
 * Task rows in document order. A sub-task shown with its parent is indented
 * under it and joined by a tree line; one shown without its parent names the
 * parent instead. Rows take drops: the top or bottom quarter of a row puts the
 * dragged task before or after it at its level, the middle nests it under it.
 */
function TaskRows({
  tasks,
  onEdit,
  onRun,
  onToggle,
}: {
  tasks: TaskRecord[]
  onEdit: (task: TaskRecord) => void
  onRun: (task: TaskRecord) => void
  onToggle: (task: TaskRecord) => void
}) {
  const t = useTranslate()
  const drag = useDrag()
  const shownKeys = new Set(tasks.map((task) => task.key))
  return tasks.map((task, index) => {
    const next = tasks[index + 1]
    const attached = task.parentKey !== null && shownKeys.has(task.parentKey)
    const lastSubTask = attached && next?.parentKey !== task.parentKey
    const hasShownSubTasks = next !== undefined && next.parentKey === task.key
    /** The drop at the pointer, or null when this row takes no drop. */
    const dropAt = (event: DragEvent): { anchor: TaskRecord; position: DropPosition } | null => {
      const dragged = drag.dragged
      if (!dragged || dragged.key === task.key || !sameFile(dragged, task)) return null
      const position = pointerPosition(event)
      // Just below a parent is before its first sub-task, where the drop line shows.
      if (position === "after" && next && hasShownSubTasks) {
        return { anchor: next, position: "before" }
      }
      return { anchor: task, position }
    }
    const hint = drag.hint?.key === task.key ? drag.hint.position : null
    return (
      <article
        key={task.key}
        data-testid="task-row"
        data-sub-task={attached}
        data-drop={hint ?? undefined}
        draggable
        onDragStart={() => drag.start(task)}
        onDragEnd={drag.end}
        onDragOver={(event) => {
          if (!dropAt(event)) return
          event.preventDefault()
          drag.setHint({ key: task.key, position: pointerPosition(event) })
        }}
        onDragLeave={() => {
          if (drag.hint?.key === task.key) drag.setHint(null)
        }}
        onDrop={(event) => {
          const drop = dropAt(event)
          if (!drop) return
          event.preventDefault()
          event.stopPropagation()
          drag.move({ kind: "place", ...drop })
        }}
        className={cn(
          "group relative flex items-start gap-3 px-4 py-3 hover:bg-muted/30",
          attached && "pl-10",
          hint === "before" && "shadow-[inset_0_2px_0_var(--color-primary)]",
          hint === "after" && "shadow-[inset_0_-2px_0_var(--color-primary)]",
          hint === "child" && "bg-primary/10",
          drag.dragged?.key === task.key && "opacity-50",
        )}
      >
        {hasShownSubTasks ? (
          <span
            aria-hidden
            className="absolute top-7 bottom-0 left-6 border-muted-foreground/40 border-l"
          />
        ) : null}
        {attached ? <TreeLine last={lastSubTask} /> : null}
        <button
          type="button"
          aria-label={t(task.status === "done" ? "Mark planned" : "Mark done")}
          data-feature-help={t("Update this item's checkbox state in the project's TODO Markdown")}
          onClick={() => onToggle(task)}
          className={cn(
            "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border",
            task.status === "done"
              ? "border-primary bg-primary text-primary-foreground"
              : task.status === "wip" || task.status === "review"
                ? "border-amber-500 bg-amber-500/15 text-amber-600"
                : "border-muted-foreground/50",
          )}
        >
          {task.status === "done" ? <Check className="size-3" /> : null}
          {task.status === "wip" || task.status === "review" ? (
            <span className="text-[10px]">~</span>
          ) : null}
        </button>
        <button
          type="button"
          data-feature-label={task.title}
          data-feature-help={t("Open this task's TODO view")}
          onClick={() => onEdit(task)}
          className="min-w-0 flex-1 text-left"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "font-medium text-sm",
                task.status === "done" && "text-muted-foreground line-through",
              )}
            >
              {task.title}
            </span>
            <TaskBadges task={task} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
            {task.parentKey !== null && !attached ? <ParentLabel task={task} /> : null}
            <span>{task.projectName}</span>
            <ChevronRight className="size-3" />
            <span>{task.heading?.path.join(" / ") ?? t("Ungrouped")}</span>
            {task.details ? <span className="truncate">· {firstLine(task.details)}</span> : null}
          </div>
        </button>
        <button
          type="button"
          aria-label={`${t("Run agent for")} ${task.title}`}
          data-feature-help={t("Start an agent with this task's Markdown context as the prompt")}
          onClick={() => onRun(task)}
          className="rounded p-1.5 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:opacity-100 focus:opacity-100"
        >
          <Bot className="size-4" />
        </button>
        <button
          type="button"
          aria-label={`${t("Open")} ${task.title}`}
          data-feature-help={t("Open this task's TODO view")}
          onClick={() => onEdit(task)}
          className="rounded p-1.5 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:opacity-100 focus:opacity-100"
        >
          <PanelRight className="size-4" />
        </button>
      </article>
    )
  })
}

/** Before, after or onto a row or card, from where the pointer is on it. */
function pointerPosition(event: DragEvent): DropPosition {
  const bounds = event.currentTarget.getBoundingClientRect()
  if (bounds.height === 0) return "child"
  const ratio = (event.clientY - bounds.top) / bounds.height
  if (ratio < 0.25) return "before"
  if (ratio > 0.75) return "after"
  return "child"
}

/** The line joining a sub-task to its parent above: an elbow, and a line on for later sub-tasks. */
function TreeLine({ last }: { last: boolean }) {
  return (
    <span aria-hidden data-testid="task-tree-line">
      <span className="absolute top-0 left-6 h-[1.1rem] w-3 rounded-bl border-muted-foreground/40 border-b border-l" />
      {last ? null : (
        <span className="absolute top-0 bottom-0 left-6 border-muted-foreground/40 border-l" />
      )}
    </span>
  )
}

/** The parent's name, for a sub-task shown without its parent next to it. */
function ParentLabel({ task }: { task: TaskRecord }) {
  const t = useTranslate()
  const index = useContext(TaskIndexContext)
  const parent = task.parentKey ? index.get(task.parentKey) : undefined
  if (!parent) return null
  return (
    <span
      data-testid="task-parent-label"
      title={`${t("Sub-task of")} ${parent.title}`}
      className="flex min-w-0 shrink items-center gap-0.5 truncate text-[11px] text-muted-foreground"
    >
      <CornerDownRight className="size-3 shrink-0" />
      <span className="truncate">{parent.title}</span>
    </span>
  )
}

/**
 * A drop place after a list's last row, shown while a task is dragged. The
 * task goes after the last top-level task of its file there (so a sub-task
 * leaves its parent), or to the end of the heading when there is none.
 */
function ListEndZone({
  id,
  tasks,
  headingKey,
}: {
  id: string
  tasks: TaskRecord[]
  headingKey: string | null
}) {
  const t = useTranslate()
  const drag = useDrag()
  const dragged = drag.dragged
  if (!dragged || !drag.moved) return null
  const anchor = tasks.findLast(
    (task) => task.parentKey === null && task.key !== dragged.key && sameFile(task, dragged),
  )
  const target: TaskMoveTarget | null = anchor
    ? { kind: "place", anchor, position: "after" }
    : headingKey && tasks.some((task) => sameFile(task, dragged))
      ? { kind: "heading", headingKey }
      : null
  if (!target) return null
  const key = `end:${id}`
  return (
    <section
      aria-label={t("End of list")}
      data-testid="task-list-end"
      data-drop={drag.hint?.key === key ? "after" : undefined}
      onDragOver={(event) => {
        event.preventDefault()
        drag.setHint({ key, position: "after" })
      }}
      onDrop={(event) => {
        event.preventDefault()
        drag.move(target)
      }}
      className="px-4 py-2 text-muted-foreground text-xs data-[drop=after]:bg-primary/10"
    >
      {t("Drop here to place it at the end, as a task of its own")}
    </section>
  )
}

function alreadyInStatusLane(
  sourceStatus: TaskStatus,
  target: { kind: "status"; status: TaskStatus } | { kind: "heading"; headingKey: string },
): boolean {
  if (target.kind !== "status") return false
  if (target.status === "planned") return sourceStatus === "planned" || sourceStatus === "backlog"
  if (target.status === "wip") return sourceStatus === "wip" || sourceStatus === "review"
  return sourceStatus === target.status
}

function StatusBoard({ tasks, onDrop, onEdit }: BoardProps) {
  const t = useTranslate()
  return (
    <div className="p-4" data-testid="tasks-status-board">
      <AdaptiveBoardGrid>
        {KANBAN_LANES.map((lane) => (
          <BoardColumn
            key={lane.key}
            title={t(lane.title)}
            tasks={tasks.filter((task) => lane.statuses.includes(task.status))}
            onDrop={(event) => onDrop(event, { kind: "status", status: lane.destination })}
            onEdit={onEdit}
          />
        ))}
      </AdaptiveBoardGrid>
    </div>
  )
}

function AdaptiveBoardGrid({ children }: { children: ReactNode }) {
  return (
    <div
      data-testid="adaptive-board-grid"
      className="grid max-w-[67.25rem] justify-start gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),16.25rem))]"
    >
      {children}
    </div>
  )
}

function ColumnPicker({
  label,
  columns,
  visibleKeys,
  maxVisible,
  onToggle,
}: {
  label: string
  columns: Array<{ key: string; title: string; count: number }>
  visibleKeys: string[]
  maxVisible: number
  onToggle: (key: string) => void
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [rootRef], () => setOpen(false))
  const hiddenTaskCount = columns
    .filter((column) => !visibleKeys.includes(column.key))
    .reduce((sum, column) => sum + column.count, 0)
  const hiddenColumnCount = columns.length - visibleKeys.length
  const hiddenTaskLabel =
    hiddenTaskCount === 0
      ? ""
      : `, ${hiddenTaskCount} ${t(hiddenTaskCount === 1 ? "task" : "tasks")} ${t("in hidden columns")}`
  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label={
          hiddenColumnCount > 0
            ? `${label.replace(t("Choose columns for"), t("Restore hidden columns for"))} (${hiddenColumnCount} ${t("hidden")}${hiddenTaskLabel})`
            : `${label} (${visibleKeys.length} ${t("of")} ${columns.length})`
        }
        aria-expanded={open}
        aria-haspopup="menu"
        data-feature-help={t("Choose which TODO Markdown headings appear as Kanban columns")}
        onClick={() => setOpen((current) => !current)}
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-muted-foreground text-xs hover:bg-accent hover:text-foreground"
      >
        {hiddenColumnCount > 0 ? (
          <EyeOff className="size-3.5" />
        ) : (
          <Columns3 className="size-3.5" />
        )}
        {hiddenColumnCount > 0
          ? `${t("Hidden")} ${hiddenColumnCount}`
          : `${t("Columns")} ${visibleKeys.length}/${columns.length}`}
        {hiddenTaskCount > 0 ? (
          <span className="text-amber-600 dark:text-amber-400">
            · {hiddenTaskCount} {t("hidden")}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute top-full right-0 z-30 mt-1 max-h-72 w-64 overflow-auto rounded-md border border-border bg-popover p-1 shadow-lg"
        >
          {columns.map((column) => {
            const visible = visibleKeys.includes(column.key)
            const atLimit = !visible && visibleKeys.length >= maxVisible
            return (
              <button
                key={column.key}
                type="button"
                role="menuitemcheckbox"
                aria-checked={visible}
                aria-label={`${t(visible ? "Hide" : "Show")} ${column.title} ${t("column")} (${column.count} ${t(column.count === 1 ? "task" : "tasks")})`}
                disabled={atLimit}
                title={
                  atLimit ? `${t("Hide another column before showing")} ${column.title}` : undefined
                }
                onClick={() => onToggle(column.key)}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
              >
                {visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                <span className="min-w-0 truncate">{column.title}</span>
                <span className="ml-auto shrink-0 text-muted-foreground">{column.count}</span>
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

function toggleSelectedKey<T extends string>(selected: T[], key: T, limit: number): T[] {
  if (selected.includes(key)) return selected.filter((candidate) => candidate !== key)
  if (selected.length >= limit) return selected
  return [...selected, key]
}

function headingVisibleKeys(
  projectId: string,
  columns: Array<{ visibilityKey: string }>,
  selections: Record<string, string[]>,
): string[] {
  const available = new Set(columns.map((column) => column.visibilityKey))
  const selected = selections[projectId]
  if (selected) return selected.filter((key) => available.has(key))
  return columns.slice(0, 4).map((column) => column.visibilityKey)
}

function HeadingBoard({
  tasks,
  sources,
  selections,
  onSelectionChange,
  onDrop,
  onEdit,
}: BoardProps & {
  sources: TaskSource[]
  selections: Record<string, string[]>
  onSelectionChange: (projectId: string, keys: string[]) => void
}) {
  const t = useTranslate()
  const drag = useDrag()
  return (
    <div className="flex flex-col gap-5 p-4" data-testid="tasks-heading-board">
      {sources
        .filter((source) => source.state === "ready")
        .map((source) => {
          const projectTasks = tasks.filter((task) => task.projectId === source.projectId)
          const taskGroups = groupBy(projectTasks, (task) => task.boardHeadingKey ?? "ungrouped")
          const titleOccurrences = new Map<string, number>()
          const columns = source.boardHeadings.map((heading) => {
            const title = heading.path.join(" / ")
            const occurrence = titleOccurrences.get(title) ?? 0
            titleOccurrences.set(title, occurrence + 1)
            return {
              key: heading.key,
              visibilityKey: `${title}\u0000${occurrence}`,
              title,
              tasks: taskGroups.get(heading.key) ?? [],
            }
          })
          const ungrouped = taskGroups.get("ungrouped")
          if (ungrouped?.length) {
            columns.push({
              key: "ungrouped",
              visibilityKey: "ungrouped",
              title: t("Ungrouped"),
              tasks: ungrouped,
            })
          }
          const visibleKeys = headingVisibleKeys(source.projectId, columns, selections)
          return (
            <section key={source.projectId} data-testid="tasks-heading-project">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="min-w-0 truncate font-medium text-panel-title text-xs uppercase tracking-wide">
                  {source.projectName}
                </h2>
                <ColumnPicker
                  label={`${t("Choose columns for")} ${source.projectName}`}
                  columns={columns.map((column) => ({
                    key: column.visibilityKey,
                    title: column.title,
                    count: column.tasks.length,
                  }))}
                  visibleKeys={visibleKeys}
                  maxVisible={4}
                  onToggle={(key) =>
                    onSelectionChange(source.projectId, toggleSelectedKey(visibleKeys, key, 4))
                  }
                />
              </div>
              <AdaptiveBoardGrid>
                {columns
                  .filter((column) => visibleKeys.includes(column.visibilityKey))
                  .map((column) => (
                    <BoardColumn
                      key={column.key}
                      title={column.title}
                      tasks={column.tasks}
                      onHide={() =>
                        onSelectionChange(
                          source.projectId,
                          visibleKeys.filter((key) => key !== column.visibilityKey),
                        )
                      }
                      onDrop={(event) => {
                        if (
                          column.key !== "ungrouped" &&
                          drag.dragged?.projectId === source.projectId
                        ) {
                          onDrop(event, { kind: "heading", headingKey: column.key })
                        }
                      }}
                      onEdit={onEdit}
                    />
                  ))}
              </AdaptiveBoardGrid>
              {visibleKeys.length === 0 ? (
                <p className="py-8 text-center text-muted-foreground text-xs">
                  {t("No Heading columns selected. Use Columns to show one.")}
                </p>
              ) : null}
            </section>
          )
        })}
    </div>
  )
}

interface BoardProps {
  tasks: TaskRecord[]
  onDrop: (event: DragEvent, target: Exclude<TaskMoveTarget, { kind: "place" }>) => void
  onEdit: (task: TaskRecord) => void
}

function BoardColumn({
  title,
  tasks,
  onHide,
  onDrop,
  onEdit,
}: {
  title: string
  tasks: TaskRecord[]
  onHide?: () => void
  onDrop: (event: DragEvent) => void
  onEdit: (task: TaskRecord) => void
}) {
  const t = useTranslate()
  return (
    <fieldset
      aria-label={title}
      data-testid="board-column"
      className="min-h-40 min-w-0 rounded-lg border border-border bg-muted/20"
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
    >
      <header className="flex min-w-0 items-center gap-2 border-border border-b px-3 py-2">
        <h3 className="min-w-0 flex-1 truncate font-medium text-xs" title={title}>
          {title}
        </h3>
        <span className="shrink-0 text-muted-foreground text-xs">{tasks.length}</span>
        {onHide ? (
          <Button
            variant="ghost"
            size="icon"
            className="size-6 shrink-0 text-muted-foreground"
            aria-label={`${t("Hide")} ${title} ${t("column")}`}
            data-feature-help={t("Hide this heading column without changing the TODO Markdown")}
            onClick={onHide}
          >
            <Eye className="size-3.5" />
          </Button>
        ) : null}
      </header>
      <div className="flex flex-col gap-1.5 p-1.5">
        <BoardCards tasks={tasks} onEdit={onEdit} />
      </div>
    </fieldset>
  )
}

/**
 * A column's cards in document order. A sub-task whose parent card is in the
 * same column sits under it, joined by a tree line; one without its parent
 * card there shows the parent's name. Dropping a card onto a card makes it
 * that card's sub-task.
 */
function BoardCards({
  tasks,
  onEdit,
}: {
  tasks: TaskRecord[]
  onEdit: (task: TaskRecord) => void
}) {
  const t = useTranslate()
  const drag = useDrag()
  const shownKeys = new Set(tasks.map((task) => task.key))
  return tasks.map((task, index) => {
    const attached = task.parentKey !== null && shownKeys.has(task.parentKey)
    const lastSubTask = attached && tasks[index + 1]?.parentKey !== task.parentKey
    const nestHere = (): boolean => {
      const dragged = drag.dragged
      return (
        dragged !== null &&
        dragged.key !== task.key &&
        dragged.parentKey !== task.key &&
        sameFile(dragged, task)
      )
    }
    const nestHint = drag.hint?.key === task.key
    return (
      <div
        key={task.key}
        data-testid={`task-card-frame-${task.key}`}
        className={cn("group/card relative min-w-0", attached && "pl-5")}
      >
        {attached ? (
          <span aria-hidden data-testid="task-tree-line">
            <span className="absolute -top-1.5 left-2 h-[calc(50%+0.375rem)] w-3 rounded-bl border-muted-foreground/40 border-b border-l" />
            {lastSubTask ? null : (
              <span className="absolute -top-1.5 -bottom-1.5 left-2 border-muted-foreground/40 border-l" />
            )}
          </span>
        ) : null}
        <button
          type="button"
          draggable
          data-testid="task-card"
          data-sub-task={attached}
          data-dragging={drag.dragged?.key === task.key}
          data-drop={nestHint ? "child" : undefined}
          data-feature-label={task.title}
          data-feature-help={t(
            "Open this task's TODO view, or drag it to update the TODO Markdown",
          )}
          onDragStart={() => drag.start(task)}
          onDragEnd={drag.end}
          onDragOver={(event) => {
            if (!nestHere()) return
            event.preventDefault()
            event.stopPropagation()
            drag.setHint({ key: task.key, position: "child" })
          }}
          onDragLeave={() => {
            if (nestHint) drag.setHint(null)
          }}
          onDrop={(event) => {
            if (!nestHere()) return
            event.preventDefault()
            event.stopPropagation()
            drag.move({ kind: "place", anchor: task, position: "child" })
          }}
          onClick={() => onEdit(task)}
          className={cn(
            "w-full min-w-0 rounded-md border border-border bg-background p-2 text-left shadow-sm data-[dragging=true]:opacity-50 data-[drop=child]:ring-2 data-[drop=child]:ring-primary",
            task.status === "review" ? "pr-28" : "pr-14",
          )}
        >
          {task.parentKey !== null && !attached ? <ParentLabel task={task} /> : null}
          <span className="line-clamp-2 break-words font-medium text-xs">{task.title}</span>
          <span className="mt-1 flex min-w-0 items-center gap-1 overflow-hidden text-[11px] text-muted-foreground">
            <TaskBadges task={task} />
            <span className="min-w-0 truncate">{task.projectName}</span>
          </span>
        </button>
        <CardAgentControls task={task} />
        <CardPullRequest task={task} />
      </div>
    )
  })
}

/**
 * The top right of a card: a small mark while an agent session started for the
 * task runs (it pulses while the agent works, and opens the session), and the
 * Agent button, which starts an agent on the task.
 */
function CardAgentControls({ task }: { task: TaskRecord }) {
  const t = useTranslate()
  const state = useContext(CardAgentContext)
  if (!state) throw new Error("CardAgentControls needs the card agent state")
  const session = sessionOfTask(state.taskSessions, task)
  const running = session?.live ? session : null
  return (
    <div className="absolute top-1.5 right-1.5 flex items-center gap-0.5">
      {task.status === "review" ? (
        <button
          type="button"
          data-feature-help={t(
            "Review the agent's work on this task, then approve it or send it back",
          )}
          onClick={() => state.onReview(task)}
          className="flex h-6 items-center rounded border border-amber-500/50 px-1.5 font-medium text-[10px] text-amber-700 hover:bg-amber-500/10 dark:text-amber-400"
        >
          {t("Review")}
        </button>
      ) : null}
      {running ? (
        <button
          type="button"
          data-testid="task-agent-running"
          data-state={running.state}
          aria-label={t("Show agent session")}
          title={running.state === "working" ? t("Agent working") : t("Agent waiting")}
          data-feature-help={t("Show the agent session started for this task, here in Tasks")}
          onClick={() => state.onShowSession(task, running)}
          className="flex size-6 items-center justify-center rounded hover:bg-accent"
        >
          <span
            aria-hidden
            className={cn(
              "size-2 rounded-full",
              running.state === "working" ? "animate-pulse bg-emerald-500" : "bg-amber-500",
            )}
          />
        </button>
      ) : null}
      <div className="opacity-0 focus-within:opacity-100 group-hover/card:opacity-100">
        <AgentMenu
          label={t("Agent")}
          selectLabel={t("Agent to start")}
          icon={<Bot className="size-3.5" />}
          help={t(
            "Start an agent on this task and follow its session here in Tasks, with this task in the right panel. The task is marked WIP and assigned to the agent.",
          )}
          trigger="icon"
          agents={state.agents}
          defaultAgentId={state.defaultAgentId}
          busy={state.busy}
          onStart={(agentId, place, choice) => state.onAgent(task, agentId, place, choice)}
          onAutonomous={(agentId) => state.onAutonomous(task, agentId)}
          onError={reportTaskActionFailure}
        />
      </div>
    </div>
  )
}

/** The bottom right of a card: a link to the pull request of the task's work, when it has one. */
function CardPullRequest({ task }: { task: TaskRecord }) {
  const t = useTranslate()
  const state = useContext(CardAgentContext)
  if (!state) throw new Error("CardPullRequest needs the card agent state")
  const pr = pullRequestOf(state.pullRequests, state.taskSessions, task)
  if (!pr) return null
  return (
    <a
      data-testid="task-pull-request"
      href={pr.url}
      target="_blank"
      rel="noreferrer"
      title={`${t("Open the pull request on GitHub")}: ${pr.url}`}
      className="absolute right-1.5 bottom-1.5 rounded px-1 font-medium text-[10px] text-muted-foreground underline hover:bg-accent hover:text-foreground"
    >
      #{pr.number}
    </a>
  )
}

function TaskBadges({ task }: { task: TaskRecord }) {
  const t = useTranslate()
  const format = useContext(PriorityFormatContext)
  if (!format) throw new Error("TaskBadges needs the priority format")
  const level = taskPriorityLevel(task.priority, format)
  const blocked = blockedKeys(useContext(TaskIndexContext)).has(task.key)
  return (
    <>
      {blocked ? (
        <span
          data-testid="task-blocked-badge"
          className="shrink-0 whitespace-nowrap rounded bg-red-500/15 px-1.5 py-0.5 font-medium text-[10px] text-red-700 dark:text-red-400"
        >
          {t("Blocked")}
        </span>
      ) : null}
      {task.status === "done" ? null : <SpecCheckMark check={task.check ?? null} />}
      {task.status === "review" ? (
        <span
          data-testid="task-review-badge"
          className="shrink-0 whitespace-nowrap rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-[10px] text-amber-700 dark:text-amber-400"
        >
          {t("Waiting for review")}
        </span>
      ) : (
        <Badge>{t(STATUS_LABEL[task.status])}</Badge>
      )}
      {task.status !== "review" && task.review ? (
        <span
          data-testid="task-review-badge"
          className={cn(
            "shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 font-medium text-[10px]",
            task.review === "approved"
              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
              : "bg-muted text-muted-foreground",
          )}
        >
          {task.review === "approved"
            ? t("Approved")
            : task.review === "changes"
              ? t("Sent back")
              : `${t("Review")}: ${task.review}`}
        </span>
      ) : null}
      {level ? (
        <Flag
          role="img"
          aria-label={`${t("Priority")}: ${t(PRIORITY_LABEL[level])}`}
          className={cn("size-3 shrink-0", PRIORITY_COLOR[level])}
        />
      ) : task.priority ? (
        <Badge>{task.priority}</Badge>
      ) : null}
      {task.owner ? <Badge>@{task.owner}</Badge> : null}
      {task.labels.map((value) => (
        <Badge key={value}>#{value}</Badge>
      ))}
    </>
  )
}

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-muted-foreground text-[10px]">
      {children}
    </span>
  )
}

function SourceNotices({ sources }: { sources: TaskSource[] }) {
  const t = useTranslate()
  const notices = sources.filter(
    (source) => source.state === "ambiguous" || source.state === "error",
  )
  if (notices.length === 0) return null
  return (
    <div className="border-amber-500/30 border-b bg-amber-500/10 px-4 py-2 text-amber-700 text-xs dark:text-amber-300">
      {notices.map((source) => (
        <p key={source.projectId}>
          <strong>{source.projectName}:</strong>{" "}
          {source.state === "ambiguous"
            ? `${t("multiple TODO Markdown files found")} (${source.candidates.join(", ")}); ${t("resolve the duplicate before editing tasks in PI Lab.")}`
            : (source.error ?? t("TODO Markdown could not be read."))}
        </p>
      ))}
    </div>
  )
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="border-destructive/30 border-b bg-destructive/10 px-4 py-2 text-destructive text-xs">
      {message}
    </div>
  )
}

/** Handle rejected UI actions; the owning mutation supplies the visible error banner. */
function reportTaskActionFailure(error: unknown): void {
  console.warn("Task action failed:", error)
}

/** The New task dialog; an existing task is edited in its TODO view. */
function TaskEditorDialog({
  sources,
  initialProjectId,
  busy,
  onClose,
  onSave,
}: {
  sources: TaskSource[]
  initialProjectId: string
  busy: boolean
  onClose: () => void
  onSave: (projectId: string, relPath: string, draft: TaskDraft) => Promise<void>
}) {
  const t = useTranslate()
  const initialSource =
    sources.find((source) => source.projectId === initialProjectId) ?? sources[0]
  const [projectId, setProjectId] = useState(initialSource?.projectId ?? "")
  const source = sources.find((candidate) => candidate.projectId === projectId)
  const sourceChoices =
    source?.state === "ambiguous"
      ? source.candidates
      : [source?.relPath ?? "TODO.md"].filter(isString)
  const [relPath, setRelPath] = useState(sourceChoices[0] ?? "TODO.md")
  const [title, setTitle] = useState("")
  const [details, setDetails] = useState("")
  const [status, setStatus] = useState<TaskStatus>("planned")
  const [priority, setPriority] = useState("")
  const [labels, setLabels] = useState("")
  const [owner, setOwner] = useState("")
  const format = useContext(PriorityFormatContext)
  if (!format) throw new Error("The New task dialog needs the priority format")

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!title.trim() || !projectId || !relPath) return
    await onSave(projectId, relPath, {
      title: title.trim(),
      details: details.trim(),
      status,
      priority: priority.trim() || null,
      labels: labels
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean),
      owner: owner.trim() || null,
      rq: null,
    })
  }

  return (
    <Modal title={t("New task")} onClose={onClose}>
      <form
        onSubmit={(event) => void submit(event).catch(reportTaskActionFailure)}
        className="flex flex-col gap-4"
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("Project")}>
            <select
              aria-label={t("Project")}
              value={projectId}
              onChange={(event) => {
                const next = event.target.value
                setProjectId(next)
                const nextSource = sources.find((candidate) => candidate.projectId === next)
                setRelPath(nextSource?.relPath ?? nextSource?.candidates[0] ?? "TODO.md")
              }}
              className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
            >
              {sources.map((candidate) => (
                <option key={candidate.projectId} value={candidate.projectId}>
                  {candidate.projectName}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("TODO file")}>
            <select
              aria-label={t("TODO file")}
              value={relPath}
              onChange={(event) => setRelPath(event.target.value)}
              className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
            >
              {sourceChoices.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {candidate}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label={t("Title")}>
          <Input
            aria-label={t("Title")}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            autoFocus
          />
        </Field>
        <Field label={t("Details")}>
          <textarea
            aria-label={t("Details")}
            value={details}
            onChange={(event) => setDetails(event.target.value)}
            rows={7}
            placeholder={t("Optional Markdown detail block")}
            className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm outline-none"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("Stage")}>
            <select
              aria-label={t("Stage")}
              value={status}
              onChange={(event) => setStatus(event.target.value as TaskStatus)}
              className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
            >
              {STATUS_ORDER.map((value) => (
                <option key={value} value={value}>
                  {t(STATUS_LABEL[value])}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("Priority")}>
            <select
              aria-label={t("Priority")}
              value={priority}
              onChange={(event) => setPriority(event.target.value)}
              className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
            >
              <option value="">{t("None")}</option>
              {TASK_PRIORITY_LEVELS.map((level) => (
                <option key={level} value={format.write[level]}>
                  {t(PRIORITY_LABEL[level])}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("Labels")}>
            <Input
              aria-label={t("Labels")}
              value={labels}
              onChange={(event) => setLabels(event.target.value)}
              placeholder="ui, parser"
            />
          </Field>
          <Field label={t("Owner")}>
            <Input
              aria-label={t("Owner")}
              value={owner}
              onChange={(event) => setOwner(event.target.value)}
              placeholder={t("Optional")}
            />
          </Field>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button type="submit" size="sm" disabled={busy || !title.trim()}>
            {t("Save")}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function RunTaskDialog({
  task,
  agents,
  defaultAgentId,
  busy,
  onClose,
  onRun,
}: {
  task: TaskRecord
  agents: AgentChoice[]
  defaultAgentId: string
  busy: boolean
  onClose: () => void
  onRun: (agentId: string, prompt: string) => Promise<void>
}) {
  const t = useTranslate()
  const [agentId, setAgentId] = useState(
    agents.some((agent) => agent.id === defaultAgentId) ? defaultAgentId : (agents[0]?.id ?? ""),
  )
  const [prompt, setPrompt] = useState(() => taskPrompt(task, null))
  return (
    <Modal title={t("Run agent from task")} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <Field label={t("Agent")}>
          <select
            aria-label={t("Agent")}
            value={agentId}
            onChange={(event) => setAgentId(event.target.value)}
            className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("Prompt")}>
          <textarea
            aria-label={t("Prompt")}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            rows={10}
            className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm outline-none"
          />
        </Field>
        <p className="text-muted-foreground text-xs">
          {t("Model and reasoning-effort controls are intentionally deferred.")}
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            size="sm"
            disabled={busy || !agentId || !prompt.trim()}
            onClick={() => void onRun(agentId, prompt.trim()).catch(reportTaskActionFailure)}
          >
            {t("Run agent")}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

function Modal({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const t = useTranslate()
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="presentation">
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
      >
        <header className="flex items-center justify-between border-border border-b px-4 py-3">
          <h2 className="font-semibold text-sm">{title}</h2>
          <button
            type="button"
            aria-label={t("Close")}
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </header>
        <div className="overflow-y-auto p-4">{children}</div>
      </section>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="font-medium text-xs">{label}</span>
      {children}
    </div>
  )
}

function FilterSelect({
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
      className="h-8 rounded-md border border-border bg-background px-2 text-xs"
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

function ViewButton({
  active,
  label,
  description,
  onClick,
  children,
}: {
  active: boolean
  label: string
  description: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={description}
      aria-label={label}
      data-feature-label={label}
      data-feature-help={description}
      aria-pressed={active}
      data-active={active}
      onClick={onClick}
      className="grid size-7 place-items-center rounded text-muted-foreground data-[active=true]:bg-background data-[active=true]:text-foreground data-[active=true]:shadow-sm [&_svg]:size-3.5"
    >
      {children}
    </button>
  )
}

function taskToDraft(task: TaskRecord): TaskDraft {
  return {
    title: task.title,
    details: task.details,
    status: task.status,
    priority: task.priority,
    labels: task.labels,
    owner: task.owner,
    rq: task.rq,
  }
}

function firstLine(value: string): string {
  return value.split(/\r?\n/, 1)[0] ?? ""
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values)).sort((a, b) => a.localeCompare(b))
}

function isString(value: string | null): value is string {
  return value !== null
}

function groupBy<T>(items: T[], keyFor: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = keyFor(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}
