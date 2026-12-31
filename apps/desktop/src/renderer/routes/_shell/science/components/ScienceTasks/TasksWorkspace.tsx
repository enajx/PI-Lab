import {
  TASK_BOARD_COLUMNS,
  TASK_DISPLAY_FIELD_LABELS,
  TASK_PRIORITY_LEVELS,
  type TaskBoardColumn,
  type TaskDisplayField,
  type TaskPriorityFormat,
  type TaskSwimlanes,
} from "@pi-lab/local-db/editor-settings"
import { fuzzyMatch } from "@pi-lab/shared/search/fuzzy"
import { Button, cn, Input } from "@pi-lab/ui"
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Columns3,
  CornerDownRight,
  Eye,
  EyeOff,
  Flag,
  GitPullRequest,
  Link2,
  List,
  ListFilter,
  ListTree,
  PanelRight,
  Paperclip,
  Plus,
  Search,
  Tag,
  X,
} from "lucide-react"
import {
  createContext,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { blockedTaskKeys } from "../../../../../../shared/blockedTasks"
import { AgentStart } from "../../../../../components/AgentStart"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { keepTabInside, useWindowFocus } from "../../../../../components/windowFocus"
import { translateKnownError } from "../../../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useLinkTaskAgent } from "../../../../../preferences/preferences"
import { overlayIsOpen } from "../../../../../shortcuts/keyGuards"
import { eventMatchesShortcut, getBinding } from "../../../../../shortcuts/shortcuts"
import { LookMark } from "../../../../../visualLook/LookMark"
import { AgentMenu, type BuildPlace, type LaunchChoice } from "./AgentMenu"
import { IssuePill, type IssueSyncInfo, LinkIssueButton } from "./IssueSection"
import { SpecCheckMark, type TaskCheck } from "./SpecCheck"
import { DisplayMenu, type SwimlaneMenu } from "./TaskDisplay"
import {
  agentInitials,
  doneLast,
  FieldPill,
  FilterSelect,
  LabelPill,
  PriorityFlag,
  StatusIcon,
  shortAge,
} from "./TaskFields"
import { PRIORITY_LABEL, taskPriorityLevel, taskPrompt } from "./taskMeta"
import { ReportTaskFailure, useTaskFailure } from "./useTaskFailure"
import { inProgress, type RunningAgent, runningAgentOf, type TaskRunningAgent } from "./workedOn"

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
  /** When the task's lines last changed (git blame of the TODO file, epoch ms), or null when unknown. */
  updatedAt?: number | null
  /** Number of the linked GitHub issue (`#issue/<number>`), or null. */
  issue?: number | null
  /** The linked issue's sync state, or null when the task has no issue. */
  issueSync?: IssueSyncInfo | null
}

/** A resource of a task: a web link or a path, from a `#resource/` tag or a "Resources:" list. */
export interface TaskResource {
  target: string
  label: string
  style: "list" | "tag"
}

/** Where a drop puts a task next to another: before or after it at its level, or under it. */
export type DropPosition = "before" | "after" | "child"

/** Where a dragged task goes; a move to a heading may also set the status (Split by state). */
export type TaskMoveTarget =
  | { kind: "status"; status: TaskStatus }
  | { kind: "heading"; headingKey: string; status?: TaskStatus }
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
  /** The project chosen in the Tasks toolbar, or "" for all projects. */
  projectId: string
  agents: AgentChoice[]
  defaultAgentId: string
  busy?: boolean
  error?: string | null
  /** How `#priority/` values map to the four priority levels. */
  priorityFormat: TaskPriorityFormat
  /** Write a new task; `headingKey` null puts it at the end of the file. */
  onCreate: (
    projectId: string,
    relPath: string,
    draft: TaskDraft,
    headingKey: string | null,
  ) => Promise<void>
  onUpdate: (task: TaskRecord, draft: TaskDraft) => Promise<void>
  /** Open the task's TODO view. */
  onOpen: (task: TaskRecord) => void
  onOpenInPanel: (task: TaskRecord) => void
  onNewTask: (status: TaskStatus) => void
  onMove: (task: TaskRecord, target: TaskMoveTarget) => Promise<void>
  onRun: (
    task: TaskRecord,
    agentId: string,
    prompt: string,
    place: BuildPlace,
    choice: LaunchChoice,
  ) => Promise<void>
  /** The latest agent session of each task that had one. */
  taskSessions: TaskSessionInfo[]
  /** The pull requests of those sessions' branches. */
  pullRequests: TaskPullRequest[]
  /** Start an agent on the task and open its session in Project view. */
  onAgent: (
    task: TaskRecord,
    agentId: string,
    place: BuildPlace,
    choice: LaunchChoice,
  ) => Promise<void>
  /** A card's Agent button in Autonomous mode: check the spec, then start in the background. */
  onAutonomous: (task: TaskRecord, agentId: string, choice: LaunchChoice) => Promise<void>
  /** Open a task's running agent session in Project view. */
  onShowSession: (task: TaskRecord, session: TaskSessionInfo) => void
  /** Open the review of the agent's work on a task waiting for review. */
  onReview: (task: TaskRecord) => void
  /** Project picker before search, issue import after New. */
  toolbarStart?: ReactNode
  toolbarEnd: ReactNode
  /** Missing task files and issue sync errors for the chosen projects. */
  sourcePrompts?: ReactNode
  /** The fields shown on rows and cards (Display panel, Settings > Tasks). */
  displayFields: readonly TaskDisplayField[]
  /** The Display panel changed the shown fields (of the chosen project, or the default). */
  onDisplayFieldsChange: (fields: TaskDisplayField[]) => void
  /** A change of the shown fields is being saved (the Display toggles wait for it). */
  displaySaving: boolean
  /** Swimlanes of the board by status with All projects (Display panel). */
  swimlanes: TaskSwimlanes
  /** The Display panel or a lane header changed the swimlanes (saved like the shown fields). */
  onSwimlanesChange: (swimlanes: TaskSwimlanes) => void
  /** Split by state of the board by headings (Display panel). */
  splitByState: boolean
  /** The Display panel changed Split by state (saved like the shown fields). */
  onSplitByStateChange: (splitByState: boolean) => void
  /** The running agent sessions of every project. */
  runningAgents: RunningAgent[]
  /** Tasks linked to a running agent because they turned [~] while it ran (see `workedOn.ts`). */
  autoLinks: ReadonlyMap<string, string>
  /** "Link to running agent" on a card: record the task on that agent's session. */
  onLinkAgent: (task: TaskRecord, sessionId: string) => Promise<void>
}

/** The fields shown on rows and cards, and the time ages are counted to. */
interface DisplayState {
  fields: ReadonlySet<TaskDisplayField>
  now: number
}

const DisplayContext = createContext<DisplayState | null>(null)

function useDisplay(): DisplayState {
  const display = useContext(DisplayContext)
  if (!display) throw new Error("Task rows and cards need the display state")
  return display
}

/** Where an Add task card or row writes its task; null opens the New task panel instead. */
type AddTarget = {
  projectId: string
  relPath: string
  status: TaskStatus
  headingKey: string | null
} | null

/** Add a task with this title at the target, or open the New task panel with the status. */
type AddTask = (target: AddTarget, status: TaskStatus, title: string) => Promise<void>

const AddTaskContext = createContext<AddTask | null>(null)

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
  onAutonomous: (task: TaskRecord, agentId: string, choice: LaunchChoice) => Promise<void>
  onShowSession: (task: TaskRecord, session: TaskSessionInfo) => void
  onReview: (task: TaskRecord) => void
  runningAgents: RunningAgent[]
  autoLinks: ReadonlyMap<string, string>
  onLinkAgent: ((task: TaskRecord, sessionId: string) => Promise<void>) | null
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
  key: TaskBoardColumn
  title: string
  /** The statuses shown in the lane: its own, and those of the hidden columns it takes. */
  statuses: TaskStatus[]
  /** The status a drop (and Add task) writes. */
  destination: TaskStatus
}

/** The statuses of each column of the board by status, and the status a drop writes. */
const COLUMN_STATUSES: Record<
  TaskBoardColumn,
  { statuses: TaskStatus[]; destination: TaskStatus }
> = {
  columnTodo: { statuses: ["backlog", "planned"], destination: "planned" },
  columnInProgress: { statuses: ["wip"], destination: "wip" },
  columnReview: { statuses: ["review"], destination: "review" },
  columnDone: { statuses: ["done"], destination: "done" },
}

/**
 * The lanes of the board by status for the shown columns. A hidden column's
 * tasks show in the shown column before it; Todo, which has none before it,
 * goes to the first shown column. A list with no column shows them all.
 */
export function boardLanes(fields: readonly TaskDisplayField[]): KanbanLane[] {
  const shown = TASK_BOARD_COLUMNS.filter((column) => fields.includes(column))
  const columns = shown.length > 0 ? shown : [...TASK_BOARD_COLUMNS]
  const lanes = columns.map((column) => ({
    key: column,
    title: TASK_DISPLAY_FIELD_LABELS[column],
    statuses: [...COLUMN_STATUSES[column].statuses],
    destination: COLUMN_STATUSES[column].destination,
  }))
  // Statuses of hidden columns before the first shown one (Todo hidden).
  const before: TaskStatus[] = []
  let lane: KanbanLane | undefined
  for (const column of TASK_BOARD_COLUMNS) {
    const own = lanes.find((candidate) => candidate.key === column)
    if (own) {
      own.statuses.push(...before.splice(0))
      lane = own
    } else if (lane) lane.statuses.push(...COLUMN_STATUSES[column].statuses)
    else before.push(...COLUMN_STATUSES[column].statuses)
  }
  return lanes
}

/** The Add task target of a section of one source, or null when it cannot be written. */
function addTargetIn(
  source: TaskSource | undefined,
  status: TaskStatus,
  headingKey: string | null,
): AddTarget {
  return source && (source.state === "ready" || source.state === "missing")
    ? { projectId: source.projectId, relPath: source.relPath ?? "TODO.md", status, headingKey }
    : null
}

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

/** Share a single notice for actions on the board, list and their menus. */
export function TasksWorkspace(props: TasksWorkspaceProps) {
  const { report, notice } = useTaskFailure("tasks-workspace-error")
  return (
    <ReportTaskFailure.Provider value={report}>
      {notice}
      <TaskBoardAndList {...props} />
    </ReportTaskFailure.Provider>
  )
}

function TaskBoardAndList({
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
  onOpenInPanel,
  onNewTask,
  onMove,
  onRun,
  taskSessions,
  pullRequests,
  onAgent,
  onAutonomous,
  onShowSession,
  onReview,
  toolbarStart,
  toolbarEnd,
  sourcePrompts,
  displayFields,
  onDisplayFieldsChange,
  displaySaving,
  swimlanes,
  onSwimlanesChange,
  splitByState,
  onSplitByStateChange,
  runningAgents,
  autoLinks,
  onLinkAgent,
}: TasksWorkspaceProps) {
  const [linkTaskAgent] = useLinkTaskAgent()
  const reportTaskActionFailure = useContext(ReportTaskFailure)
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const [view, setView] = useState<ViewMode>("board")
  const [listMode, setListMode] = useState<ListMode>("plain")
  const [boardMode, setBoardMode] = useState<BoardMode>("headings")
  const [query, setQuery] = useState("")
  const searchRef = useRef<HTMLInputElement>(null)
  const shortcut = getBinding("quick-open")
    .replace("Mod", /Mac/.test(navigator.platform) ? "cmd" : "ctrl")
    .toLowerCase()
  useEffect(() => {
    function findTasks(event: KeyboardEvent) {
      if (event.defaultPrevented || !eventMatchesShortcut(event, "quick-open") || overlayIsOpen())
        return
      event.preventDefault()
      searchRef.current?.focus()
      searchRef.current?.select()
    }
    window.addEventListener("keydown", findTasks)
    return () => window.removeEventListener("keydown", findTasks)
  }, [])
  const [status, setStatus] = useState("")
  const [priority, setPriority] = useState("")
  const [owner, setOwner] = useState("")
  const [label, setLabel] = useState("")
  const [showDone, setShowDone] = useState(false)
  const [running, setRunning] = useState<TaskRecord | null>(null)
  const [draggedKey, setDraggedKey] = useState<string | null>(null)
  const [dropHint, setDropHint] = useState<{ key: string; position: DropPosition } | null>(null)
  const [dragMoved, setDragMoved] = useState(false)
  const [headingSelections, setHeadingSelections] = useState<Record<string, string[]>>({})

  const shownSources = sources.filter((source) => !projectId || source.projectId === projectId)
  const writableSources = sources.filter(
    (source) => source.state === "ready" || source.state === "missing",
  )
  const addTask: AddTask = async (target, status, title) => {
    if (!target) {
      onNewTask(status)
      return
    }
    await onCreate(
      target.projectId,
      target.relPath,
      {
        title,
        details: "",
        status: target.status,
        priority: null,
        labels: [],
        owner: null,
        rq: null,
      },
      target.headingKey,
    )
  }
  const chosenSource = projectId
    ? sources.find((source) => source.projectId === projectId)
    : undefined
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
  const lanes = boardLanes(displayFields)
  // Swimlanes are possible with All projects and the board by status.
  const swimlaneMenu: SwimlaneMenu | null =
    !projectId && view === "board" && boardMode === "status"
      ? { value: swimlanes, projects: projectsOf(sources), onChange: onSwimlanesChange }
      : null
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
        ? alreadyInStatusLane(lanes, dragged.status, target)
        : dragged.boardHeadingKey === target.headingKey
    if (parent && ownColumn) drag.move({ kind: "place", anchor: parent, position: "after" })
    else if (!alreadyInStatusLane(lanes, dragged.status, target)) drag.move(target)
    else endDrag()
  }

  /**
   * A drop on a part of a heading column split by state (`headingKey` null is
   * the Ungrouped column). In the task's own column the status changes; in
   * another heading's column the task also moves under that heading. A
   * sub-task dropped on its own part leaves its parent, as on today's board.
   */
  const dropOnPart = (event: DragEvent, headingKey: string | null, part: KanbanLane) => {
    event.preventDefault()
    if (!dragged) return endDrag()
    const samePart = part.statuses.includes(dragged.status)
    if (dragged.boardHeadingKey === headingKey) {
      const parent = dragged.parentKey ? taskIndex.get(dragged.parentKey) : undefined
      if (!samePart) drag.move({ kind: "status", status: part.destination })
      else if (parent) drag.move({ kind: "place", anchor: parent, position: "after" })
      else endDrag()
    } else if (headingKey === null) endDrag()
    else if (samePart) drag.move({ kind: "heading", headingKey })
    else drag.move({ kind: "heading", headingKey, status: part.destination })
  }

  return (
    <PriorityFormatContext.Provider value={priorityFormat}>
      <TaskIndexContext.Provider value={taskIndex}>
        <DragContext.Provider value={drag}>
          <DisplayContext.Provider value={{ fields: new Set(displayFields), now: Date.now() }}>
            <AddTaskContext.Provider value={addTask}>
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
                  runningAgents,
                  autoLinks,
                  onLinkAgent: linkTaskAgent ? onLinkAgent : null,
                }}
              >
                <section
                  aria-label={t("Tasks")}
                  className="@container/tasks flex min-h-0 flex-1 flex-col"
                  data-testid="tasks-workspace"
                  onDragOver={() => {
                    if (dragged && !dragMoved) setDragMoved(true)
                  }}
                >
                  <div className="relative flex shrink-0 items-center gap-1.5 border-border border-b px-2 py-1.5 @max-[500px]/tasks:gap-1 @max-[500px]/tasks:px-1">
                    {toolbarStart ? (
                      <div className="min-w-0 basis-32 @max-[400px]/tasks:basis-40">
                        {toolbarStart}
                      </div>
                    ) : null}
                    <div className="relative min-w-0 max-w-52 flex-[1_1_180px]">
                      <Search
                        aria-hidden
                        className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground @max-[570px]/tasks:hidden"
                      />
                      <Input
                        ref={searchRef}
                        data-testid="tasks-search"
                        aria-label={t("Search tasks")}
                        title={t(
                          "Search task titles, details, projects, headings, owners, and labels",
                        )}
                        data-feature-help={t(
                          "Search task titles, details, projects, headings, owners, and labels",
                        )}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={
                          shortcut ? `${t("Search tasks")} (${shortcut})` : t("Search tasks")
                        }
                        className="h-7 text-ellipsis px-1.5 pl-7 text-xs @max-[570px]/tasks:pl-1.5"
                      />
                    </div>
                    <div className="relative flex shrink-0 @max-[540px]/tasks:[&>select]:w-7">
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-0 hidden place-items-center rounded-md border border-border bg-background @max-[540px]/tasks:grid"
                      >
                        {status ? (
                          <StatusIcon status={status as TaskStatus} />
                        ) : (
                          <ListFilter className="size-3.5" />
                        )}
                      </span>
                      <FilterSelect
                        label={t("All statuses")}
                        description={
                          status
                            ? t(STATUS_LABEL[status as TaskStatus])
                            : t("Filter tasks by status")
                        }
                        value={status}
                        values={STATUS_ORDER}
                        render={(value) => t(STATUS_LABEL[value as TaskStatus])}
                        onChange={setStatus}
                      />
                    </div>
                    <div
                      data-testid="tasks-toolbar-controls"
                      className="ml-auto flex shrink-0 items-center gap-1.5"
                    >
                      <DisplayMenu
                        filtered={Boolean(priority || label || owner)}
                        filters={
                          <>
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
                              className="h-7 justify-start gap-1.5 px-1.5 text-foreground"
                            >
                              {showDone ? <EyeOff /> : <Eye />}
                              {t(showDone ? "Hide done" : "Show done")}
                            </Button>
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
                          </>
                        }
                        columns={view === "board" && boardMode === "status"}
                        swimlanes={swimlaneMenu}
                        splitByState={
                          view === "board" && boardMode === "headings"
                            ? { value: splitByState, onChange: onSplitByStateChange }
                            : null
                        }
                        shown={displayFields}
                        allProjects={!projectId}
                        saving={displaySaving}
                        onChange={onDisplayFieldsChange}
                        groupBy={
                          <fieldset
                            aria-label={t("Grouping")}
                            data-testid="tasks-group-toggle"
                            className="flex rounded-md border border-border bg-muted/30 p-0.5"
                          >
                            {view === "list" ? (
                              <>
                                <GroupButton
                                  active={listMode === "plain"}
                                  label={t("No grouping")}
                                  text={t("None")}
                                  description={t("Show all tasks in one flat list")}
                                  onClick={() => setListMode("plain")}
                                />
                                <GroupButton
                                  active={listMode === "headings"}
                                  label={t("Group by headings")}
                                  text={t("Headings")}
                                  description={t("Organize tasks using the TODO Markdown headings")}
                                  onClick={() => setListMode("headings")}
                                />
                              </>
                            ) : (
                              <>
                                <GroupButton
                                  active={boardMode === "headings"}
                                  label={t("Group by headings")}
                                  text={t("Headings")}
                                  description={t("Organize tasks using the TODO Markdown headings")}
                                  onClick={() => setBoardMode("headings")}
                                />
                                <GroupButton
                                  active={boardMode === "status"}
                                  label={t("Group by Kanban")}
                                  text={t("Status")}
                                  description={t("Organize tasks into Todo, In Progress, and Done")}
                                  onClick={() => setBoardMode("status")}
                                />
                              </>
                            )}
                          </fieldset>
                        }
                      />
                      <fieldset
                        aria-label={t("View")}
                        data-testid="tasks-view-toggle"
                        className="flex min-w-0 rounded-md border border-border bg-muted/30 p-0.5"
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
                      aria-label={t("New task")}
                      title={t("New task")}
                      className="h-7 gap-1 px-2"
                      disabled={writableSources.length === 0 || busy}
                      data-feature-help={t("Create a task in a project's TODO Markdown")}
                      onClick={() => onNewTask("planned")}
                    >
                      <Plus className="size-3.5" />
                      <span className="@max-[540px]/tasks:hidden">{t("New")}</span>
                    </Button>
                    {toolbarEnd ? <div className="flex shrink-0">{toolbarEnd}</div> : null}
                  </div>

                  {error ? (
                    <WindowNotice
                      role="alert"
                      testId="tasks-load-error"
                      message={translateKnownError(language, error)}
                    />
                  ) : null}
                  <div className="max-h-[40%] overflow-y-auto">
                    {sourcePrompts}
                    <SourceNotices sources={shownSources} />
                  </div>

                  <section
                    aria-label={view === "list" ? t("List view") : t("Kanban view")}
                    className="min-h-0 flex-1 overflow-auto"
                    onContextMenu={(event) => {
                      const target = event.target
                      if (!(target instanceof Element) || !event.currentTarget.contains(target))
                        return
                      const key = target.closest<HTMLElement>("[data-task-key]")?.dataset.taskKey
                      const task = key && taskIndex.get(key)
                      if (task) {
                        event.preventDefault()
                        onOpenInPanel(task)
                      } else if (
                        !busy &&
                        writableSources.length &&
                        !target.closest(
                          "button, input, textarea, select, a, [role=button], [contenteditable]",
                        )
                      ) {
                        event.preventDefault()
                        onNewTask("planned")
                      }
                    }}
                  >
                    {filtered.length === 0 && view === "list" ? (
                      <div
                        data-testid="tasks-empty"
                        className="grid h-full place-items-center p-8 text-center"
                      >
                        <div>
                          <p className="font-medium text-sm">{t("No tasks found")}</p>
                          <p className="mt-1 text-muted-foreground text-xs">
                            {t("Use dashes or checkboxes in your project's TODO Markdown.")}
                          </p>
                        </div>
                      </div>
                    ) : view === "list" && listMode === "plain" ? (
                      <TaskList
                        tasks={filtered}
                        addTarget={addTargetIn(chosenSource, "planned", null)}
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
                    ) : swimlaneMenu && swimlanes.on ? (
                      <SwimlaneBoard
                        lanes={lanes}
                        tasks={filtered}
                        sources={sources}
                        swimlanes={swimlanes}
                        saving={displaySaving}
                        onSwimlanesChange={onSwimlanesChange}
                        onDrop={dropOn}
                        onEdit={onOpen}
                      />
                    ) : boardMode === "status" ? (
                      <StatusBoard
                        lanes={lanes}
                        tasks={filtered}
                        onDrop={dropOn}
                        onEdit={onOpen}
                        targetFor={(status) => addTargetIn(chosenSource, status, null)}
                      />
                    ) : (
                      <HeadingBoard
                        tasks={filtered}
                        sources={shownSources}
                        showProjectHeadings={!projectId}
                        split={splitByState}
                        selections={headingSelections}
                        onSelectionChange={(selectedProjectId, keys) =>
                          setHeadingSelections((current) => ({
                            ...current,
                            [selectedProjectId]: keys,
                          }))
                        }
                        onDrop={dropOn}
                        onDropOnPart={dropOnPart}
                        onEdit={onOpen}
                      />
                    )}
                  </section>

                  {running ? (
                    <RunTaskDialog
                      task={running}
                      agents={agents}
                      defaultAgentId={defaultAgentId}
                      busy={busy}
                      onClose={() => setRunning(null)}
                      onRun={async (agentId, prompt, place, choice) => {
                        await onRun(running, agentId, prompt, place, choice)
                        setRunning(null)
                      }}
                    />
                  ) : null}
                </section>
              </CardAgentContext.Provider>
            </AddTaskContext.Provider>
          </DisplayContext.Provider>
        </DragContext.Provider>
      </TaskIndexContext.Provider>
    </PriorityFormatContext.Provider>
  )
}

function TaskList({
  tasks,
  addTarget,
  onEdit,
  onRun,
  onToggle,
}: {
  tasks: TaskRecord[]
  addTarget: AddTarget
  onEdit: (task: TaskRecord) => void
  onRun: (task: TaskRecord) => void
  onToggle: (task: TaskRecord) => void
}) {
  return (
    <div data-testid="tasks-list">
      <TaskRows tasks={doneLast(tasks)} onEdit={onEdit} onRun={onRun} onToggle={onToggle} />
      <ListEndZone id="list" tasks={tasks} headingKey={null} />
      <AddTaskRow target={addTarget} />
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
    <div data-testid="tasks-heading-list" className="flex flex-col gap-2.5 px-4 py-3">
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
            className="flex flex-col gap-2.5"
          >
            {showProjectHeadings ? (
              <h2 className="pt-1 font-medium text-panel-title text-xs uppercase tracking-wide">
                {source.projectName}
              </h2>
            ) : null}
            {groups.map((group) => {
              const open = group.tasks.filter((task) => task.status !== "done").length
              return (
                <section key={group.key} data-testid="task-list-group" className="flex flex-col">
                  <div className="flex h-8 items-center gap-2 rounded-md bg-muted/60 px-2.5 font-semibold text-foreground/80 text-xs">
                    <h3 data-testid="task-list-heading" className="min-w-0 truncate">
                      {group.title}
                    </h3>
                    <span className="font-normal text-muted-foreground">
                      {open} {t("open")}
                    </span>
                  </div>
                  <TaskRows
                    tasks={doneLast(group.tasks)}
                    onEdit={onEdit}
                    onRun={onRun}
                    onToggle={onToggle}
                  />
                  <ListEndZone
                    id={`${source.projectId}:${group.key}`}
                    tasks={group.tasks}
                    headingKey={group.key === "ungrouped" ? null : group.key}
                  />
                  {group.key === "ungrouped" && source.headings.length > 0 ? null : (
                    // Ungrouped tasks sit before the first heading; the end of the file is under the last one.
                    <AddTaskRow
                      target={addTargetIn(
                        source,
                        "planned",
                        group.key === "ungrouped" ? null : group.key,
                      )}
                    />
                  )}
                </section>
              )
            })}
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
  const { fields } = useDisplay()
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
    const done = task.status === "done"
    return (
      <WorkedOn key={task.key} task={task}>
        {(workedOn, bar) => (
          <article
            data-testid="task-row"
            data-task-key={task.key}
            data-sub-task={attached}
            data-done={done}
            data-worked-on={workedOn ?? undefined}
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
              "group relative flex h-9 min-w-0 items-center gap-2.5 border-border/60 border-b pr-2 pl-3.5 text-sm hover:bg-muted/30",
              attached && "pl-10",
              workedOn && "bg-blue-500/[0.06] dark:bg-blue-400/[0.08]",
              hint === "before" && "shadow-[inset_0_2px_0_var(--color-primary)]",
              hint === "after" && "shadow-[inset_0_-2px_0_var(--color-primary)]",
              hint === "child" && "bg-primary/10",
              drag.dragged?.key === task.key && "opacity-50",
            )}
          >
            {bar}
            {hasShownSubTasks ? (
              <span
                aria-hidden
                className="absolute top-7 bottom-0 left-6 border-muted-foreground/40 border-l"
              />
            ) : null}
            {attached ? <TreeLine last={lastSubTask} /> : null}
            {fields.has("priority") ? (
              <span className="flex w-3.5 shrink-0 justify-center">
                <PriorityMark task={task} />
              </span>
            ) : null}
            {fields.has("id") ? (
              <span
                title={task.id ?? undefined}
                className="w-16 shrink-0 truncate font-mono text-[11px] text-muted-foreground"
              >
                {task.id ?? ""}
              </span>
            ) : null}
            {fields.has("status") ? (
              <button
                type="button"
                aria-label={t(done ? "Mark planned" : "Mark done")}
                data-feature-help={t("Update the task status in the project's TODO Markdown")}
                onClick={() => onToggle(task)}
                className="flex size-5 shrink-0 items-center justify-center rounded hover:bg-accent"
              >
                <StatusIcon status={task.status} />
              </button>
            ) : null}
            <button
              type="button"
              data-feature-label={task.title}
              data-feature-help={t("Open this task's TODO view")}
              onClick={() => onEdit(task)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <span className="truncate text-foreground">{task.title}</span>
              {task.parentKey !== null && !attached ? <ParentLabel task={task} /> : null}
            </button>
            <TaskBadges task={task} />
            <span className="ml-auto flex shrink-0 items-center gap-3 text-muted-foreground text-xs">
              <RowFields task={task} />
            </span>
            {fields.has("issue") ? (
              <LinkIssueButton
                task={task}
                className="rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100"
              />
            ) : null}
            <button
              type="button"
              aria-label={`${t("Run agent for")} ${task.title}`}
              data-feature-help={t(
                "Start an agent with this task's Markdown context as the prompt",
              )}
              onClick={() => onRun(task)}
              className="rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus:opacity-100 group-hover:opacity-100"
            >
              <Bot className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label={`${t("Open")} ${task.title}`}
              data-feature-help={t("Open this task's TODO view")}
              onClick={() => onEdit(task)}
              className="rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus:opacity-100 group-hover:opacity-100"
            >
              <PanelRight className="size-3.5" />
            </button>
          </article>
        )}
      </WorkedOn>
    )
  })
}

/** The right side of a list row: sub-tasks, owner, resources, links, labels, pull request, agent and time. */
function RowFields({ task }: { task: TaskRecord }) {
  const { fields, now } = useDisplay()
  return (
    <>
      <SubTaskCount task={task} pill={false} />
      {fields.has("owner") && task.owner ? <span className="truncate">@{task.owner}</span> : null}
      <ResourceCount task={task} pill={false} />
      <LinkCount task={task} pill={false} />
      {fields.has("labels")
        ? task.labels.map((label) => <LabelPill key={label} label={label} />)
        : null}
      <PullRequestLink task={task} pill={false} />
      <AgentAvatar task={task} className="" />
      {fields.has("updated") && task.updatedAt != null ? (
        <span data-testid="task-updated" className="w-7 text-right tabular-nums">
          {shortAge(task.updatedAt, now)}
        </span>
      ) : null}
    </>
  )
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

/** A drop on the status lane the task already shows in changes nothing. */
function alreadyInStatusLane(
  lanes: KanbanLane[],
  sourceStatus: TaskStatus,
  target: { kind: "status"; status: TaskStatus } | { kind: "heading"; headingKey: string },
): boolean {
  if (target.kind !== "status") return false
  const lane = lanes.find((candidate) => candidate.destination === target.status)
  return lane ? lane.statuses.includes(sourceStatus) : sourceStatus === target.status
}

function StatusBoard({
  lanes,
  tasks,
  onDrop,
  onEdit,
  targetFor,
}: BoardProps & { lanes: KanbanLane[]; targetFor: (status: TaskStatus) => AddTarget }) {
  const t = useTranslate()
  return (
    <div className="p-4" data-testid="tasks-status-board">
      <AdaptiveBoardGrid>
        {lanes.map((lane) => (
          <BoardColumn
            key={lane.key}
            title={t(lane.title)}
            icon={<StatusIcon status={lane.destination} />}
            tasks={tasks.filter((task) => lane.statuses.includes(task.status))}
            // A new task is never waiting for review or done.
            addStatus={addable(lane.destination) ? lane.destination : null}
            addTarget={addable(lane.destination) ? targetFor(lane.destination) : null}
            onDrop={(event) => onDrop(event, { kind: "status", status: lane.destination })}
            onEdit={onEdit}
          />
        ))}
      </AdaptiveBoardGrid>
    </div>
  )
}

/** Every listed project once, in listing order. */
function projectsOf(sources: TaskSource[]): { id: string; name: string }[] {
  const projects = new Map<string, string>()
  for (const source of sources)
    if (!projects.has(source.projectId)) projects.set(source.projectId, source.projectName)
  return [...projects].map(([id, name]) => ({ id, name }))
}

/** The projects that get a swimlane: by the Display choice, less the hidden ones. */
export function swimlaneProjects(
  sources: TaskSource[],
  tasks: TaskRecord[],
  swimlanes: TaskSwimlanes,
): { id: string; name: string }[] {
  const withTasks = new Set(tasks.map((task) => task.projectId))
  return projectsOf(sources).filter(
    (project) =>
      !swimlanes.hidden.includes(project.id) &&
      (swimlanes.projects === "all" ||
        (swimlanes.projects === "withTasks" && withTasks.has(project.id)) ||
        (swimlanes.projects === "chosen" && swimlanes.chosen.includes(project.id))),
  )
}

/**
 * The grid columns of the swimlane board, one per status column, shared by the
 * column headers and every lane so they line up. Columns narrow to fit the
 * board; below 9rem each the board scrolls sideways.
 */
function swimlaneGrid(columns: number): { gridTemplateColumns: string } {
  return { gridTemplateColumns: `repeat(${columns}, minmax(9rem, 16.25rem))` }
}

/**
 * The board by status with a swimlane (row) per project. The column headers
 * stay at the top while the lanes scroll. A card can be dropped only in its
 * own lane; a lane's Add task writes to that project's TODO file.
 */
function SwimlaneBoard({
  lanes,
  tasks,
  sources,
  swimlanes,
  saving,
  onSwimlanesChange,
  onDrop,
  onEdit,
}: BoardProps & {
  lanes: KanbanLane[]
  sources: TaskSource[]
  swimlanes: TaskSwimlanes
  saving: boolean
  onSwimlanesChange: (swimlanes: TaskSwimlanes) => void
}) {
  const t = useTranslate()
  const drag = useDrag()
  const projects = swimlaneProjects(sources, tasks, swimlanes)
  const grid = swimlaneGrid(lanes.length)
  // The column headers count the tasks of the shown lanes.
  const laneIds = new Set(projects.map((project) => project.id))
  const laneTasks = tasks.filter((task) => laneIds.has(task.projectId))
  return (
    <div className="px-4 pb-4" data-testid="tasks-status-board">
      <div
        data-testid="swimlane-column-headers"
        className="sticky top-0 z-10 grid gap-3 bg-background pt-4 pb-2"
        style={grid}
      >
        {lanes.map((lane) => (
          <div key={lane.key} className="flex h-7 min-w-0 items-center gap-1.5 px-3.5">
            <StatusIcon status={lane.destination} />
            <h3 className="min-w-0 truncate font-semibold text-foreground/80 text-xs">
              {t(lane.title)}
            </h3>
            <span className="shrink-0 text-muted-foreground text-xs">
              {laneTasks.filter((task) => lane.statuses.includes(task.status)).length}
            </span>
          </div>
        ))}
      </div>
      {projects.length === 0 ? (
        <p className="py-6 text-muted-foreground text-sm">{t("No lanes to show")}</p>
      ) : null}
      <div className="flex flex-col gap-3">
        {projects.map((project) => {
          const own = tasks.filter((task) => task.projectId === project.id)
          const open = own.filter((task) => task.status !== "done").length
          const folded = swimlanes.folded.includes(project.id)
          const source = sources.find((candidate) => candidate.projectId === project.id)
          const refuses = drag.dragged !== null && drag.dragged.projectId !== project.id
          return (
            <section
              key={project.id}
              aria-label={t("{project} lane").replace("{project}", project.name)}
              data-testid="task-swimlane"
              data-project-id={project.id}
              className="flex flex-col gap-2"
            >
              <header className="flex min-w-0 items-center gap-1 border-border border-b pb-1">
                <button
                  type="button"
                  aria-expanded={!folded}
                  disabled={saving}
                  data-feature-help={t("Fold or unfold this project's lane")}
                  onClick={() =>
                    onSwimlanesChange({
                      ...swimlanes,
                      folded: folded
                        ? swimlanes.folded.filter((id) => id !== project.id)
                        : [...swimlanes.folded, project.id],
                    })
                  }
                  className="flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-muted"
                >
                  {folded ? (
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate font-semibold text-sm">{project.name}</span>
                  <span
                    data-testid="swimlane-open-count"
                    className="shrink-0 text-muted-foreground text-xs"
                  >
                    {own.length === 0
                      ? t("No tasks")
                      : t("{count} open").replace("{count}", String(open))}
                  </span>
                </button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0 text-muted-foreground"
                  disabled={saving}
                  aria-label={t("Hide {project} lane").replace("{project}", project.name)}
                  data-feature-help={t("Hide this lane; Display shows it again")}
                  onClick={() =>
                    onSwimlanesChange({ ...swimlanes, hidden: [...swimlanes.hidden, project.id] })
                  }
                >
                  <EyeOff className="size-3.5" />
                </Button>
              </header>
              {folded ? null : (
                <div className="grid gap-3" style={grid}>
                  {lanes.map((lane) => {
                    // A new task is never waiting for review or done; a project
                    // without a writable TODO file has no Add task.
                    const target = addable(lane.destination)
                      ? addTargetIn(source, lane.destination, null)
                      : null
                    return (
                      <BoardColumn
                        key={lane.key}
                        bare
                        title={`${project.name} ${t(lane.title)}`}
                        icon={null}
                        tasks={own.filter((task) => lane.statuses.includes(task.status))}
                        addStatus={target ? lane.destination : null}
                        addTarget={target}
                        refusesDrop={refuses}
                        onDrop={(event) => {
                          if (refuses) {
                            event.preventDefault()
                            drag.end()
                          } else onDrop(event, { kind: "status", status: lane.destination })
                        }}
                        onEdit={onEdit}
                      />
                    )
                  })}
                </div>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}

function addable(status: TaskStatus): boolean {
  return status !== "done" && status !== "review"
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

/** The parts of a heading column split by state: To do, In progress (with review) and Done. */
const SPLIT_PARTS = boardLanes(["columnTodo", "columnInProgress", "columnDone"])

function HeadingBoard({
  tasks,
  sources,
  showProjectHeadings,
  split,
  selections,
  onSelectionChange,
  onDrop,
  onDropOnPart,
  onEdit,
}: BoardProps & {
  sources: TaskSource[]
  /** Name each project above its board; off when the toolbar already names the only one. */
  showProjectHeadings: boolean
  /** Split by state: each heading column shows To do, In progress and Done parts. */
  split: boolean
  selections: Record<string, string[]>
  onSelectionChange: (projectId: string, keys: string[]) => void
  onDropOnPart: (event: DragEvent, headingKey: string | null, part: KanbanLane) => void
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
              <div
                className={cn(
                  "mb-2 flex items-center gap-2",
                  showProjectHeadings ? "justify-between" : "justify-end",
                )}
              >
                {showProjectHeadings ? (
                  <h2 className="min-w-0 truncate font-medium text-panel-title text-xs uppercase tracking-wide">
                    {source.projectName}
                  </h2>
                ) : null}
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
              {split ? (
                <div className="flex w-max gap-3" data-testid="tasks-split-columns">
                  {columns
                    .filter((column) => visibleKeys.includes(column.visibilityKey))
                    .map((column) => (
                      <SplitHeadingColumn
                        key={column.key}
                        title={column.title}
                        headingKey={column.key === "ungrouped" ? null : column.key}
                        tasks={column.tasks}
                        // As today: an Ungrouped column of a file with headings has no Add task.
                        addTargetFor={(status) =>
                          column.key === "ungrouped" && source.headings.length > 0
                            ? null
                            : addTargetIn(
                                source,
                                status,
                                column.key === "ungrouped" ? null : column.key,
                              )
                        }
                        refusesDrop={
                          drag.dragged !== null && drag.dragged.projectId !== source.projectId
                        }
                        onHide={() =>
                          onSelectionChange(
                            source.projectId,
                            visibleKeys.filter((key) => key !== column.visibilityKey),
                          )
                        }
                        onDropOnPart={onDropOnPart}
                        onEdit={onEdit}
                      />
                    ))}
                </div>
              ) : (
                <AdaptiveBoardGrid>
                  {columns
                    .filter((column) => visibleKeys.includes(column.visibilityKey))
                    .map((column) => (
                      <BoardColumn
                        key={column.key}
                        title={column.title}
                        icon={null}
                        tasks={column.tasks}
                        addStatus={
                          column.key === "ungrouped" && source.headings.length > 0
                            ? null
                            : "planned"
                        }
                        addTarget={addTargetIn(
                          source,
                          "planned",
                          column.key === "ungrouped" ? null : column.key,
                        )}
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
              )}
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

/**
 * A heading column split by state: the heading and its task count on top,
 * then a To do, an In progress and a Done part side by side. A drop on a part
 * sets that part's status (and the heading, from another column). Add task in
 * To do writes a `[ ]` task under the heading, in In progress a `[~]` task;
 * Done has none, as on the board by status.
 */
function SplitHeadingColumn({
  title,
  headingKey,
  tasks,
  addTargetFor,
  refusesDrop,
  onHide,
  onDropOnPart,
  onEdit,
}: {
  title: string
  /** The column's heading, or null for the Ungrouped column. */
  headingKey: string | null
  tasks: TaskRecord[]
  /** Where Add task in the part with this status writes, or null for none. */
  addTargetFor: (status: TaskStatus) => AddTarget
  /** A card of another project is dragged: a drop here is refused. */
  refusesDrop: boolean
  onHide: () => void
  onDropOnPart: (event: DragEvent, headingKey: string | null, part: KanbanLane) => void
  onEdit: (task: TaskRecord) => void
}) {
  const t = useTranslate()
  const drag = useDrag()
  return (
    <section
      aria-label={title}
      data-testid="split-heading-column"
      className="flex w-[39rem] shrink-0 flex-col gap-2 rounded-xl border border-border/60 p-2"
    >
      <header className="flex h-7 min-w-0 items-center gap-1.5 px-1.5">
        <h3 className="min-w-0 truncate font-semibold text-foreground/80 text-xs" title={title}>
          {`${title} (${tasks.length})`}
        </h3>
        <Button
          variant="ghost"
          size="icon"
          className="ml-auto size-6 shrink-0 text-muted-foreground"
          aria-label={`${t("Hide")} ${title} ${t("column")}`}
          data-feature-help={t("Hide this heading column without changing the TODO Markdown")}
          onClick={onHide}
        >
          <Eye className="size-3.5" />
        </Button>
      </header>
      <div className="grid grid-cols-3 gap-2">
        {SPLIT_PARTS.map((part) => {
          // A new task is never done; a column that can't be written has no Add task.
          const target = addable(part.destination) ? addTargetFor(part.destination) : null
          return (
            <BoardColumn
              key={part.key}
              title={t(part.title)}
              icon={<StatusIcon status={part.destination} />}
              tasks={tasks.filter((task) => part.statuses.includes(task.status))}
              addStatus={target ? part.destination : null}
              addTarget={target}
              refusesDrop={refusesDrop}
              onDrop={(event) => {
                if (refusesDrop) {
                  event.preventDefault()
                  drag.end()
                } else onDropOnPart(event, headingKey, part)
              }}
              onEdit={onEdit}
            />
          )
        })}
      </div>
    </section>
  )
}

interface BoardProps {
  tasks: TaskRecord[]
  onDrop: (event: DragEvent, target: Exclude<TaskMoveTarget, { kind: "place" }>) => void
  onEdit: (task: TaskRecord) => void
}

/**
 * One column of a board. It is as tall as the tallest column next to it and takes a drop
 * anywhere, while its background ends a little below its last card or Add task.
 */
function BoardColumn({
  title,
  icon,
  tasks,
  addStatus,
  addTarget,
  onHide,
  bare,
  refusesDrop,
  onDrop,
  onEdit,
}: {
  title: string
  icon: ReactNode
  tasks: TaskRecord[]
  /** The status Add task writes, or null for a column without Add task (Done). */
  addStatus: TaskStatus | null
  addTarget: AddTarget
  onHide?: () => void
  /** A swimlane's column: no header of its own (the board shows the column headers once). */
  bare?: boolean
  /** A drop here is refused (a card of another project's swimlane is dragged). */
  refusesDrop?: boolean
  onDrop: (event: DragEvent) => void
  onEdit: (task: TaskRecord) => void
}) {
  const reportTaskActionFailure = useContext(ReportTaskFailure)
  const t = useTranslate()
  const add = useContext(AddTaskContext)
  if (!add) throw new Error("A board column needs the add action")
  const [adding, setAdding] = useState(false)
  return (
    <fieldset
      aria-label={title}
      data-testid="board-column"
      className={cn("min-w-0", bare ? "min-h-16" : "min-h-40")}
      onDragOver={(event) => {
        if (!refusesDrop) event.preventDefault()
      }}
      onDrop={onDrop}
    >
      <div
        data-testid="board-column-background"
        className={cn(
          "flex flex-col gap-2 rounded-xl bg-muted/50 p-2",
          // An empty column without Add task is as tall as one with only Add task.
          bare ? "min-h-14" : "min-h-23",
        )}
      >
        {bare ? null : (
          <header className="flex h-7 min-w-0 items-center gap-1.5 px-1.5">
            {icon}
            <h3 className="min-w-0 truncate font-semibold text-foreground/80 text-xs" title={title}>
              {title}
            </h3>
            <span className="shrink-0 text-muted-foreground text-xs">{tasks.length}</span>
            <span className="ml-auto flex shrink-0 items-center">
              {onHide ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0 text-muted-foreground"
                  aria-label={`${t("Hide")} ${title} ${t("column")}`}
                  data-feature-help={t(
                    "Hide this heading column without changing the TODO Markdown",
                  )}
                  onClick={onHide}
                >
                  <Eye className="size-3.5" />
                </Button>
              ) : null}
              {addStatus ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0 text-muted-foreground"
                  aria-label={`${t("Add task to")} ${title}`}
                  data-feature-help={t("Add a task to this column of the TODO Markdown")}
                  onClick={() => {
                    if (addTarget) setAdding(true)
                    else void add(null, addStatus, "").catch(reportTaskActionFailure)
                  }}
                >
                  <Plus className="size-3.5" />
                </Button>
              ) : null}
            </span>
          </header>
        )}
        <BoardCards tasks={doneLast(tasks)} onEdit={onEdit} />
        {addStatus ? (
          <AddTaskField
            variant="card"
            target={addTarget}
            status={addStatus}
            editing={adding}
            onEditingChange={setAdding}
          />
        ) : null}
      </div>
    </fieldset>
  )
}

/** An "Add task" row at the end of a list section. */
function AddTaskRow({ target }: { target: AddTarget }) {
  const [adding, setAdding] = useState(false)
  return (
    <AddTaskField
      variant="row"
      target={target}
      status="planned"
      editing={adding}
      onEditingChange={setAdding}
    />
  )
}

/**
 * "Add task": a dashed ghost card under a column's cards, or a row at the end
 * of a list section. Clicked, it becomes a title field; Enter writes the task
 * to the target, Escape closes it. Without a target (several projects shown)
 * it opens the New task panel instead.
 */
function AddTaskField({
  variant,
  target,
  status,
  editing,
  onEditingChange,
}: {
  variant: "card" | "row"
  target: AddTarget
  status: TaskStatus
  editing: boolean
  onEditingChange: (editing: boolean) => void
}) {
  const reportTaskActionFailure = useContext(ReportTaskFailure)
  const t = useTranslate()
  const add = useContext(AddTaskContext)
  if (!add) throw new Error("Add task needs the add action")
  const [title, setTitle] = useState("")
  const [saving, setSaving] = useState(false)
  const shape =
    variant === "card"
      ? "h-10 rounded-[10px] border border-dashed border-border px-3.5"
      : "h-8 border-border/60 border-b pl-9"
  const open = () => {
    if (target) onEditingChange(true)
    else void add(null, status, "").catch(reportTaskActionFailure)
  }
  const close = () => {
    setTitle("")
    onEditingChange(false)
  }
  const submit = async () => {
    const value = title.trim()
    if (!value || saving) return
    setSaving(true)
    try {
      await add(target, status, value)
      close()
    } finally {
      setSaving(false)
    }
  }
  if (editing && target) {
    return (
      <div className={cn("flex items-center bg-background", shape)}>
        <input
          // biome-ignore lint/a11y/noAutofocus: the field opens on the user's click to type a title
          autoFocus
          aria-label={t("New task title")}
          value={title}
          disabled={saving}
          placeholder={t("Task title, then Enter")}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              void submit().catch(reportTaskActionFailure)
            } else if (event.key === "Escape") close()
          }}
          onBlur={() => {
            if (!title.trim()) close()
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
      </div>
    )
  }
  return (
    <button
      type="button"
      data-testid="task-add"
      data-feature-help={t("Add a task here in the TODO Markdown")}
      onClick={open}
      className={cn(
        "flex w-full items-center gap-1.5 text-left text-muted-foreground text-xs hover:text-foreground",
        shape,
      )}
    >
      <Plus className="size-3.5" />
      {t("Add task")}
    </button>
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
  const { fields, now } = useDisplay()
  const index = useContext(TaskIndexContext)
  const shownKeys = new Set(tasks.map((task) => task.key))
  return tasks.map((task, position) => {
    const attached = task.parentKey !== null && shownKeys.has(task.parentKey)
    const lastSubTask = attached && tasks[position + 1]?.parentKey !== task.parentKey
    const parent = task.parentKey !== null && !attached ? index.get(task.parentKey) : undefined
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
    const done = task.status === "done"
    const showId = fields.has("id") && task.id !== null
    return (
      <div
        key={task.key}
        data-testid={`task-card-frame-${task.key}`}
        className={cn("hover-overlay-group group/card relative min-w-0", attached && "pl-5")}
      >
        {attached ? (
          <span aria-hidden data-testid="task-tree-line">
            <span className="absolute -top-2 left-2 h-[calc(50%+0.5rem)] w-3 rounded-bl border-muted-foreground/40 border-b border-l" />
            {lastSubTask ? null : (
              <span className="absolute -top-2 -bottom-2 left-2 border-muted-foreground/40 border-l" />
            )}
          </span>
        ) : null}
        <WorkedOn task={task}>
          {(workedOn, bar) => (
            // The card opens on a click anywhere; its title button is the keyboard path.
            // biome-ignore lint/a11y/noStaticElementInteractions: the title button inside is the focusable control
            // biome-ignore lint/a11y/useKeyWithClickEvents: the title button inside handles the keyboard
            <div
              draggable
              data-testid="task-card"
              data-task-key={task.key}
              data-sub-task={attached}
              data-done={done}
              data-worked-on={workedOn ?? undefined}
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
                "hover-overlay relative flex w-full min-w-0 cursor-pointer flex-col gap-2 overflow-hidden rounded-[10px] border border-border bg-background px-3 py-2.5 text-left shadow-sm data-[dragging=true]:opacity-50 data-[drop=child]:ring-2 data-[drop=child]:ring-primary",
                workedOn && "bg-blue-50 dark:bg-blue-950/40",
              )}
            >
              {bar}
              {showId || parent || fields.has("agent") ? (
                <div className="flex min-h-5 min-w-0 items-center gap-1.5 text-muted-foreground text-xs empty:hidden">
                  {showId ? (
                    <span data-testid="task-card-id" className="shrink-0 font-mono text-[11px]">
                      {task.id}
                    </span>
                  ) : null}
                  {parent ? (
                    <span
                      data-testid="task-card-parent"
                      title={`${t("Sub-task of")} ${parent.title}`}
                      className="min-w-0 truncate"
                    >
                      › {parent.title}
                    </span>
                  ) : null}
                  <AgentAvatar task={task} className="ml-auto" />
                </div>
              ) : null}
              <div className="flex min-w-0 items-start gap-2">
                {fields.has("status") ? (
                  <span className="flex pt-0.5">
                    <StatusIcon status={task.status} />
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    onEdit(task)
                  }}
                  className="line-clamp-3 min-w-0 break-words text-left font-medium text-[13px] text-foreground leading-snug"
                >
                  {task.title}
                </button>
              </div>
              <CardPills task={task} />
              {fields.has("updated") && task.updatedAt != null ? (
                <span data-testid="task-updated" className="text-muted-foreground text-xs">
                  {shortAge(task.updatedAt, now) === "now"
                    ? t("Updated just now")
                    : t("Updated {age} ago").replace("{age}", shortAge(task.updatedAt, now))}
                </span>
              ) : null}
            </div>
          )}
        </WorkedOn>
        <CardAgentControls task={task} />
      </div>
    )
  })
}

/** The round field pills of a card; nothing when it has none. */
function CardPills({ task }: { task: TaskRecord }) {
  const t = useTranslate()
  const state = useContext(CardAgentContext)
  if (!state) throw new Error("Card pills need the card agent state")
  const { fields } = useDisplay()
  const format = useContext(PriorityFormatContext)
  if (!format) throw new Error("Card pills need the priority format")
  const level = taskPriorityLevel(task.priority, format)
  const priority =
    fields.has("priority") && task.priority ? (
      level ? (
        <span className="grid size-6 shrink-0 place-items-center rounded-full border border-border bg-background">
          <PriorityMark task={task} />
        </span>
      ) : (
        <FieldPill>{task.priority}</FieldPill>
      )
    ) : null
  const pills = [
    priority,
    ...(fields.has("labels")
      ? task.labels.map((label) => <LabelPill key={`label:${label}`} label={label} />)
      : []),
    <SubTaskCount key="sub" task={task} pill />,
    <PullRequestLink key="pr" task={task} pill />,
    fields.has("owner") && task.owner ? <FieldPill key="owner">@{task.owner}</FieldPill> : null,
    <ResourceCount key="resources" task={task} pill />,
    <LinkCount key="links" task={task} pill />,
    task.status === "review" ? (
      <button
        key="review"
        type="button"
        data-feature-help={t(
          "Review the agent's work on this task, then approve it or send it back",
        )}
        onClick={(event) => {
          event.stopPropagation()
          state.onReview(task)
        }}
        className="flex h-6 items-center rounded-full border border-amber-500/50 px-2 font-medium text-[11px] text-amber-700 hover:bg-amber-500/10 dark:text-amber-400"
      >
        {t("Review")}
      </button>
    ) : null,
  ]
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 empty:hidden">
      {pills}
      <TaskBadges task={task} />
    </div>
  )
}

/** The running agent of a task (see `runningAgentOf`), from the card agent state. */
function useRunningAgent(task: TaskRecord): TaskRunningAgent | null {
  const state = useContext(CardAgentContext)
  if (!state) throw new Error("Task rows and cards need the card agent state")
  return runningAgentOf(
    task,
    sessionOfTask(state.taskSessions, task),
    state.runningAgents,
    state.autoLinks,
  )
}

/**
 * How a row or card shows that its task is worked on: "wip" for a [~] task, a
 * soft tint and a still accent bar on the left; "working" or "waiting" while an
 * agent linked to it runs, the bar green or amber in a slow pulse (still when
 * the system asks for reduced motion). `children` gets the state and the bar.
 */
function WorkedOn({
  task,
  children,
}: {
  task: TaskRecord
  children: (state: "wip" | "working" | "waiting" | null, bar: ReactNode) => ReactNode
}) {
  const running = useRunningAgent(task)
  const state = running ? running.state : inProgress(task.status) ? "wip" : null
  const bar = state ? (
    <span
      aria-hidden
      data-testid="task-worked-on-bar"
      data-state={state}
      className={cn(
        "look-task-bar absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-full",
        state === "wip" && "bg-blue-500/70",
        state === "working" && "bg-emerald-500 motion-safe:animate-pulse",
        state === "waiting" && "bg-amber-500 motion-safe:animate-pulse",
      )}
    />
  ) : null
  return children(state, bar)
}

/** The task's priority flag, colored by level, or nothing. */
function PriorityMark({ task }: { task: TaskRecord }) {
  const format = useContext(PriorityFormatContext)
  if (!format) throw new Error("PriorityMark needs the priority format")
  return <PriorityFlag priority={task.priority} format={format} />
}

/** Done and all sub-tasks of a task with sub-tasks ("1/3"), as a pill on cards. */
function SubTaskCount({ task, pill }: { task: TaskRecord; pill: boolean }) {
  const t = useTranslate()
  const { fields } = useDisplay()
  const index = useContext(TaskIndexContext)
  if (!fields.has("subTasks")) return null
  const subTasks = [...index.values()].filter((candidate) => candidate.parentKey === task.key)
  if (subTasks.length === 0) return null
  const done = subTasks.filter((candidate) => candidate.status === "done").length
  const content = (
    <>
      <ListTree className="size-3.5" />
      <span data-testid="task-sub-tasks">
        {done}/{subTasks.length}
      </span>
    </>
  )
  return pill ? (
    <FieldPill title={t("Sub-tasks done")}>{content}</FieldPill>
  ) : (
    <span title={t("Sub-tasks done")} className="flex items-center gap-1">
      {content}
    </span>
  )
}

/** How many resources a task has, when it has some. */
function ResourceCount({ task, pill }: { task: TaskRecord; pill: boolean }) {
  const t = useTranslate()
  const { fields } = useDisplay()
  if (!fields.has("resources") || task.resources.length === 0) return null
  const content = (
    <>
      <Paperclip className="size-3.5" />
      {task.resources.length}
    </>
  )
  return pill ? (
    <FieldPill title={t("Resources")}>{content}</FieldPill>
  ) : (
    <span title={t("Resources")} className="flex items-center gap-1">
      {content}
    </span>
  )
}

/** How many tasks a task is linked to (blocks, blocked by, related), when it has links. */
function LinkCount({ task, pill }: { task: TaskRecord; pill: boolean }) {
  const t = useTranslate()
  const { fields } = useDisplay()
  const count = task.blocks.length + task.blockedBy.length + task.related.length
  if (!fields.has("linkedTasks") || count === 0) return null
  const content = (
    <>
      <Link2 className="size-3.5" />
      {count}
    </>
  )
  return pill ? (
    <FieldPill title={t("Linked tasks")}>{content}</FieldPill>
  ) : (
    <span title={t("Linked tasks")} className="flex items-center gap-1">
      {content}
    </span>
  )
}

/** A link to the pull request of the task's work, when it has one. */
function PullRequestLink({ task, pill }: { task: TaskRecord; pill: boolean }) {
  const t = useTranslate()
  const state = useContext(CardAgentContext)
  if (!state) throw new Error("PullRequestLink needs the card agent state")
  const { fields } = useDisplay()
  const pr = pullRequestOf(state.pullRequests, state.taskSessions, task)
  if (!fields.has("pullRequest") || !pr) return null
  return (
    <a
      data-testid="task-pull-request"
      href={pr.url}
      target="_blank"
      rel="noreferrer"
      title={`${t("Open the pull request on GitHub")}: ${pr.url}`}
      onClick={(event) => event.stopPropagation()}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 hover:text-foreground [&_svg]:size-3.5",
        pill
          ? "h-6 rounded-full border border-border bg-background px-2 text-[11px] text-muted-foreground"
          : "",
      )}
    >
      <GitPullRequest aria-hidden />#{pr.number}
    </a>
  )
}

/**
 * The initials of the task's agent: the running agent, else the agent of its
 * newest session. While the agent runs they open its session (when it is the
 * task's own session).
 */
function AgentAvatar({ task, className }: { task: TaskRecord; className: string }) {
  const t = useTranslate()
  const state = useContext(CardAgentContext)
  if (!state) throw new Error("AgentAvatar needs the card agent state")
  const { fields } = useDisplay()
  const running = useRunningAgent(task)
  if (!fields.has("agent")) return null
  const agentId = running?.agentId ?? sessionOfTask(state.taskSessions, task)?.agentId ?? null
  if (!agentId) return null
  const name = state.agents.find((agent) => agent.id === agentId)?.label ?? agentId
  const avatar = (
    <span
      data-testid="task-agent"
      title={name}
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded-full bg-foreground font-semibold text-[9px] text-background",
        !running?.session && className,
      )}
    >
      {agentInitials(name)}
    </span>
  )
  const session = running?.session
  if (!running || !session?.workspaceId) return avatar
  return (
    <button
      type="button"
      data-testid="task-agent-running"
      data-state={running.state}
      aria-label={t("Show agent session")}
      title={`${name}: ${running.state === "working" ? t("Agent working") : t("Agent waiting")}`}
      data-feature-help={t("Open the agent session in Project view")}
      onClick={(event) => {
        event.stopPropagation()
        state.onShowSession(task, session)
      }}
      className={cn("shrink-0 rounded-full hover:ring-2 hover:ring-ring/40", className)}
    >
      {avatar}
    </button>
  )
}

/**
 * Buttons over the bottom right of a card, shown on hover: "Link to running
 * agent" (when an agent of the task's project runs) and "Assign to agent".
 */
function CardAgentControls({ task }: { task: TaskRecord }) {
  const reportTaskActionFailure = useContext(ReportTaskFailure)
  const state = useContext(CardAgentContext)
  if (!state) throw new Error("CardAgentControls needs the card agent state")
  const { fields } = useDisplay()
  const linkAgent = state.onLinkAgent
  const running = state.runningAgents.filter((agent) => agent.projectId === task.projectId)
  return (
    // An open pop-up (issue or agent link) keeps the controls shown when the pointer leaves the card.
    <div className="pointer-events-none absolute right-1.5 bottom-1.5 flex items-center gap-0.5 rounded-md bg-background/90 opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/card:pointer-events-auto group-hover/card:opacity-100 has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-100">
      {fields.has("issue") ? (
        <LinkIssueButton
          task={task}
          className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        />
      ) : null}
      {linkAgent && running.length > 0 ? (
        <LinkAgentMenu
          agents={running}
          names={state.agents}
          onLink={(sessionId) => linkAgent(task, sessionId)}
        />
      ) : null}
      <AgentMenu
        projectId={task.projectId}
        trigger="icon"
        agents={state.agents}
        defaultAgentId={state.defaultAgentId}
        busy={state.busy}
        onStart={(agentId, place, choice) => state.onAgent(task, agentId, place, choice)}
        onAutonomous={(agentId, choice) => state.onAutonomous(task, agentId, choice)}
        onError={reportTaskActionFailure}
      />
    </div>
  )
}

/** "Link to running agent": a menu of the running agents of the task's project. */
function LinkAgentMenu({
  agents,
  names,
  onLink,
}: {
  agents: RunningAgent[]
  names: AgentChoice[]
  onLink: (sessionId: string) => Promise<void>
}) {
  const reportTaskActionFailure = useContext(ReportTaskFailure)
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [rootRef], () => setOpen(false))
  const label = t("Link to running agent")
  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-feature-help={t(
          "Show that an agent already running in this project works on this task",
        )}
        onClick={() => setOpen((current) => !current)}
        className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <Link2 className="size-3.5" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={label}
          className="absolute top-full right-0 z-30 mt-1 w-56 rounded-md border border-border bg-popover p-1 shadow-lg"
        >
          {agents.map((agent) => (
            <button
              key={agent.sessionId}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                void onLink(agent.sessionId).catch(reportTaskActionFailure)
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent"
            >
              <LookMark
                kind={agent.state === "working" ? "working" : "waiting"}
                className={cn(
                  "size-2.5 shrink-0",
                  agent.state === "working" ? "text-emerald-500" : "text-amber-500",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    agent.state === "working" ? "bg-emerald-500" : "bg-amber-500",
                  )}
                />
              </LookMark>
              <span className="min-w-0 truncate">
                {names.find((name) => name.id === agent.agentId)?.label ?? agent.agentId}
              </span>
              <span className="ml-auto shrink-0 text-muted-foreground">
                {agent.state === "working" ? t("working") : t("waiting")}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function TaskBadges({ task }: { task: TaskRecord }) {
  const t = useTranslate()
  const { fields } = useDisplay()
  const blocked = blockedKeys(useContext(TaskIndexContext)).has(task.key)
  return (
    <>
      {blocked ? (
        <span
          data-testid="task-blocked-badge"
          className="shrink-0 whitespace-nowrap rounded-full bg-red-500/15 px-2 py-0.5 font-medium text-[11px] text-red-700 dark:text-red-400"
        >
          {t("Blocked")}
        </span>
      ) : null}
      {task.status === "done" ? null : task.check?.state === "needs-input" ? (
        // The check asks the user something: a badge, whatever the Spec check field.
        <span
          data-testid="task-spec-mark"
          data-state="needs-input"
          title={t("The spec check asks questions; answer them in the TODO view")}
          className="shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-[11px] text-amber-700 dark:text-amber-400"
        >
          {t("Needs input")}
        </span>
      ) : fields.has("specCheck") ? (
        <SpecCheckMark check={task.check ?? null} />
      ) : null}
      {task.status === "review" ? (
        <span
          data-testid="task-review-badge"
          className="shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-[11px] text-amber-700 dark:text-amber-400"
        >
          {t("Waiting for review")}
        </span>
      ) : null}
      {task.status !== "review" && task.review ? (
        <span
          data-testid="task-review-badge"
          className={cn(
            "shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 font-medium text-[11px]",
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
      {fields.has("issue") ? <IssuePill task={task} /> : null}
    </>
  )
}

function SourceNotices({ sources }: { sources: TaskSource[] }) {
  const t = useTranslate()
  const ambiguous = sources.filter((source) => source.state === "ambiguous")
  const failed = sources.filter((source) => source.state === "error")
  return (
    <>
      {failed.map((source) => (
        <WindowNotice
          role="alert"
          key={source.projectId}
          testId="tasks-source-error"
          message={`${source.projectName}: ${source.error ?? t("TODO Markdown could not be read.")}`}
        />
      ))}
      {ambiguous.length > 0 && (
        <div className="border-amber-500/30 border-b bg-amber-500/10 px-4 py-2 text-amber-700 text-xs dark:text-amber-300">
          {ambiguous.map((source) => (
            <p key={source.projectId}>
              <strong>{source.projectName}:</strong>{" "}
              {`${t("multiple TODO Markdown files found")} (${source.candidates.join(", ")}); ${t("resolve the duplicate before editing tasks in PI Lab.")}`}
            </p>
          ))}
        </div>
      )}
    </>
  )
}

/** The New task panel; an existing task is edited in its TODO view. */
export function NewTaskPanel({
  format,
  sources,
  initialProjectId,
  initialStatus,
  busy,
  onClose,
  onSave,
}: {
  sources: TaskSource[]
  initialProjectId: string
  format: TaskPriorityFormat
  initialStatus: TaskStatus
  busy: boolean
  onClose: () => void
  onSave: (projectId: string, relPath: string, draft: TaskDraft) => Promise<void>
}) {
  const t = useTranslate()
  const { report, notice } = useTaskFailure("new-task-error")
  const initialSource =
    sources.find((source) => source.projectId === initialProjectId) ?? sources[0]
  const [projectId, setProjectId] = useState(initialSource?.projectId ?? "")
  const source = sources.find((candidate) => candidate.projectId === projectId)
  const relPath = source?.relPath ?? "TODO.md"
  const [expanded, setExpanded] = useState<"priority" | "labels" | null>(null)
  const [title, setTitle] = useState("")
  const [details, setDetails] = useState("")

  const [priority, setPriority] = useState("")
  const [labels, setLabels] = useState("")
  const [owner, setOwner] = useState("")
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!title.trim() || !source || busy) return
    await onSave(projectId, relPath, {
      title: title.trim(),
      details: details.trim(),
      status: initialStatus,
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
    <form
      aria-label={t("New task")}
      onSubmit={(event) => void submit(event).catch(report)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          if (expanded) setExpanded(null)
          else onClose()
        }
      }}
      className="flex min-h-0 flex-col gap-3 overflow-auto p-4"
    >
      {notice}
      <h2 className="font-semibold text-sm">{t("New task")}</h2>
      <Field label={t("Project")}>
        <select
          aria-label={t("Project")}
          value={projectId}
          onChange={(event) => setProjectId(event.target.value)}
          className="h-8 w-full rounded-md border border-border bg-background px-2 text-sm"
        >
          {sources.map((candidate) => (
            <option key={candidate.projectId} value={candidate.projectId}>
              {candidate.projectName}
            </option>
          ))}
        </select>
      </Field>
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
          rows={3}
          placeholder={t("Optional Markdown detail block")}
          className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm outline-none"
        />
      </Field>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={t("Priority")}
          aria-expanded={expanded === "priority"}
          onClick={() => setExpanded(expanded === "priority" ? null : "priority")}
          className="text-muted-foreground"
        >
          {priority ? (
            <PriorityFlag priority={priority} format={format} />
          ) : (
            <Flag className="size-3.5" />
          )}
          {priority || t("Priority")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={t("Labels")}
          aria-expanded={expanded === "labels"}
          onClick={() => setExpanded(expanded === "labels" ? null : "labels")}
          className="min-w-0 text-muted-foreground"
        >
          <Tag className="size-3.5" />
          <span className="truncate">{labels || t("Labels")}</span>
        </Button>
      </div>
      {expanded === "priority" ? (
        <div className="flex flex-wrap gap-1">
          {TASK_PRIORITY_LEVELS.map((level) => (
            <Button
              type="button"
              key={level}
              size="sm"
              variant="outline"
              aria-label={t(PRIORITY_LABEL[level])}
              aria-pressed={priority === format.write[level]}
              onClick={() => {
                setPriority(format.write[level])
                setExpanded(null)
              }}
            >
              <PriorityFlag priority={format.write[level]} format={format} />
              {t(PRIORITY_LABEL[level])}
            </Button>
          ))}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setPriority("")
              setExpanded(null)
            }}
          >
            {t("None")}
          </Button>
        </div>
      ) : null}
      {expanded === "labels" ? (
        <Input
          autoFocus
          aria-label={t("Labels")}
          value={labels}
          onChange={(event) => setLabels(event.target.value)}
          placeholder="ui, parser"
        />
      ) : null}
      <Field label={t("Owner")}>
        <Input
          aria-label={t("Owner")}
          value={owner}
          onChange={(event) => setOwner(event.target.value)}
          placeholder={t("Optional")}
        />
      </Field>
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {t("Cancel")}
        </Button>
        <Button type="submit" size="sm" disabled={busy || !source || !title.trim()}>
          {t("Save")}
        </Button>
      </div>
    </form>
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
  onRun: (agentId: string, prompt: string, place: BuildPlace, choice: LaunchChoice) => Promise<void>
}) {
  const reportTaskActionFailure = useContext(ReportTaskFailure)
  const t = useTranslate()
  const [agentId, setAgentId] = useState(
    agents.some((agent) => agent.id === defaultAgentId) ? defaultAgentId : (agents[0]?.id ?? ""),
  )
  const [prompt, setPrompt] = useState(() => taskPrompt(task, null))
  return (
    <Modal title={t("Run agent from task")} onClose={onClose}>
      <form className="flex flex-col gap-4" onSubmit={(event) => event.preventDefault()}>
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
        <AgentStart
          projectId={task.projectId}
          agentId={agentId}
          autonomous={false}
          dialog={false}
          gitAvailable
          onStart={(place, choice) => {
            const started = onRun(agentId, prompt.trim(), place, choice)
            void started.catch(reportTaskActionFailure)
            return started
          }}
        >
          {(start, disabled) => (
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                {t("Cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={disabled || busy || !agentId || !prompt.trim()}
                onClick={start}
              >
                {t("Run agent")}
              </Button>
            </div>
          )}
        </AgentStart>
      </form>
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
  const panel = useRef<HTMLElement>(null)
  useWindowFocus(panel, "select")
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="presentation">
      <section
        ref={panel}
        tabIndex={-1}
        onKeyDown={(event) => {
          keepTabInside(event)
          if (event.key === "Escape") onClose()
        }}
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
      className="grid size-[22px] place-items-center rounded text-muted-foreground data-[active=true]:bg-background data-[active=true]:text-foreground data-[active=true]:shadow-sm [&_svg]:size-3.5"
    >
      {children}
    </button>
  )
}

/** A Group by choice of the Display panel: a short word, with a longer accessible name. */
function GroupButton({
  active,
  label,
  text,
  description,
  onClick,
}: {
  active: boolean
  label: string
  text: string
  description: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      title={description}
      aria-label={label}
      data-feature-help={description}
      aria-pressed={active}
      data-active={active}
      onClick={onClick}
      className="flex-1 rounded px-2 py-1 text-muted-foreground text-xs data-[active=true]:bg-background data-[active=true]:text-foreground data-[active=true]:shadow-sm"
    >
      {text}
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
