import {
  DEFAULT_EDITOR_SETTINGS,
  DEFAULT_TASK_PRIORITY_FORMAT,
  DEFAULT_TASK_SWIMLANES,
  shownTaskDisplayFields,
  type TaskDisplayField,
  type TaskSwimlanes,
  type TaskViewMode,
} from "@pi-lab/local-db/editor-settings"
import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { targetClient } from "../../../../../components/AgentStart"
import { HeaderShortcuts } from "../../../../../components/HeaderShortcuts/HeaderShortcuts"
import { ProjectMarkdownChoice } from "../../../../../components/ProjectMarkdownChoice"
import { useTranslate } from "../../../../../i18n/language"
import { useMachineScope } from "../../../../../machines/machines"
import { projectRoute } from "../../../../../machines/projectRoute"
import {
  readDefaultAgentId,
  useSciencePanelWidth,
  useTasksProject,
} from "../../../../../preferences/preferences"
import { withLaunchId } from "../../../../../trpc/launch"
import { useTRPC, useTRPCClient } from "../../../../../trpc/react"
import { useAgentStatus } from "../../../-ProjectActivity"
import { useReportViewProject } from "../../../components/StatusBar/viewProjectStore"
import { setPendingOpenFile } from "../../../projects/-pendingOpenFile"
import { setPendingTaskSession } from "../../../projects/-pendingTaskSession"
import { DIARY_TAB_ID } from "../../../projects/components/RightSidebar"
import { ProjectPicker } from "../ProjectPicker"
import {
  type FocusSessionRequest,
  SciencePanelCollapsedBar,
  SciencePanelDiaryButton,
  ScienceSessionPanel,
  type ScienceSessionRequest,
  SESSIONS_TAB_ID,
  useFocusSessionRequest,
  useSciencePanel,
  useSciencePanelRow,
} from "../ScienceSessionPanel"
import { PANEL_DRAWN_MIN_WIDTH, TASKS_BOARD_MIN_WIDTH } from "../ScienceSessionPanel/panelFit"
import { ScienceTabShell } from "../ScienceTabShell"
import type { LaunchChoice } from "./AgentMenu"
import { DeleteTaskDialog } from "./DeleteTaskDialog"
import { ImportIssuesButton } from "./IssueSection"
import { launchTaskOnTarget, targetTask } from "./launchTaskOnTarget"
import { OpenTasksWindowButton } from "./OpenTasksWindowButton"
import { ReviewView } from "./ReviewView"
import { type SpecAnswer, withAnswers } from "./SpecCheck"
import { TaskSessionCard } from "./TaskSessionCard"
import { TasksMarkdown, type TasksMarkdownHandle, TasksMarkdownSwitch } from "./TasksMarkdown"
import {
  NewTaskPanel,
  pullRequestOf,
  sessionOfTask,
  type TaskDraft,
  type TaskMoveTarget,
  type TaskPullRequest,
  type TaskRecord,
  type TaskSessionInfo,
  type TaskStatus,
  TasksWorkspace,
} from "./TasksWorkspace"
import { type BuildPlace, type TaskPatch, TodoPopup, TodoView } from "./TodoView"
import { taskPrompt } from "./taskMeta"
import { type RunningAgent, updateAutoLinks } from "./workedOn"

/** Id of the open task's tab in the Tasks right panel. */
const TODO_TAB_ID = "todo"

/** An autonomous start waiting for its item's check: the agent, with its model and effort. */
interface PendingAutonomous {
  agentId: string
  choice: LaunchChoice
}

/** A task's name for its running spec check and its waiting autonomous start. */
function checkKeyOf(task: TaskRecord): string {
  return `${task.projectId}\u0000${task.relPath}\u0000${task.title}`
}

function selectorFor(task: TaskRecord): { id: string } | { sourceStart: number } {
  return task.id ? { id: task.id } : { sourceStart: task.source.start }
}

/** The day of `date` in the local time zone, as YYYY-MM-DD. */
function localDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** An agent session shown in the Tasks central area, with the task it works on. */
interface CentralSession {
  projectId: string
  sessionId: string
  agentId: string
  workspaceId: string | null
  /** The task the session works on (its TODO view shows in the right panel). */
  task: TaskLocator
}

/** How the open TODO view finds its task again after the list is read anew. */
interface TaskLocator {
  projectId: string
  relPath: string
  id: string | null
  sourceStart: number
  title: string
}

function locatorOf(task: TaskRecord): TaskLocator {
  return {
    projectId: task.projectId,
    relPath: task.relPath,
    id: task.id,
    sourceStart: task.source.start,
    title: task.title,
  }
}

/**
 * The task a locator names: by id when it has one, else the untagged task with
 * the same title, preferring the one at the same place in the file.
 */
function findTask(tasks: TaskRecord[], locator: TaskLocator): TaskRecord | null {
  const inFile = tasks.filter(
    (task) => task.projectId === locator.projectId && task.relPath === locator.relPath,
  )
  if (locator.id) {
    const matches = inFile.filter((task) => task.id === locator.id)
    return matches.length === 1 ? (matches[0] ?? null) : null
  }
  const untagged = inFile.filter((task) => task.id === null && task.title === locator.title)
  return (
    untagged.find((task) => task.source.start === locator.sourceStart) ??
    (untagged.length === 1 ? (untagged[0] ?? null) : null)
  )
}

/** Whether a mutation's selector named the task of the open TODO view. */
function selectsLocated(
  locator: TaskLocator,
  variables: {
    projectId: string
    relPath: string
    selector: { id: string } | { key: string } | { sourceStart: number }
  },
): boolean {
  if (variables.projectId !== locator.projectId || variables.relPath !== locator.relPath)
    return false
  const selector = variables.selector
  if ("id" in selector) return selector.id === locator.id
  if ("sourceStart" in selector) return selector.sourceStart === locator.sourceStart
  return false
}

/**
 * Global Tasks science tab. TODO Markdown remains the only task store. A project
 * picker in the top bar shows the current project (see `useTasksProject`) or All
 * projects, which holds until another project becomes current. `initialProjectId`
 * (from `?projectId=`) selects a project and makes it the current one; the picker
 * always wins afterwards.
 */
export function ScienceTasks({
  initialProjectId,
  focusSession,
  initialTaskSessionId,
  initialTaskRelPath,
  initialTaskId,
}: {
  initialProjectId?: string
  /** An agent session of the initial project to open and focus in the session panel, or null. */
  focusSession: FocusSessionRequest | null
  /** A task's agent session to show in the central area (from the project view), or undefined. */
  initialTaskSessionId?: string
  initialTaskRelPath?: string
  initialTaskId?: string
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [savedProjectId, setSavedProjectId] = useTasksProject()
  // A project of another machine: the address keeps its machine.
  const machineId = useMachineScope()?.machineId ?? null
  const machineSearch = machineId ? { machineId } : {}
  // The picker makes the choice current and replaces the address ("" = All projects).
  const chooseProject = (projectId: string): void => {
    setSavedProjectId(projectId)
    void navigate({
      to: "/science/tasks",
      search: projectId ? { ...machineSearch, projectId } : machineSearch,
      replace: true,
    })
  }
  // A project given in the address wins and becomes the current one.
  useEffect(() => {
    if (initialProjectId) setSavedProjectId(initialProjectId)
  }, [initialProjectId, setSavedProjectId])

  const listing = useQuery({
    ...trpc.science.tasks.list.queryOptions(),
    refetchInterval: 5_000,
    refetchOnWindowFocus: true,
  })
  const agents = useQuery(trpc.agents.list.queryOptions(undefined, { staleTime: 0 }))
  const agentLabel = (id: string) => agents.data?.find((agent) => agent.id === id)?.label ?? id
  const settings = useQuery(trpc.settings.get.queryOptions())
  const priorityFormat = settings.data?.editor.taskPriorityFormat ?? DEFAULT_TASK_PRIORITY_FORMAT
  // Where a clicked task opens (Settings > Tasks, or the TODO view's own button).
  const savedViewMode: TaskViewMode = settings.data?.editor.taskViewMode ?? "panel"
  const confirmSubtaskDelete =
    settings.data?.editor.confirmSubtaskDelete ?? DEFAULT_EDITOR_SETTINGS.confirmSubtaskDelete
  const homeDir = useQuery(trpc.system.homeDir.queryOptions())
  const userName = homeDir.data?.split(/[\\/]/).filter(Boolean).at(-1) ?? null
  const client = useTRPCClient()
  // The task shown in the TODO view, or null for the list or board.
  const [creating, setCreating] = useState<TaskStatus | null>(null)
  const [forcePanel, setForcePanel] = useState(false)
  const [openTask, setOpenTask] = useState<TaskLocator | null>(null)
  // The agent session shown in the central area instead of the board, or null.
  const [centralSession, setCentralSession] = useState<CentralSession | null>(null)
  const taskSessionsQuery = useQuery({
    ...trpc.sessions.taskSessions.queryOptions(undefined, { staleTime: 0 }),
    refetchInterval: 2_000,
  })
  const taskSessions: TaskSessionInfo[] = taskSessionsQuery.data ?? []
  // Pull requests of the task sessions' branches: gh runs when Tasks opens, when the window
  // gets focus, and when a task session starts or changes state (an agent's turn may have
  // opened a PR), not on every render or on a timer.
  const pullRequestsQuery = useQuery({
    ...trpc.science.tasks.pullRequests.queryOptions(undefined, { staleTime: 0 }),
    refetchOnWindowFocus: "always",
  })
  const pullRequests: TaskPullRequest[] = pullRequestsQuery.data ?? []
  const sessionStates = taskSessions
    .map((session) => `${session.sessionId}:${session.state}`)
    .join()
  const { refetch: refetchPullRequests } = pullRequestsQuery
  const seenSessionStates = useRef<string | null>(null)
  useEffect(() => {
    if (taskSessionsQuery.data === undefined) return
    if (seenSessionStates.current !== null && seenSessionStates.current !== sessionStates) {
      void refetchPullRequests()
    }
    seenSessionStates.current = sessionStates
  }, [sessionStates, taskSessionsQuery.data, refetchPullRequests])
  // The task whose review is open, or null.
  const [reviewing, setReviewing] = useState<TaskLocator | null>(null)

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: trpc.science.tasks.list.queryKey() })
  }
  const mutationOptions = {
    onSuccess: refresh,
    onError: refresh,
  }
  /** After a write to the open task, follow it (it may have a new id or place) before the list is read again. */
  const followOptions = {
    onSuccess: async (
      data: { task: TaskRecord },
      variables: Parameters<typeof selectsLocated>[1],
    ): Promise<void> => {
      setOpenTask((current) =>
        current && selectsLocated(current, variables) ? locatorOf(data.task) : current,
      )
      await refresh()
    },
    onError: refresh,
  }
  const createTask = useMutation(trpc.science.tasks.create.mutationOptions(mutationOptions))
  const updateTask = useMutation(trpc.science.tasks.update.mutationOptions(followOptions))
  const deleteTask = useMutation(trpc.science.tasks.delete.mutationOptions(mutationOptions))
  const linkTask = useMutation(
    trpc.sessions.linkTask.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.sessions.taskSessions.queryKey() }),
          queryClient.invalidateQueries({ queryKey: trpc.chat.taskChats.queryKey() }),
          queryClient.invalidateQueries({ queryKey: trpc.chat.chatTasks.queryKey() }),
        ]),
    }),
  )
  const updateEditor = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
    }),
  )
  // A task with sub-tasks waiting for the delete confirmation.
  const [pendingDelete, setPendingDelete] = useState<TaskRecord | null>(null)
  const moveTask = useMutation(trpc.science.tasks.move.mutationOptions(followOptions))
  const attachFile = useMutation(trpc.science.tasks.attachFile.mutationOptions(followOptions))
  const addResource = useMutation(trpc.science.tasks.addResource.mutationOptions(followOptions))
  const addSubTask = useMutation(trpc.science.tasks.addSubTask.mutationOptions(followOptions))
  const startSession = useMutation(withLaunchId(trpc.sessions.start.mutationOptions()))
  // Linked GitHub issues are synced when Tasks opens (the server also pulls every few minutes).
  const syncIssues = useMutation(trpc.science.tasks.syncIssues.mutationOptions(mutationOptions))
  const { mutate: startIssueSync } = syncIssues
  useEffect(() => startIssueSync(undefined), [startIssueSync])
  const [importError, setImportError] = useState<string | null>(null)
  // A skill session a top bar button started, until the session panel opens it.
  const [sessionRequest, setSessionRequest] = useState<ScienceSessionRequest | null>(null)
  const clearSessionRequest = useCallback(() => setSessionRequest(null), [])
  useFocusSessionRequest(initialProjectId, focusSession, setSessionRequest)
  // The board and the right panel fit the row's width (no horizontal scroll).
  const row = useSciencePanelRow(
    useSciencePanel("tasks", DIARY_TAB_ID),
    useSciencePanelWidth(),
    PANEL_DRAWN_MIN_WIDTH,
    null,
    {
      preferred: TASKS_BOARD_MIN_WIDTH,
      min: TASKS_BOARD_MIN_WIDTH,
    },
  )
  const panel = row.panel
  const [shortcutError, setShortcutError] = useState<string | null>(null)

  // While an agent session fills the central area, the task's view is in the right panel.
  const viewMode: TaskViewMode = centralSession || forcePanel ? "panel" : savedViewMode
  const tasks = (listing.data?.tasks ?? []) as TaskRecord[]
  const sources = listing.data?.sources ?? []
  const wanted = initialProjectId ?? savedProjectId
  // A project that is no longer listed falls back to All projects once the list loads.
  const selectedProjectId =
    listing.data === undefined || sources.some((source) => source.projectId === wanted)
      ? wanted
      : ""
  // "" is All projects: no single project.
  useReportViewProject(selectedProjectId || null)
  // Sessions start in the selected project; "All projects" has none.
  const selectedSource = sources.find((source) => source.projectId === selectedProjectId)
  // Fields on rows and cards: the chosen project's own, else the default of Settings > Tasks.
  const displayFields = shownTaskDisplayFields(
    settings.data?.editor ?? DEFAULT_EDITOR_SETTINGS,
    selectedProjectId,
  )
  const changeDisplayFields = (fields: TaskDisplayField[]) =>
    updateEditor.mutate(
      selectedProjectId
        ? { taskDisplayFieldsForProject: { projectId: selectedProjectId, fields } }
        : { taskDisplayFields: fields },
    )
  // Swimlanes of the board by status with All projects: one choice for every project.
  const swimlanes = settings.data?.editor.taskSwimlanes ?? DEFAULT_TASK_SWIMLANES
  const changeSwimlanes = (taskSwimlanes: TaskSwimlanes) => updateEditor.mutate({ taskSwimlanes })
  // Split by state of the board by headings: one choice for every project.
  const splitByState = settings.data?.editor.taskSplitByState ?? false
  const changeSplitByState = (taskSplitByState: boolean) =>
    updateEditor.mutate({ taskSplitByState })
  const agentStatus = useAgentStatus().data
  const runningAgents: RunningAgent[] = useMemo(
    () =>
      (agentStatus ?? []).map((agent) => ({
        sessionId: agent.sessionId,
        projectId: agent.projectId,
        agentId: agent.agentId,
        state: agent.state,
      })),
    [agentStatus],
  )
  // Tasks that turned [~] while an agent of their project ran, read from each new listing.
  const [autoLinks, setAutoLinks] = useState<ReadonlyMap<string, string>>(() => new Map())
  useEffect(() => {
    if (listing.data === undefined || agentStatus === undefined) return
    setAutoLinks(updateAutoLinks(listing.data.tasks as TaskRecord[], runningAgents).links)
  }, [listing.data, agentStatus, runningAgents])
  // The Markdown editor on the selected project's TODO file, in place of the task view.
  const [markdownView, setMarkdownView] = useState(false)
  const markdownRef = useRef<TasksMarkdownHandle>(null)
  const markdownFile =
    selectedSource?.state === "ready" && selectedSource.relPath
      ? { projectId: selectedSource.projectId, relPath: selectedSource.relPath }
      : null
  const showMarkdown = markdownView && markdownFile !== null
  /** Switch views; leaving the Markdown saves its edits first and stays when that is refused. */
  const switchMarkdown = async (markdown: boolean): Promise<void> => {
    setCentralSession(null)
    if (markdown) {
      setMarkdownView(true)
      return
    }
    if (markdownRef.current && !(await markdownRef.current.save())) return
    setMarkdownView(false)
    await refresh()
  }
  const [startingElsewhere, setStartingElsewhere] = useState(false)
  const busy =
    createTask.isPending ||
    updateTask.isPending ||
    deleteTask.isPending ||
    moveTask.isPending ||
    attachFile.isPending ||
    addResource.isPending ||
    addSubTask.isPending ||
    linkTask.isPending ||
    startSession.isPending ||
    startingElsewhere
  const error = useMemo(
    () =>
      listing.error?.message ??
      createTask.error?.message ??
      updateTask.error?.message ??
      deleteTask.error?.message ??
      updateEditor.error?.message ??
      moveTask.error?.message ??
      attachFile.error?.message ??
      addResource.error?.message ??
      addSubTask.error?.message ??
      linkTask.error?.message ??
      startSession.error?.message ??
      syncIssues.error?.message ??
      importError ??
      shortcutError ??
      null,
    [
      listing.error,
      createTask.error,
      updateTask.error,
      deleteTask.error,
      updateEditor.error,
      moveTask.error,
      attachFile.error,
      addResource.error,
      addSubTask.error,
      linkTask.error,
      startSession.error,
      syncIssues.error,
      importError,
      shortcutError,
    ],
  )

  const sourceFor = (projectId: string, relPath: string) =>
    sources.find(
      (source) => source.projectId === projectId && (source.relPath ?? "TODO.md") === relPath,
    )

  const create = async (
    projectId: string,
    relPath: string,
    draft: TaskDraft,
    headingKey: string | null,
  ) => {
    const source = sourceFor(projectId, relPath)
    await createTask.mutateAsync({
      projectId,
      relPath,
      expectedRevision: source?.revision ?? null,
      ...(headingKey ? { headingKey } : {}),
      ...draft,
    })
  }

  const update = async (task: TaskRecord, draft: TaskDraft) => {
    await updateTask.mutateAsync({
      projectId: task.projectId,
      relPath: task.relPath,
      expectedRevision: task.revision,
      selector: selectorFor(task),
      ...draft,
    })
  }

  const remove = async (task: TaskRecord) => {
    await deleteTask.mutateAsync({
      projectId: task.projectId,
      relPath: task.relPath,
      expectedRevision: task.revision,
      selector: selectorFor(task),
    })
  }

  /** Delete the task (its sub-tasks go with it) and close its TODO view. */
  const removeAndClose = async (task: TaskRecord) => {
    await remove(task)
    closeTodo()
  }

  const subTaskCount = (task: TaskRecord): number =>
    tasks.filter((candidate) => candidate.parentKey === task.key).length

  const move = async (task: TaskRecord, target: TaskMoveTarget) => {
    await moveTask.mutateAsync({
      projectId: task.projectId,
      relPath: task.relPath,
      expectedRevision: task.revision,
      selector: selectorFor(task),
      destination:
        target.kind === "status"
          ? { mode: "status", status: target.status }
          : target.kind === "heading"
            ? { mode: "heading", headingKey: target.headingKey, status: target.status }
            : { mode: "place", anchor: selectorFor(target.anchor), position: target.position },
    })
  }

  // Writes from the TODO view run one at a time (see writeFromView).
  const viewWrites = useRef<Promise<unknown>>(Promise.resolve())
  // The open task as the last view write left it, and the revisions that write replaced.
  const lastViewWrite = useRef<{ replaced: Set<string>; task: TaskRecord } | null>(null)
  const openTodo = (locator: TaskLocator | null) => {
    setCreating(null)
    setForcePanel(false)
    lastViewWrite.current = null
    setOpenTask(locator)
  }
  // Follow a saved chat to its task, independent of the current agent session.
  const tasksLoaded = listing.data !== undefined
  useEffect(() => {
    if (!tasksLoaded || !initialProjectId || !initialTaskRelPath || !initialTaskId) return
    lastViewWrite.current = null
    setCentralSession(null)
    setCreating(null)
    setForcePanel(false)
    setOpenTask({
      projectId: initialProjectId,
      relPath: initialTaskRelPath,
      id: initialTaskId,
      sourceStart: 0,
      title: initialTaskId,
    })
  }, [tasksLoaded, initialProjectId, initialTaskRelPath, initialTaskId])
  // In the right panel, an opened task shows its tab and opens the panel.
  const { setCollapsed: setPanelCollapsed, setDocumentsTab } = panel
  useEffect(() => {
    if (!creating && (!openTask || viewMode !== "panel")) return
    setPanelCollapsed(false)
    setDocumentsTab(TODO_TAB_ID)
  }, [creating, openTask, viewMode, setPanelCollapsed, setDocumentsTab])
  // The panel's last tab is kept for the app session, the open task is not: with no
  // task open (back in Tasks from another view), the panel shows Sessions.
  useEffect(() => {
    if (!creating && !openTask && panel.documentsTab === TODO_TAB_ID)
      setDocumentsTab(SESSIONS_TAB_ID)
  }, [creating, openTask, panel.documentsTab, setDocumentsTab])
  const closeTodo = () => {
    if (panel.documentsTab === TODO_TAB_ID) setDocumentsTab(SESSIONS_TAB_ID)
    openTodo(null)
  }

  /**
   * Run one write of the open task after the previous one. When the task shown
   * is still a version an earlier write replaced (the list was not read again
   * yet), the write starts from the task that earlier write returned, so quick
   * consecutive edits do not fail on an old revision.
   */
  const writeFromView = <T extends { task: unknown }>(
    task: TaskRecord,
    write: (current: TaskRecord) => Promise<T>,
  ): Promise<T> => {
    const run = viewWrites.current.then(async () => {
      const last = lastViewWrite.current
      const current =
        last?.replaced.has(task.revision) &&
        last.task.projectId === task.projectId &&
        last.task.relPath === task.relPath
          ? last.task
          : task
      const result = await write(current)
      const replaced = new Set(current === task ? [] : (last?.replaced ?? []))
      replaced.add(task.revision)
      replaced.add(current.revision)
      lastViewWrite.current = { replaced, task: result.task as TaskRecord }
      return result
    })
    viewWrites.current = run.catch(() => undefined)
    return run
  }

  /** Write only the given fields of a task (the TODO view's edits). */
  const updateFields = async (task: TaskRecord, patch: TaskPatch) => {
    await writeFromView(task, (current) =>
      updateTask.mutateAsync({
        projectId: current.projectId,
        relPath: current.relPath,
        expectedRevision: current.revision,
        selector: selectorFor(current),
        ...(typeof patch === "function" ? patch(current) : patch),
      }),
    )
  }

  /** Move the open task under another heading. */
  const moveToHeading = async (task: TaskRecord, headingKey: string) => {
    await writeFromView(task, (current) =>
      moveTask.mutateAsync({
        projectId: current.projectId,
        relPath: current.relPath,
        expectedRevision: current.revision,
        selector: selectorFor(current),
        destination: { mode: "heading", headingKey },
      }),
    )
  }

  /** Start an agent on a task; a task with an id is recorded with the session. */
  const startOn = async (
    task: TaskRecord,
    agentId: string,
    prompt: string,
    workspaceMode: "main" | "worktree",
    choice: LaunchChoice,
  ) => {
    const result = await startSession.mutateAsync({
      projectId: task.projectId,
      // Task agents open as tabs in the Project view.
      origin: "project",
      agentId,
      prompt,
      workspaceMode,
      ...choice,
      ...(task.id ? { task: { relPath: task.relPath, id: task.id } } : {}),
    })
    await queryClient.invalidateQueries({ queryKey: trpc.sessions.taskSessions.queryKey() })
    return result
  }

  /** Open a started task session as a new tab in the project workspace. */
  const openInProject = async (
    task: TaskRecord,
    agentId: string,
    workspaceMode: "main" | "worktree",
    result: { sessionId: string; kind: "branch" | "worktree" },
    choice: LaunchChoice,
  ) => {
    setPendingTaskSession(task.projectId, {
      kind: "agent",
      sessionId: result.sessionId,
      label: task.title,
      wsKind: result.kind,
      launch: { type: "agent", agentId, workspaceMode, choice },
    })
    await navigate(projectRoute(machineId, task.projectId))
  }

  /** Open a session in the project whose server owns its terminal. */
  const startElsewhere = async (
    task: TaskRecord,
    agentId: string,
    place: BuildPlace,
    choice: LaunchChoice,
    customPrompt: string | null,
    autonomousMode: boolean,
  ) => {
    const { target, ...options } = choice
    if (!target) throw new Error("Select a machine")
    const remote = targetClient(target)
    setStartingElsewhere(true)
    const start = async () => {
      if (!autonomousMode)
        return launchTaskOnTarget(remote, target, task, agentId, place, options, customPrompt)
      const { task: copy, selector } = await targetTask(remote, target, task)
      const started = await remote.science.tasks.startAutonomous.mutate({
        projectId: target.projectId,
        relPath: copy.relPath,
        selector,
        agentId,
        ...options,
      })
      if (!started.started)
        throw new Error(
          started.check.error ||
            started.check.questions.join("\n") ||
            "Check the task specification on the selected machine.",
        )
      return { sessionId: started.sessionId, kind: "worktree" as const }
    }
    const result = await start().finally(() => setStartingElsewhere(false))
    setPendingTaskSession(target.projectId, {
      kind: "agent",
      sessionId: result.sessionId,
      label: task.title,
      wsKind: result.kind,
      launch: { type: "agent", agentId, workspaceMode: place, choice: options },
    })
    await navigate(projectRoute(target.machineId, target.projectId))
  }

  /** "Link to running agent": record the task (tagged with an id first) on the agent's session. */
  const linkAgent = async (task: TaskRecord, sessionId: string) => {
    const tagged = task.id
      ? task
      : ((
          await writeFromView(task, (current) =>
            updateTask.mutateAsync({
              projectId: current.projectId,
              relPath: current.relPath,
              expectedRevision: current.revision,
              selector: selectorFor(current),
            }),
          )
        ).task as TaskRecord)
    if (!tagged.id) throw new Error("The task got no id")
    await linkTask.mutateAsync({
      projectId: tagged.projectId,
      sessionId,
      task: { relPath: tagged.relPath, id: tagged.id },
    })
  }

  /** Run agent (row dialog): start the agent with the prompt; the session records the task. */
  const run = async (
    task: TaskRecord,
    agentId: string,
    prompt: string,
    place: BuildPlace,
    choice: LaunchChoice,
  ) => {
    if (choice.target) return startElsewhere(task, agentId, place, choice, prompt, false)
    // A task without an id gets one first, so the session can record it.
    const tagged = task.id
      ? task
      : ((
          await writeFromView(task, (current) =>
            updateTask.mutateAsync({
              projectId: current.projectId,
              relPath: current.relPath,
              expectedRevision: current.revision,
              selector: selectorFor(current),
            }),
          )
        ).task as TaskRecord)
    const result = await startOn(tagged, agentId, prompt, place, choice)
    await openInProject(tagged, agentId, place, result, choice)
  }

  /**
   * Mark the task WIP and remove its `#review/` tag (the owner is not changed),
   * then start the agent with the task prompt; the session records the task and
   * the card shows the agent through it. In a new worktree the prompt gives the
   * full path of the main checkout's TODO file. When the agent fails to start,
   * the task's status and `#review/` tag are put back and the start error is
   * thrown.
   */
  const markAndStart = async (
    task: TaskRecord,
    agentId: string,
    place: BuildPlace,
    choice: LaunchChoice,
  ) => {
    const todoPath = sourceFor(task.projectId, task.relPath)?.path ?? null
    if (place !== "main" && !todoPath) throw new Error(`No TODO file path for ${task.projectName}`)
    const marked = await writeFromView(task, (current) =>
      updateTask.mutateAsync({
        projectId: current.projectId,
        relPath: current.relPath,
        expectedRevision: current.revision,
        selector: selectorFor(current),
        status: "wip",
        // A new start ends the last review's outcome (#review/).
        review: null,
      }),
    )
    const built = marked.task as TaskRecord
    const prompt = taskPrompt(built, place === "main" ? null : todoPath)
    const result = await startOn(built, agentId, prompt, place, choice).catch(
      async (startError: unknown) => {
        const message = startError instanceof Error ? startError.message : String(startError)
        await writeFromView(built, (current) =>
          updateTask.mutateAsync({
            projectId: current.projectId,
            relPath: current.relPath,
            expectedRevision: current.revision,
            selector: selectorFor(current),
            status: task.status,
            review: task.review,
          }),
        ).catch((undoError: unknown) => {
          const undo = undoError instanceof Error ? undoError.message : String(undoError)
          throw new Error(`${message} The task stays marked WIP for ${agentId}: ${undo}`)
        })
        throw startError
      },
    )
    return { built, result }
  }

  /** Build from the TODO view: start an agent on the task and open its session in the project workspace. */
  const build = async (
    task: TaskRecord,
    agentId: string,
    place: BuildPlace,
    choice: LaunchChoice,
  ) => {
    if (choice.target) return startElsewhere(task, agentId, place, choice, null, false)
    const { built, result } = await markAndStart(task, agentId, place, choice)
    await openInProject(built, agentId, place, result, choice)
  }

  /**
   * Agent (TODO view or card): start an agent on the task like Build, then show
   * its session in the central area and the task's view in the right panel.
   */
  const agentHere = async (
    task: TaskRecord,
    agentId: string,
    place: BuildPlace,
    choice: LaunchChoice,
  ) => {
    if (choice.target) return startElsewhere(task, agentId, place, choice, null, false)
    const { built, result } = await markAndStart(task, agentId, place, choice)
    showSession(built, {
      projectId: built.projectId,
      sessionId: result.sessionId,
      agentId,
      workspaceId: result.workspaceId,
    })
  }

  /** Show a task's agent session in the central area and the task in the right panel. */
  const showSession = (
    task: TaskRecord,
    session: Pick<TaskSessionInfo, "projectId" | "sessionId" | "agentId" | "workspaceId">,
  ) => {
    const locator = locatorOf(task)
    setCentralSession({ ...session, task: locator })
    openTodo(locator)
  }

  /** Open the central session's tab in the project view (the same session). */
  const showInProject = (session: CentralSession, label: string) => {
    if (!session.workspaceId) {
      setShortcutError(t("This agent session has no workspace to open in the project view."))
      return
    }
    void navigate({
      ...projectRoute(machineId, session.projectId),
      search: {
        notificationId: `task-session-${Date.now()}`,
        notificationKind: "agent",
        notificationSessionId: session.sessionId,
        notificationWorkspaceId: session.workspaceId,
        notificationAgentId: session.agentId,
        notificationLabel: label,
      },
    })
  }

  // A task session asked for in the address (from the project view's "Show in Tasks").
  const handledTaskSession = useRef<string | null>(null)
  useEffect(() => {
    if (!initialTaskSessionId || handledTaskSession.current === initialTaskSessionId) return
    const session = taskSessions.find((entry) => entry.sessionId === initialTaskSessionId)
    if (!session || listing.data === undefined) return
    handledTaskSession.current = initialTaskSessionId
    const task = (listing.data.tasks as TaskRecord[]).find(
      (entry) =>
        entry.projectId === session.projectId &&
        entry.relPath === session.taskRelPath &&
        entry.id === session.taskId,
    )
    if (!task) {
      setShortcutError(t("The task of this agent session is no longer in the TODO file."))
      return
    }
    showSession(task, session)
  })

  /** Approve the reviewed task: done, with `#review/approved`; the review closes. */
  const approve = async (task: TaskRecord) => {
    await updateFields(task, { status: "done", review: "approved" })
    setReviewing(null)
  }

  /**
   * Send the reviewed task back: WIP with `#review/changes` and the note added to
   * its details as "Review (date): note"; with `toAgent`, the note is also typed
   * into the agent session. The review closes once both are done.
   */
  const sendBack = async (
    task: TaskRecord,
    session: TaskSessionInfo | null,
    note: string,
    toAgent: boolean,
  ) => {
    const line = `Review (${localDate(new Date())}): ${note}`
    await updateFields(task, (current) => ({
      status: "wip",
      review: "changes",
      details: current.details.trim() ? `${current.details.replace(/\n+$/, "")}\n${line}` : line,
    }))
    // The task is sent back now: the review closes, so a second click cannot add the note twice.
    setReviewing(null)
    if (toAgent && session) {
      const status = await client.chat.send
        .mutate({
          sessionId: session.sessionId,
          messageId: `review-${session.sessionId}-${Date.now()}`,
          text: note,
        })
        .then(
          (sent) => sent.status as string,
          (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
        )
      if (status !== "sent" && status !== "duplicate") {
        setShortcutError(
          t(
            "The task was sent back, but the note was not sent to the agent ({status}). Type it in the session.",
          ).replace("{status}", status),
        )
      }
    }
  }

  /** Tasks whose spec check runs now (see {@link checkKeyOf}). */
  const [checkingKeys, setCheckingKeys] = useState<ReadonlySet<string>>(new Set())
  /** Tasks whose autonomous agent waits for the check to pass: the agent to start, with its model and effort. */
  const [pendingAutonomous, setPendingAutonomous] = useState<
    ReadonlyMap<string, PendingAutonomous>
  >(new Map())
  const checkSpecMutation = useMutation(trpc.science.tasks.checkSpec.mutationOptions())
  const startAutonomousMutation = useMutation(trpc.science.tasks.startAutonomous.mutationOptions())
  const whileChecking = async <T,>(task: TaskRecord, run: () => Promise<T>): Promise<T> => {
    const key = checkKeyOf(task)
    setCheckingKeys((current) => new Set(current).add(key))
    return run().finally(() =>
      setCheckingKeys((current) => {
        const next = new Set(current)
        next.delete(key)
        return next
      }),
    )
  }

  /** Run the spec check of a task's text; its verdict shows once the list is read again. */
  const checkTask = (task: TaskRecord, details: string, force: boolean) =>
    whileChecking(task, () =>
      checkSpecMutation.mutateAsync({
        projectId: task.projectId,
        title: task.title,
        details,
        force,
      }),
    )
      .then(refresh)
      .catch((cause: unknown) =>
        setShortcutError(cause instanceof Error ? cause.message : String(cause)),
      )

  /**
   * Autonomous (Agent menu): the server checks the item's spec, then starts the
   * agent in a new git worktree in the background. When the item needs input,
   * its TODO view opens with the check's questions, and the agent starts once
   * the answers pass the check.
   */
  const autonomous = async (task: TaskRecord, agentId: string, choice: LaunchChoice) => {
    if (choice.target) return startElsewhere(task, agentId, "worktree", choice, null, true)
    const key = checkKeyOf(task)
    const result = await whileChecking(task, () =>
      startAutonomousMutation.mutateAsync({
        projectId: task.projectId,
        relPath: task.relPath,
        selector: selectorFor(task),
        agentId,
        ...choice,
      }),
    )
    await refresh()
    if (result.started) {
      await queryClient.invalidateQueries({ queryKey: trpc.sessions.taskSessions.queryKey() })
      setPendingAutonomous((current) => {
        const next = new Map(current)
        next.delete(key)
        return next
      })
      return
    }
    setPendingAutonomous((current) => new Map(current).set(key, { agentId, choice }))
    openTodo(locatorOf(task))
  }

  /**
   * Add the answers to the check's questions to the task's details, then check
   * again (a waiting autonomous agent then starts, see the effect below).
   */
  const answer = async (task: TaskRecord, answers: SpecAnswer[]) => {
    const written = await writeFromView(task, (current) =>
      updateTask.mutateAsync({
        projectId: current.projectId,
        relPath: current.relPath,
        expectedRevision: current.revision,
        selector: selectorFor(current),
        details: withAnswers(current.details, answers),
      }),
    )
    await refresh()
    const updated = written.task as TaskRecord
    await checkTask(updated, updated.details, false)
  }

  // A waiting autonomous agent starts once its item's check passes, however it passed
  // (answers, an edit and Check again, or an automatic check).
  useEffect(() => {
    for (const [key, waiting] of pendingAutonomous) {
      const ready = tasks.find(
        (candidate) => checkKeyOf(candidate) === key && candidate.check?.state === "ready",
      )
      if (!ready) continue
      setPendingAutonomous((current) => {
        const next = new Map(current)
        next.delete(key)
        return next
      })
      void autonomous(ready, waiting.agentId, waiting.choice).catch((cause: unknown) =>
        setShortcutError(cause instanceof Error ? cause.message : String(cause)),
      )
    }
  })

  /** Pick a file and attach it to the task (copied into the attachments folder and added to its resources). */
  const attach = async (task: TaskRecord) => {
    const sourcePath = await client.system.pickFile.mutate()
    if (!sourcePath) return
    await writeFromView(task, (current) =>
      attachFile.mutateAsync({
        projectId: current.projectId,
        relPath: current.relPath,
        expectedRevision: current.revision,
        selector: selectorFor(current),
        sourcePath,
      }),
    )
  }

  /** Add a web link or a path to the task's resources (in the Settings > Tasks style). */
  const addResourceTo = async (task: TaskRecord, target: string, label: string) => {
    await writeFromView(task, (current) =>
      addResource.mutateAsync({
        projectId: current.projectId,
        relPath: current.relPath,
        expectedRevision: current.revision,
        selector: selectorFor(current),
        target,
        label,
      }),
    )
  }

  /** Add a planned sub-task under the open task. */
  const addSubTaskTo = async (task: TaskRecord, title: string) => {
    await writeFromView(task, (current) =>
      addSubTask.mutateAsync({
        projectId: current.projectId,
        relPath: current.relPath,
        expectedRevision: current.revision,
        selector: selectorFor(current),
        title,
      }),
    )
  }

  /**
   * Mark a sub-task listed in the open task's view done, or planned again. It runs
   * after the view's other writes, from the sub-task as the list is read then (an
   * earlier write may have changed the file); the list is read again before it
   * resolves, so the next write starts from the task as listed.
   */
  const toggleSubTask = async (subTask: TaskRecord) => {
    const run = viewWrites.current.then(async () => {
      const listed = await queryClient.fetchQuery({
        ...trpc.science.tasks.list.queryOptions(),
        staleTime: 0,
      })
      const current = findTask(listed.tasks as TaskRecord[], locatorOf(subTask))
      if (!current) throw new Error(`"${subTask.title}" is no longer in the TODO file`)
      await updateTask.mutateAsync({
        projectId: current.projectId,
        relPath: current.relPath,
        expectedRevision: current.revision,
        selector: selectorFor(current),
        status: subTask.status === "done" ? "planned" : "done",
      })
      lastViewWrite.current = null
    })
    viewWrites.current = run.catch(() => undefined)
    await run
  }

  const shownTask = openTask ? findTask(tasks, openTask) : null
  const reviewedTask = reviewing ? findTask(tasks, reviewing) : null
  const shownSubTasks = shownTask
    ? tasks.filter((candidate) => candidate.parentKey === shownTask.key)
    : []
  const shownParent =
    shownTask?.parentKey != null
      ? (tasks.find((candidate) => candidate.key === shownTask.parentKey) ?? null)
      : null
  const switchViewMode = () => {
    setForcePanel(false)
    // The panel goes back to Sessions when the task leaves it for the pop-up.
    if (viewMode === "panel" && panel.documentsTab === TODO_TAB_ID) setDocumentsTab(SESSIONS_TAB_ID)
    updateEditor.mutate({ taskViewMode: viewMode === "panel" ? "popup" : "panel" })
  }
  // The open task's view, or a notice when the task left the TODO file.
  const todoContent = shownTask ? (
    <TodoView
      task={shownTask}
      source={
        sources.find(
          (source) =>
            source.projectId === shownTask.projectId && source.relPath === shownTask.relPath,
        ) ?? null
      }
      agents={agents.data ?? []}
      defaultAgentId={readDefaultAgentId()}
      userName={userName}
      priorityFormat={priorityFormat}
      busy={busy}
      error={error}
      mode={viewMode}
      onSwitchMode={centralSession ? null : switchViewMode}
      onClose={closeTodo}
      onUpdate={updateFields}
      onMoveToHeading={moveToHeading}
      onDelete={async (task) => {
        if (confirmSubtaskDelete && subTaskCount(task) > 0) setPendingDelete(task)
        else await removeAndClose(task)
      }}
      onAttachFile={attach}
      pullRequest={pullRequestOf(pullRequests, taskSessions, shownTask)}
      onAddResource={addResourceTo}
      fileTasks={tasks.filter(
        (candidate) =>
          candidate.projectId === shownTask.projectId && candidate.relPath === shownTask.relPath,
      )}
      onBuild={build}
      onAgent={agentHere}
      onAutonomous={autonomous}
      onCheck={(task, force) => void checkTask(task, task.details, force)}
      checking={checkingKeys.has(checkKeyOf(shownTask))}
      pendingAutonomous={pendingAutonomous.has(checkKeyOf(shownTask))}
      onAnswer={answer}
      onReview={
        shownTask.status === "review" || sessionOfTask(taskSessions, shownTask)
          ? (task) => setReviewing(locatorOf(task))
          : null
      }
      subTasks={shownSubTasks}
      parent={shownParent}
      onOpenTask={(task) => openTodo(locatorOf(task))}
      onAddSubTask={addSubTaskTo}
      onToggleSubTask={toggleSubTask}
    />
  ) : (
    <div
      data-testid="todo-view-missing"
      className="grid min-h-0 flex-1 place-items-center p-8 text-center text-sm"
    >
      <div className="flex flex-col items-center gap-3">
        <p>{t("This task is no longer in the TODO file.")}</p>
        <Button variant="outline" size="sm" onClick={closeTodo}>
          {t("Close")}
        </Button>
      </div>
    </div>
  )

  return (
    <ScienceTabShell
      layout="cards"
      testId="science-tasks"
      title={t("Tasks")}
      subtitle={t("Project tasks")}
      actions={
        <>
          <TasksMarkdownSwitch
            markdown={showMarkdown && !centralSession}
            disabled={markdownFile === null}
            onChange={(markdown) => void switchMarkdown(markdown)}
          />
          <HeaderShortcuts
            view="tasks"
            projectId={selectedSource?.projectId ?? null}
            picker={
              <ProjectPicker
                testId="tasks-project-select"
                label={t("Project filter")}
                help={t("Filter tasks by project")}
                value={selectedProjectId}
                projects={sources.map((source) => ({
                  id: source.projectId,
                  name: source.projectName,
                }))}
                allLabel={t("All projects")}
                onChange={chooseProject}
              />
            }
            builtins={[
              {
                id: "research-diary",
                label: t("Research journal"),
                node: (
                  <SciencePanelDiaryButton
                    testId="tasks-research-diary"
                    panel={panel}
                    disabled={!selectedSource}
                  />
                ),
              },
            ]}
            onError={setShortcutError}
            onSkillSessionStarted={(session) =>
              selectedSource
                ? setSessionRequest({
                    projectId: selectedSource.projectId,
                    pane: {
                      kind: "agent",
                      sessionId: session.sessionId,
                      label: session.label,
                      wsKind: session.kind,
                      launch: { type: "agent", agentId: session.agentId, workspaceMode: "policy" },
                    },
                  })
                : undefined
            }
          />
          <OpenTasksWindowButton
            projectId={selectedProjectId || null}
            machineId={machineId}
            onError={setShortcutError}
          />
        </>
      }
    >
      {/* The board and the right panel are separate rounded cards, 12px apart. */}
      <div ref={row.rowRef} className="flex min-h-0 flex-1 gap-3 overflow-hidden">
        {centralSession ? (
          <TaskSessionCard
            key={centralSession.sessionId}
            sessionId={centralSession.sessionId}
            title={
              (findTask(tasks, centralSession.task) ?? null)?.title ?? centralSession.task.title
            }
            agentLabel={agentLabel(centralSession.agentId)}
            agents={agents.data ?? []}
            onStarted={(agentId, result) =>
              showInProject({ ...centralSession, ...result, agentId }, agentLabel(agentId))
            }
            onShowInProject={() =>
              showInProject(
                centralSession,
                findTask(tasks, centralSession.task)?.title ?? centralSession.task.title,
              )
            }
            onClose={() => setCentralSession(null)}
          />
        ) : null}
        {showMarkdown && markdownFile ? (
          <TasksMarkdown
            hidden={centralSession !== null}
            key={`${markdownFile.projectId}:${markdownFile.relPath}`}
            ref={markdownRef}
            projectId={markdownFile.projectId}
            relPath={markdownFile.relPath}
          />
        ) : null}
        <div
          data-testid="tasks-board"
          hidden={centralSession !== null || showMarkdown}
          className={
            centralSession || showMarkdown
              ? "hidden"
              : "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border"
          }
        >
          {listing.isLoading ? (
            <div className="grid min-h-0 flex-1 place-items-center text-muted-foreground text-sm">
              {t("Loading tasks…")}
            </div>
          ) : (
            <>
              {sources
                .filter(
                  (source) =>
                    source.state !== "ready" &&
                    (!selectedProjectId || source.projectId === selectedProjectId),
                )
                .map((source) => (
                  <div
                    key={source.projectId}
                    data-testid={`tasks-source-choice-${source.projectId}`}
                    className="border-border border-b px-4 py-3"
                  >
                    <p className="mb-2 text-sm">
                      {t("Choose a task file for {project}").replace(
                        "{project}",
                        source.projectName,
                      )}
                    </p>
                    <ProjectMarkdownChoice
                      projectId={source.projectId}
                      kind="tasks"
                      currentPath={source.relPath}
                    />
                  </div>
                ))}
              <IssueSyncErrors
                tasks={tasks.filter(
                  (task) => !selectedProjectId || task.projectId === selectedProjectId,
                )}
              />
              <TasksWorkspace
                tasks={tasks}
                sources={sources}
                projectId={selectedProjectId}
                agents={agents.data ?? []}
                defaultAgentId={readDefaultAgentId()}
                busy={busy}
                error={error}
                priorityFormat={priorityFormat}
                onCreate={create}
                onUpdate={update}
                onOpen={(task) => openTodo(locatorOf(task))}
                onOpenInPanel={(task) => {
                  openTodo(locatorOf(task))
                  setForcePanel(true)
                }}
                onNewTask={(status) => {
                  openTodo(null)
                  setCreating(status)
                  setPanelCollapsed(false)
                  setDocumentsTab(TODO_TAB_ID)
                }}
                onMove={move}
                onRun={run}
                taskSessions={taskSessions}
                pullRequests={pullRequests}
                onAgent={agentHere}
                onAutonomous={autonomous}
                onShowSession={showSession}
                onReview={(task) => setReviewing(locatorOf(task))}
                toolbarEnd={
                  selectedSource?.state === "ready" ? (
                    <ImportIssuesButton
                      key={selectedSource.projectId}
                      projectId={selectedSource.projectId}
                      onError={setImportError}
                    />
                  ) : null
                }
                displayFields={displayFields}
                onDisplayFieldsChange={changeDisplayFields}
                displaySaving={updateEditor.isPending}
                swimlanes={swimlanes}
                onSwimlanesChange={changeSwimlanes}
                splitByState={splitByState}
                onSplitByStateChange={changeSplitByState}
                runningAgents={runningAgents}
                autoLinks={autoLinks}
                onLinkAgent={linkAgent}
              />
            </>
          )}
        </div>
        <SciencePanelCollapsedBar testId="tasks-collapsed-bar" panel={panel} />
        <ScienceSessionPanel
          view="tasks"
          panel={panel}
          width={row.width}
          project={
            selectedSource
              ? { id: selectedSource.projectId, name: selectedSource.projectName }
              : null
          }
          openSession={sessionRequest}
          onSessionOpened={clearSessionRequest}
          taskTab={
            creating
              ? {
                  id: TODO_TAB_ID,
                  label: t("New task"),
                  description: t("Create a task in a project's TODO Markdown"),
                  content: (
                    <NewTaskPanel
                      sources={sources.filter(
                        (source) => source.state === "ready" || source.state === "missing",
                      )}
                      initialProjectId={selectedProjectId}
                      initialStatus={creating}
                      format={priorityFormat}
                      busy={busy}
                      onClose={closeTodo}
                      onSave={async (projectId, relPath, draft) => {
                        await create(projectId, relPath, draft, null)
                        closeTodo()
                      }}
                    />
                  ),
                  onClose: closeTodo,
                }
              : openTask && viewMode === "panel"
                ? {
                    id: TODO_TAB_ID,
                    label: shownTask?.title ?? openTask.title,
                    description: t("The task opened from the list or board."),
                    content: todoContent,
                    onClose: closeTodo,
                  }
                : null
          }
        />
      </div>
      {openTask && viewMode === "popup" ? (
        <TodoPopup label={shownTask?.title ?? openTask.title} onClose={closeTodo}>
          {todoContent}
        </TodoPopup>
      ) : null}
      {reviewedTask ? (
        <ReviewView
          key={reviewedTask.key}
          task={reviewedTask}
          session={sessionOfTask(taskSessions, reviewedTask)}
          parts={settings.data?.editor.reviewParts ?? DEFAULT_EDITOR_SETTINGS.reviewParts}
          busy={busy}
          error={updateTask.error?.message ?? null}
          onApprove={() => approve(reviewedTask)}
          onSendBack={(note, toAgent) =>
            sendBack(reviewedTask, sessionOfTask(taskSessions, reviewedTask), note, toAgent)
          }
          onOpenFile={(relPath) => {
            setReviewing(null)
            setPendingOpenFile(reviewedTask.projectId, relPath)
            void navigate(projectRoute(machineId, reviewedTask.projectId))
          }}
          onClose={() => setReviewing(null)}
        />
      ) : null}
      {pendingDelete ? (
        <DeleteTaskDialog
          title={pendingDelete.title}
          subTaskCount={subTaskCount(pendingDelete)}
          onCancel={() => setPendingDelete(null)}
          onConfirm={(remember) => {
            setPendingDelete(null)
            if (remember) updateEditor.mutate({ confirmSubtaskDelete: false })
            void removeAndClose(pendingDelete).catch((cause: unknown) =>
              console.warn("Task delete failed:", cause),
            )
          }}
        />
      ) : null}
    </ScienceTabShell>
  )
}

/** A notice when linked GitHub issues could not sync: how many, and the first reason. */
function IssueSyncErrors({ tasks }: { tasks: TaskRecord[] }) {
  const t = useTranslate()
  const failed = tasks.filter((task) => task.issueSync?.error)
  const first = failed[0]
  if (!first) return null
  return (
    <div
      data-testid="tasks-issue-sync-error"
      className="border-destructive/30 border-b bg-destructive/10 px-4 py-2 text-destructive text-xs"
    >
      {t("{count} linked GitHub issues could not sync").replace("{count}", String(failed.length))}:
      #{first.issue} {first.issueSync?.error}
    </div>
  )
}
