import {
  DEFAULT_TASK_DISPLAY_FIELDS,
  DEFAULT_TASK_PRIORITY_FORMAT,
  DEFAULT_TASK_SWIMLANES,
} from "@pi-lab/local-db/editor-settings"
import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { setInterfaceLanguage } from "../../../../../i18n/language"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient } from "../../../../../test/fakeTrpcClient"
import {
  NewTaskPanel,
  type TaskRecord,
  type TaskSessionInfo,
  type TaskSource,
  TasksWorkspace,
} from "./TasksWorkspace"

const sources: TaskSource[] = [
  {
    projectId: "p1",
    projectName: "Alpha",
    state: "ready",
    relPath: "TODO.md",
    path: "/repo/TODO.md",
    candidates: ["TODO.md"],
    revision: "sha256:one",
    headings: [
      { key: "heading:0", label: "TODO", path: ["TODO"] },
      { key: "heading:10", label: "Implementation", path: ["TODO", "Implementation"] },
      { key: "heading:80", label: "Later", path: ["TODO", "Later"] },
    ],
    boardHeadings: [
      { key: "heading:10", label: "Implementation", path: ["TODO", "Implementation"] },
      { key: "heading:80", label: "Later", path: ["TODO", "Later"] },
    ],
  },
  {
    projectId: "p2",
    projectName: "Beta",
    state: "ready",
    relPath: "TODO.md",
    path: "/repo/TODO.md",
    candidates: ["TODO.md"],
    revision: "sha256:two",
    headings: [{ key: "heading:40", label: "Experiments", path: ["TODO", "Experiments"] }],
    boardHeadings: [{ key: "heading:40", label: "Experiments", path: ["TODO", "Experiments"] }],
  },
  {
    projectId: "p3",
    projectName: "Gamma",
    state: "missing",
    relPath: null,
    path: null,
    candidates: [],
    revision: null,
    headings: [],
    boardHeadings: [],
  },
]

function task(overrides: Partial<TaskRecord> & Pick<TaskRecord, "key" | "title">): TaskRecord {
  return {
    id: null,
    projectId: "p1",
    projectName: "Alpha",
    relPath: "TODO.md",
    revision: "sha256:one",
    details: "",
    status: "planned",
    priority: null,
    labels: [],
    owner: null,
    rq: null,
    review: null,
    blocks: [],
    blockedBy: [],
    related: [],
    resources: [],
    heading: { key: "heading:10", label: "Implementation", path: ["TODO", "Implementation"] },
    boardHeadingKey: "heading:10",
    parentKey: null,
    source: { start: 20, end: 50, line: 4 },
    ...overrides,
  }
}

function renderWorkspace(overrides: Partial<ComponentProps<typeof TasksWorkspace>> = {}) {
  const props: ComponentProps<typeof TasksWorkspace> = {
    tasks: [
      task({ key: "one", title: "Build parser", labels: ["markdown"], priority: "high" }),
      task({
        key: "two",
        title: "Run benchmark",
        projectId: "p2",
        projectName: "Beta",
        relPath: "TODO.md",
        revision: "sha256:two",
        status: "wip",
        heading: { key: "heading:40", label: "Experiments", path: ["TODO", "Experiments"] },
        boardHeadingKey: "heading:40",
        source: { start: 60, end: 90, line: 8 },
      }),
    ],
    sources,
    projectId: "",
    agents: [
      { id: "claude-code", label: "Claude Code" },
      { id: "codex", label: "Codex" },
    ],
    defaultAgentId: "codex",
    onCreate: vi.fn(async () => {}),
    onUpdate: vi.fn(async () => {}),
    onOpen: vi.fn(),
    onOpenInPanel: vi.fn(),
    onNewTask: vi.fn(),
    priorityFormat: DEFAULT_TASK_PRIORITY_FORMAT,
    onMove: vi.fn(async () => {}),
    onRun: vi.fn(async () => {}),
    taskSessions: [],
    pullRequests: [],
    onAgent: vi.fn(async () => {}),
    onAutonomous: vi.fn(async () => {}),
    onShowSession: vi.fn(),
    onReview: vi.fn(),
    toolbarEnd: null,
    displayFields: DEFAULT_TASK_DISPLAY_FIELDS,
    onDisplayFieldsChange: vi.fn(),
    displaySaving: false,
    swimlanes: DEFAULT_TASK_SWIMLANES,
    onSwimlanesChange: vi.fn(),
    splitByState: false,
    onSplitByStateChange: vi.fn(),
    runningAgents: [],
    autoLinks: new Map(),
    onLinkAgent: vi.fn(async () => {}),
    ...overrides,
  }
  const client = createFakeTrpcClient({
    "agents.startOptions": () => ({
      models: [],
      branches: ["main"],
      currentBranch: "main",
      gitAvailable: true,
      workspaceMode: "main",
      model: null,
      effort: null,
    }),
  })
  const queryClient = new QueryClient()
  const rendered = render(<TasksWorkspace {...props} />, {
    wrapper: ({ children }) => (
      <AppProviders client={client} queryClient={queryClient}>
        {children}
      </AppProviders>
    ),
  })
  return { props, ...rendered }
}

/** Open the Display panel (Group by and the shown fields), unless it is open. */
function openDisplay() {
  if (!screen.queryByTestId("tasks-display-panel")) {
    fireEvent.click(screen.getByRole("button", { name: "Display" }))
  }
}

/** A session started for a task, as `sessions.taskSessions` lists it. */
function taskSession(overrides: Partial<TaskSessionInfo>): TaskSessionInfo {
  return {
    sessionId: "s1",
    projectId: "p1",
    workspaceId: "w1",
    agentId: "codex",
    taskRelPath: "TODO.md",
    taskId: "t1",
    baseCommit: null,
    live: true,
    state: "working",
    waitingReason: null,
    createdAt: 1,
    ...overrides,
  }
}

describe("TasksWorkspace", () => {
  afterEach(() => setInterfaceLanguage("en"))

  test("a card's Assign to agent button starts the chosen agent on that task, in the chosen place", async () => {
    const onAgent = vi.fn(async () => {})
    renderWorkspace({ onAgent })
    const card = screen.getByTestId("task-card-frame-one")
    fireEvent.click(within(card).getByRole("button", { name: "Assign to agent" }))
    fireEvent.change(screen.getByLabelText("Agent to start"), { target: { value: "claude-code" } })
    fireEvent.click(screen.getByLabelText("New git worktree"))
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Start" }))
    await waitFor(() => expect(onAgent).toHaveBeenCalledTimes(1))
    expect(onAgent).toHaveBeenCalledWith(
      expect.objectContaining({ key: "one" }),
      "claude-code",
      "worktree",
      expect.objectContaining({ model: null, effort: null }),
    )
  })

  test("a card's Assign to agent menu starts an autonomous agent with the chosen agent, with no place to choose", async () => {
    const onAutonomous = vi.fn(async () => {})
    const onAgent = vi.fn(async () => {})
    renderWorkspace({ onAutonomous, onAgent })
    const card = screen.getByTestId("task-card-frame-one")
    fireEvent.click(within(card).getByRole("button", { name: "Assign to agent" }))
    expect((screen.getByLabelText("Supervised") as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByLabelText("Autonomous"))
    expect(screen.queryByLabelText("New git worktree")).toBeNull()
    fireEvent.change(screen.getByLabelText("Agent to start"), { target: { value: "claude-code" } })
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Start" }))
    await waitFor(() => expect(onAutonomous).toHaveBeenCalledTimes(1))
    expect(onAutonomous).toHaveBeenCalledWith(
      expect.objectContaining({ key: "one" }),
      "claude-code",
      expect.objectContaining({ model: null, effort: null }),
    )
    expect(onAgent).not.toHaveBeenCalled()
  })

  test("cards mark items ready to hand off or needing input, and unchecked items have no mark", () => {
    const check = (state: "ready" | "needs-input") => ({
      state,
      questions: [],
      error: null,
      checkedAt: 1,
    })
    renderWorkspace({
      tasks: [
        task({ key: "one", title: "Ready one", check: check("ready") }),
        task({ key: "two", title: "Unclear one", check: check("needs-input") }),
        task({ key: "four", title: "Unchecked one", check: null }),
      ],
      displayFields: [...DEFAULT_TASK_DISPLAY_FIELDS, "specCheck"],
    })
    const mark = (key: string) =>
      within(screen.getByTestId(`task-card-frame-${key}`)).queryByTestId("task-spec-mark")
    expect(mark("one")?.getAttribute("aria-label")).toBe("Ready to hand off")
    expect(mark("two")?.textContent).toBe("Needs input")
    expect(mark("four")).toBeNull()
  })

  test("a card with a running agent session pulses its bar, and the agent's initials open the session", () => {
    const onShowSession = vi.fn()
    const working = taskSession({ taskId: "t1" })
    renderWorkspace({
      tasks: [
        task({ key: "one", id: "t1", title: "Build parser" }),
        task({ key: "gone", id: "t2", title: "Old work", source: { start: 60, end: 90, line: 8 } }),
      ],
      taskSessions: [
        working,
        taskSession({ sessionId: "s2", taskId: "t2", live: false, state: "exited" }),
      ],
      onShowSession,
    })
    const frame = screen.getByTestId("task-card-frame-one")
    const running = within(frame).getByTestId("task-agent-running")
    expect(running.getAttribute("data-state")).toBe("working")
    expect(within(frame).getByTestId("task-worked-on-bar").className).toContain(
      "motion-safe:animate-pulse",
    )
    const gone = screen.getByTestId("task-card-frame-gone")
    expect(within(gone).queryByTestId("task-agent-running")).toBeNull()
    expect(within(gone).queryByTestId("task-worked-on-bar")).toBeNull()
    fireEvent.click(running)
    expect(onShowSession).toHaveBeenCalledWith(expect.objectContaining({ key: "one" }), working)
  })

  test("shows task controls in the selected interface language", () => {
    setInterfaceLanguage("es")
    renderWorkspace()
    expect(screen.getByRole("button", { name: "Nueva tarea" })).toBeTruthy()
  })

  test("shows a known task validation error in the selected language", () => {
    setInterfaceLanguage("es")
    renderWorkspace({ error: "TODO Markdown changed since it was loaded" })
    expect(screen.getByText("El Markdown de TODO cambió desde que se cargó")).toBeTruthy()
  })

  test("defaults to the Kanban board", () => {
    renderWorkspace()
    expect(screen.getByTestId("tasks-heading-board")).toBeTruthy()
    expect(screen.queryByTestId("tasks-list")).toBeNull()
  })

  test("the list view is a searchable all-project list", () => {
    renderWorkspace()
    fireEvent.click(screen.getByRole("button", { name: "List view" }))
    expect(screen.getByTestId("tasks-list")).toBeTruthy()
    expect(screen.getAllByTestId("task-row")).toHaveLength(2)

    fireEvent.change(screen.getByTestId("tasks-search"), { target: { value: "rnbch" } })
    expect(screen.getAllByTestId("task-row")).toHaveLength(1)
    expect(screen.getByText("Run benchmark")).toBeTruthy()
  })

  test("hides completed tasks by default and reveals them with the show-done toggle", () => {
    renderWorkspace({
      tasks: [
        task({ key: "planned", title: "Still planned" }),
        task({ key: "complete", title: "Already complete", status: "done" }),
      ],
    })

    expect(screen.getByText("Still planned")).toBeTruthy()
    expect(screen.queryByText("Already complete")).toBeNull()
    expect(screen.queryByRole("button", { name: "Show done" })).toBeNull()
    openDisplay()
    expect(screen.getByRole("button", { name: "Show done" }).getAttribute("aria-pressed")).toBe(
      "false",
    )
    expect(
      screen.getByRole("button", { name: "Show done" }).querySelector(".lucide-eye"),
    ).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Show done" }))

    expect(screen.getByText("Already complete")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Hide done" }).getAttribute("aria-pressed")).toBe(
      "true",
    )
    expect(
      screen.getByRole("button", { name: "Hide done" }).querySelector(".lucide-eye-off"),
    ).toBeTruthy()
  })

  test("optionally clusters the list project-first by nearest Markdown heading", () => {
    renderWorkspace({
      tasks: [
        task({ key: "one", title: "Build parser" }),
        task({
          key: "two",
          title: "Write notes",
          heading: { key: "heading:80", label: "Later", path: ["TODO", "Later"] },
          boardHeadingKey: "heading:80",
          source: { start: 90, end: 110, line: 10 },
        }),
        task({
          key: "three",
          title: "Loose task",
          heading: null,
          boardHeadingKey: null,
          source: { start: 120, end: 140, line: 12 },
        }),
        task({
          key: "four",
          title: "Run benchmark",
          projectId: "p2",
          projectName: "Beta",
          relPath: "TODO.md",
          revision: "sha256:two",
          heading: { key: "heading:40", label: "Experiments", path: ["TODO", "Experiments"] },
          boardHeadingKey: "heading:40",
          source: { start: 60, end: 90, line: 8 },
        }),
      ],
    })

    fireEvent.click(screen.getByRole("button", { name: "List view" }))
    expect(screen.getByTestId("tasks-list")).toBeTruthy()
    expect(screen.queryByTestId("tasks-heading-list")).toBeNull()

    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by headings" }))

    expect(screen.getByTestId("tasks-heading-list")).toBeTruthy()
    expect(screen.getAllByTestId("task-list-project").map((node) => node.textContent)).toEqual([
      expect.stringContaining("Alpha"),
      expect.stringContaining("Beta"),
    ])
    expect(screen.getAllByTestId("task-list-heading").map((node) => node.textContent)).toEqual([
      "TODO / Implementation",
      "TODO / Later",
      "Ungrouped",
      "TODO / Experiments",
    ])
    expect(screen.getAllByTestId("task-row").map((node) => node.textContent)).toEqual([
      expect.stringContaining("Build parser"),
      expect.stringContaining("Write notes"),
      expect.stringContaining("Loose task"),
      expect.stringContaining("Run benchmark"),
    ])

    fireEvent.click(screen.getByRole("button", { name: "No grouping" }))
    expect(screen.getByTestId("tasks-list")).toBeTruthy()
  })

  test("switches between heading and status-grouped Kanban views", () => {
    renderWorkspace()
    fireEvent.click(screen.getByRole("button", { name: "List view" }))
    const toolbarControls = screen.getByTestId("tasks-toolbar-controls")
    expect(screen.queryByText("Group by")).toBeNull()
    openDisplay()
    expect(within(toolbarControls).getByRole("group", { name: "Grouping" })).toBeTruthy()
    expect(within(toolbarControls).getByRole("button", { name: "List view" })).toBeTruthy()
    expect(within(toolbarControls).getByRole("button", { name: "Kanban view" })).toBeTruthy()
    expect(within(toolbarControls).getByRole("button", { name: "No grouping" })).toBeTruthy()
    expect(within(toolbarControls).getByRole("button", { name: "Group by headings" })).toBeTruthy()
    expect(
      within(toolbarControls).getByRole("button", { name: "No grouping" }).getAttribute("title"),
    ).toBe("Show all tasks in one flat list")
    expect(
      within(toolbarControls)
        .getByRole("button", { name: "Group by headings" })
        .getAttribute("title"),
    ).toBe("Organize tasks using the TODO Markdown headings")
    expect(
      within(toolbarControls).getByRole("button", { name: "List view" }).getAttribute("title"),
    ).toBe("Show tasks as compact rows")
    expect(
      within(toolbarControls).getByRole("button", { name: "Kanban view" }).getAttribute("title"),
    ).toBe("Show tasks as draggable columns")

    fireEvent.click(screen.getByRole("button", { name: "Kanban view" }))
    expect(screen.getByTestId("tasks-heading-board")).toBeTruthy()
    expect(screen.getByText("TODO / Implementation")).toBeTruthy()
    expect(screen.getByText("TODO / Experiments")).toBeTruthy()
    expect(screen.getByText("TODO / Later")).toBeTruthy()
    expect(screen.queryByRole("heading", { name: /^TODO$/ })).toBeNull()

    expect(within(toolbarControls).getByRole("button", { name: "Group by Kanban" })).toBeTruthy()
    expect(
      within(toolbarControls)
        .getByRole("button", { name: "Group by Kanban" })
        .getAttribute("title"),
    ).toBe("Organize tasks into Todo, In Progress, and Done")
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))
    expect(screen.getByTestId("tasks-status-board")).toBeTruthy()
    for (const heading of ["Todo", "In Progress", "Done"]) {
      expect(screen.getByRole("heading", { name: heading })).toBeTruthy()
    }
  })

  test("limits large heading boards to four selected columns and supports hide and restore", () => {
    const alphaSource = sources.find((source) => source.projectId === "p1")
    if (!alphaSource) throw new Error("Alpha source fixture missing")
    const headingSource: TaskSource = {
      ...alphaSource,
      headings: [
        { key: "h1", label: "One", path: ["TODO", "One"] },
        { key: "h2", label: "Two", path: ["TODO", "Two"] },
        { key: "h3", label: "Three", path: ["TODO", "Three"] },
        { key: "h4", label: "Four", path: ["TODO", "Four"] },
        { key: "h5", label: "Five", path: ["TODO", "Five"] },
        { key: "h6", label: "Six", path: ["TODO", "Six"] },
      ],
      boardHeadings: [
        { key: "h1", label: "One", path: ["TODO", "One"] },
        { key: "h2", label: "Two", path: ["TODO", "Two"] },
        { key: "h3", label: "Three", path: ["TODO", "Three"] },
        { key: "h4", label: "Four", path: ["TODO", "Four"] },
        { key: "h5", label: "Five", path: ["TODO", "Five"] },
        { key: "h6", label: "Six", path: ["TODO", "Six"] },
      ],
    }
    renderWorkspace({
      sources: [headingSource],
      tasks: [
        task({
          key: "hidden-five",
          title: "Task in hidden heading",
          heading: { key: "h5", label: "Five", path: ["TODO", "Five"] },
          boardHeadingKey: "h5",
        }),
      ],
    })
    fireEvent.click(screen.getByRole("button", { name: "Kanban view" }))

    const project = screen.getByTestId("tasks-heading-project")
    expect(within(project).getAllByTestId("board-column")).toHaveLength(4)
    expect(within(project).queryByRole("group", { name: "TODO / Five" })).toBeNull()
    const fullPicker = within(project).getByRole("button", {
      name: "Restore hidden columns for Alpha (2 hidden, 1 task in hidden columns)",
    })
    expect(fullPicker.querySelector(".lucide-eye-off")).toBeTruthy()
    fireEvent.click(fullPicker)
    expect(
      (
        within(project).getByRole("menuitemcheckbox", {
          name: "Show TODO / Five column (1 task)",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true)
    fireEvent.click(fullPicker)

    fireEvent.click(within(project).getByRole("button", { name: "Hide TODO / One column" }))
    expect(within(project).getAllByTestId("board-column")).toHaveLength(3)

    fireEvent.click(
      within(project).getByRole("button", {
        name: "Restore hidden columns for Alpha (3 hidden, 1 task in hidden columns)",
      }),
    )
    fireEvent.click(
      within(project).getByRole("menuitemcheckbox", {
        name: "Show TODO / Five column (1 task)",
      }),
    )

    expect(within(project).queryByRole("group", { name: "TODO / One" })).toBeNull()
    expect(within(project).getByRole("group", { name: "TODO / Five" })).toBeTruthy()
    // A click outside the open column menu closes it.
    expect(within(project).getByRole("menu")).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(within(project).queryByRole("menu")).toBeNull()
  })

  test("the board by headings names its projects only when several are shown", () => {
    const { unmount } = renderWorkspace({ projectId: "" })
    fireEvent.click(screen.getByRole("button", { name: "Kanban view" }))
    const names = () =>
      screen
        .getAllByTestId("tasks-heading-project")
        .map((board) => within(board).queryByRole("heading", { level: 2 })?.textContent ?? null)
    expect(names()).toEqual(["Alpha", "Beta"])
    unmount()

    // One project is chosen in the toolbar: its board shows only the column picker.
    renderWorkspace({ projectId: "p1" })
    fireEvent.click(screen.getByRole("button", { name: "Kanban view" }))
    expect(names()).toEqual([null])
    expect(screen.getByRole("button", { name: /^Choose columns for Alpha/ })).toBeTruthy()
  })

  test("shows four Kanban lanes by default and maps existing statuses without rewriting them", () => {
    const onMove = vi.fn(async () => {})
    const planned = task({ key: "planned-stage", title: "Plain todo", status: "planned" })
    const backlog = task({ key: "backlog-stage", title: "Legacy backlog", status: "backlog" })
    const inProgress = task({ key: "wip-stage", title: "Active work", status: "wip" })
    const review = task({ key: "review-stage", title: "Checked work", status: "review" })
    const done = task({ key: "done-stage", title: "Finished work", status: "done" })
    renderWorkspace({ tasks: [planned, backlog, inProgress, review, done], onMove })
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Show done" }))
    fireEvent.click(screen.getByRole("button", { name: "Kanban view" }))
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))

    const todoLane = screen.getByRole("group", { name: "Todo" })
    const progressLane = screen.getByRole("group", { name: "In Progress" })
    const reviewLane = screen.getByRole("group", { name: "Review" })
    const doneLane = screen.getByRole("group", { name: "Done" })
    expect(within(todoLane).getByText("Plain todo")).toBeTruthy()
    expect(within(todoLane).getByText("Legacy backlog")).toBeTruthy()
    expect(within(progressLane).getByText("Active work")).toBeTruthy()
    expect(within(progressLane).queryByText("Checked work")).toBeNull()
    expect(within(reviewLane).getByText("Checked work")).toBeTruthy()
    expect(within(doneLane).getByText("Finished work")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /stage columns/i })).toBeNull()
    expect(screen.queryByRole("button", { name: "Hide Todo column" })).toBeNull()

    fireEvent.dragStart(within(progressLane).getByTestId("task-card"))
    fireEvent.dragOver(todoLane)
    fireEvent.drop(todoLane)
    expect(onMove).toHaveBeenCalledWith(inProgress, { kind: "status", status: "planned" })
    // A task waiting for review dropped on In Progress goes back to WIP.
    fireEvent.dragStart(within(reviewLane).getByTestId("task-card"))
    fireEvent.dragOver(progressLane)
    fireEvent.drop(progressLane)
    expect(onMove).toHaveBeenLastCalledWith(review, { kind: "status", status: "wip" })
  })

  test("Display shows a checkbox per board column; a hidden column's tasks show in the column before it", () => {
    const onDisplayFieldsChange = vi.fn()
    const planned = task({ key: "planned-stage", title: "Plain todo", status: "planned" })
    const inProgress = task({ key: "wip-stage", title: "Active work", status: "wip" })
    const review = task({ key: "review-stage", title: "Checked work", status: "review" })
    const shown = DEFAULT_TASK_DISPLAY_FIELDS.filter((field) => field !== "columnReview")
    const { rerender, props } = renderWorkspace({
      tasks: [planned, inProgress, review],
      displayFields: shown,
      onDisplayFieldsChange,
    })
    fireEvent.click(screen.getByRole("button", { name: "Kanban view" }))
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))

    // Review hidden: its tasks show inside In Progress.
    expect(screen.queryByRole("group", { name: "Review" })).toBeNull()
    const progressLane = screen.getByRole("group", { name: "In Progress" })
    expect(within(progressLane).getByText("Checked work")).toBeTruthy()

    const columns = screen.getByRole("group", { name: "Board columns" })
    const box = (name: string) =>
      within(columns).getByRole("checkbox", { name }) as HTMLInputElement
    expect(["Todo", "In Progress", "Review", "Done"].map((name) => box(name).checked)).toEqual([
      true,
      true,
      false,
      true,
    ])
    fireEvent.click(box("Review"))
    expect(onDisplayFieldsChange).toHaveBeenLastCalledWith(DEFAULT_TASK_DISPLAY_FIELDS)

    // Todo hidden too: there is no column before it, so its tasks show in the first shown one.
    rerender(
      <TasksWorkspace {...props} displayFields={shown.filter((field) => field !== "columnTodo")} />,
    )
    expect(screen.queryByRole("group", { name: "Todo" })).toBeNull()
    expect(
      within(screen.getByRole("group", { name: "In Progress" })).getByText("Plain todo"),
    ).toBeTruthy()

    // The last shown column can't be hidden.
    rerender(<TasksWorkspace {...props} displayFields={["id", "columnDone"]} />)
    expect(box("Done").checked).toBe(true)
    expect(box("Done").disabled).toBe(true)
    expect(box("Todo").disabled).toBe(false)
    expect(
      within(screen.getByRole("group", { name: "Done" })).getByText("Active work"),
    ).toBeTruthy()
  })

  test("renders all four Kanban lanes when there are no tasks", () => {
    renderWorkspace({ tasks: [] })
    fireEvent.click(screen.getByRole("button", { name: "Kanban view" }))
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))

    expect(screen.queryByTestId("tasks-empty")).toBeNull()
    expect(screen.getByTestId("tasks-status-board")).toBeTruthy()
    for (const heading of ["Todo", "In Progress", "Review", "Done"]) {
      expect(screen.getByRole("group", { name: heading })).toBeTruthy()
    }
  })

  test("keeps heading selections when Markdown edits shift revision-local heading keys", () => {
    const alphaSource = sources.find((source) => source.projectId === "p1")
    if (!alphaSource) throw new Error("Alpha source fixture missing")
    const sourceBefore: TaskSource = {
      ...alphaSource,
      headings: [
        { key: "heading:10", label: "One", path: ["TODO", "One"] },
        { key: "heading:20", label: "Two", path: ["TODO", "Two"] },
      ],
      boardHeadings: [
        { key: "heading:10", label: "One", path: ["TODO", "One"] },
        { key: "heading:20", label: "Two", path: ["TODO", "Two"] },
      ],
    }
    const rendered = renderWorkspace({
      sources: [sourceBefore],
      tasks: [
        task({
          key: "stable-task",
          title: "Stable task",
          heading: { key: "heading:20", label: "Two", path: ["TODO", "Two"] },
          boardHeadingKey: "heading:20",
        }),
      ],
    })
    fireEvent.click(screen.getByRole("button", { name: "Kanban view" }))
    fireEvent.click(screen.getByRole("button", { name: "Hide TODO / One column" }))

    const sourceAfter: TaskSource = {
      ...sourceBefore,
      headings: [
        { key: "heading:100", label: "One", path: ["TODO", "One"] },
        { key: "heading:200", label: "Two", path: ["TODO", "Two"] },
      ],
      boardHeadings: [
        { key: "heading:100", label: "One", path: ["TODO", "One"] },
        { key: "heading:200", label: "Two", path: ["TODO", "Two"] },
      ],
    }
    rendered.rerender(
      <TasksWorkspace
        {...rendered.props}
        sources={[sourceAfter]}
        tasks={[
          task({
            key: "stable-task",
            title: "Stable task",
            heading: { key: "heading:200", label: "Two", path: ["TODO", "Two"] },
            boardHeadingKey: "heading:200",
          }),
        ]}
      />,
    )

    expect(screen.queryByRole("group", { name: "TODO / One" })).toBeNull()
    expect(screen.getByRole("group", { name: "TODO / Two" })).toBeTruthy()
    expect(screen.getByText("Stable task")).toBeTruthy()
  })

  test("list shows sub-tasks under their parent and drops nest, reorder, or leave", () => {
    const onMove = vi.fn(async () => {})
    const parent = task({ key: "parent", title: "Parent task" })
    const child = task({ key: "child", title: "Child task", parentKey: "parent" })
    const other = task({ key: "other", title: "Other task" })
    const hiddenParent = task({ key: "done-parent", title: "Finished parent", status: "done" })
    const orphan = task({ key: "orphan", title: "Open child", parentKey: "done-parent" })
    renderWorkspace({ tasks: [parent, child, other, hiddenParent, orphan], onMove })
    fireEvent.click(screen.getByRole("button", { name: "List view" }))

    const rows = screen.getAllByTestId("task-row")
    expect(rows.map((row) => row.dataset.subTask)).toEqual(["false", "true", "false", "false"])
    expect(within(rows[1] as HTMLElement).getByTestId("task-tree-line")).toBeTruthy()
    // A sub-task whose parent is not shown names its parent.
    expect(within(rows[3] as HTMLElement).getByTestId("task-parent-label").textContent).toBe(
      "Finished parent",
    )

    // The middle of a row nests the dragged task under it.
    fireEvent.dragStart(rows[2] as HTMLElement)
    fireEvent.dragOver(rows[0] as HTMLElement)
    fireEvent.drop(rows[0] as HTMLElement)
    expect(onMove).toHaveBeenLastCalledWith(other, {
      kind: "place",
      anchor: parent,
      position: "child",
    })

    // The end of the list makes a sub-task a task of its own. The end drop place
    // appears once the drag moves, not at drag start: rows must not shift under the
    // pointer while the drag starts.
    fireEvent.dragStart(rows[1] as HTMLElement)
    expect(screen.queryByTestId("task-list-end")).toBeNull()
    fireEvent.dragOver(rows[2] as HTMLElement)
    const end = screen.getByTestId("task-list-end")
    fireEvent.dragOver(end)
    fireEvent.drop(end)
    expect(onMove).toHaveBeenLastCalledWith(child, {
      kind: "place",
      anchor: other,
      position: "after",
    })
  })

  test("Kanban places sub-task cards under their parent and nests a card dropped on a card", () => {
    const onMove = vi.fn(async () => {})
    const parent = task({ key: "parent", title: "Parent task" })
    const child = task({ key: "child", title: "Child task", parentKey: "parent" })
    const active = task({
      key: "active",
      title: "Active child",
      status: "wip",
      parentKey: "parent",
    })
    const other = task({ key: "other", title: "Other task" })
    renderWorkspace({ tasks: [parent, child, active, other], onMove })
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))

    const todoLane = screen.getByRole("group", { name: "Todo" })
    const cards = within(todoLane).getAllByTestId("task-card")
    expect(cards.map((card) => card.dataset.subTask)).toEqual(["false", "true", "false"])
    expect(within(todoLane).getByTestId("task-tree-line")).toBeTruthy()
    // In another column than its parent, a sub-task names its parent.
    const progressLane = screen.getByRole("group", { name: "In Progress" })
    expect(within(progressLane).getByTestId("task-card-parent").textContent).toBe("› Parent task")

    fireEvent.dragStart(cards[2] as HTMLElement)
    fireEvent.dragOver(cards[0] as HTMLElement)
    fireEvent.drop(cards[0] as HTMLElement)
    expect(onMove).toHaveBeenLastCalledWith(other, {
      kind: "place",
      anchor: parent,
      position: "child",
    })

    // Dragged onto the empty part of its own column, a sub-task leaves its parent.
    fireEvent.dragStart(cards[1] as HTMLElement)
    fireEvent.dragOver(todoLane)
    fireEvent.drop(todoLane)
    expect(onMove).toHaveBeenLastCalledWith(child, {
      kind: "place",
      anchor: parent,
      position: "after",
    })
    expect(onMove).toHaveBeenCalledTimes(2)
  })

  test("creates a normal task in a missing project's canonical TODO.md", async () => {
    const onCreate = vi.fn(async () => {})
    render(
      <NewTaskPanel
        sources={sources}
        initialProjectId=""
        initialStatus="planned"
        format={DEFAULT_TASK_PRIORITY_FORMAT}
        busy={false}
        onClose={vi.fn()}
        onSave={onCreate}
      />,
    )

    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "p3" } })
    expect(screen.queryByLabelText("TODO file")).toBeNull()
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Write results" } })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        "p3",
        "TODO.md",
        expect.objectContaining({ title: "Write results", status: "planned" }),
      ),
    )
  })

  test("runs the configured default agent with an editable prompt", async () => {
    const onRun = vi.fn(async () => {})
    renderWorkspace({ onRun })
    fireEvent.click(screen.getByRole("button", { name: "List view" }))
    fireEvent.click(screen.getByRole("button", { name: "Run agent for Build parser" }))

    expect((screen.getByLabelText("Agent") as HTMLSelectElement).value).toBe("codex")
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Custom task prompt" } })
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Run agent" }))

    await waitFor(() =>
      expect(onRun).toHaveBeenCalledWith(
        expect.objectContaining({ key: "one" }),
        "codex",
        "Custom task prompt",
        "main",
        expect.objectContaining({ permissionMode: "approve-for-me" }),
      ),
    )
  })

  test("keeps a failed task draft open and reports the rejected action", async () => {
    const failure = new Error("TODO Markdown changed since it was loaded")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    render(
      <NewTaskPanel
        sources={sources}
        initialProjectId=""
        initialStatus="planned"
        format={DEFAULT_TASK_PRIORITY_FORMAT}
        busy={false}
        onClose={vi.fn()}
        onSave={vi.fn().mockRejectedValue(failure)}
      />,
    )
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Keep this draft" } })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(warn).toHaveBeenCalledWith("Task action failed:", failure))
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Keep this draft")
    warn.mockRestore()
  })
})

describe("Swimlanes on the board by status", () => {
  const on = { ...DEFAULT_TASK_SWIMLANES, on: true }
  /** The board by status, from the default Kanban view. */
  function statusBoard() {
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))
  }
  const lane = (name: string) => screen.getByRole("region", { name: `${name} lane` })

  test("Display has the toggle only with All projects and the board by status", () => {
    const onSwimlanesChange = vi.fn()
    const { rerender, props } = renderWorkspace({ onSwimlanesChange })
    openDisplay()
    // Board by headings: no toggle.
    expect(screen.queryByRole("checkbox", { name: "Swimlanes by project" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))
    fireEvent.click(screen.getByRole("checkbox", { name: "Swimlanes by project" }))
    expect(onSwimlanesChange).toHaveBeenLastCalledWith(on)
    // Off: today's mixed board, no lanes.
    expect(screen.queryByRole("region", { name: "Alpha lane" })).toBeNull()
    // A chosen project: no toggle and no lanes, even when saved on.
    rerender(<TasksWorkspace {...props} projectId="p1" swimlanes={on} />)
    expect(screen.queryByRole("checkbox", { name: "Swimlanes by project" })).toBeNull()
    expect(screen.queryByRole("region", { name: "Alpha lane" })).toBeNull()
  })

  test("one lane per project sharing the status columns; which projects get a lane", () => {
    const onSwimlanesChange = vi.fn()
    const { rerender, props } = renderWorkspace({ swimlanes: on, onSwimlanesChange })
    statusBoard()
    // Projects with tasks: Alpha and Beta, not Gamma.
    expect(screen.getAllByTestId("task-swimlane").map((row) => row.dataset.projectId)).toEqual([
      "p1",
      "p2",
    ])
    expect(within(lane("Alpha")).getByTestId("swimlane-open-count").textContent).toBe("1 open")
    expect(
      within(within(lane("Alpha")).getByRole("group", { name: "Alpha Todo" })).getByText(
        "Build parser",
      ),
    ).toBeTruthy()
    expect(
      within(within(lane("Beta")).getByRole("group", { name: "Beta In Progress" })).getByText(
        "Run benchmark",
      ),
    ).toBeTruthy()
    // The column headers are shared, once at the top.
    const headers = screen.getByTestId("swimlane-column-headers")
    expect(within(headers).getByText("Todo")).toBeTruthy()
    expect(within(headers).getByText("Done")).toBeTruthy()
    // The Board columns checkboxes apply to every lane.
    rerender(
      <TasksWorkspace
        {...props}
        swimlanes={on}
        displayFields={DEFAULT_TASK_DISPLAY_FIELDS.filter((field) => field !== "columnDone")}
      />,
    )
    expect(within(lane("Alpha")).queryByRole("group", { name: "Alpha Done" })).toBeNull()
    expect(within(lane("Beta")).queryByRole("group", { name: "Beta Done" })).toBeNull()

    // All projects: Gamma gets a lane that says it has no tasks.
    const panel = screen.getByTestId("tasks-display-panel")
    fireEvent.click(within(panel).getByRole("radio", { name: "All projects" }))
    expect(onSwimlanesChange).toHaveBeenLastCalledWith({ ...on, projects: "all" })
    rerender(<TasksWorkspace {...props} swimlanes={{ ...on, projects: "all" }} />)
    expect(screen.getAllByTestId("task-swimlane")).toHaveLength(3)
    expect(within(lane("Gamma")).getByText("No tasks")).toBeTruthy()

    // Chosen projects: a checkbox per project.
    rerender(
      <TasksWorkspace {...props} swimlanes={{ ...on, projects: "chosen", chosen: ["p2"] }} />,
    )
    expect(screen.getAllByTestId("task-swimlane").map((row) => row.dataset.projectId)).toEqual([
      "p2",
    ])
    const chosen = within(panel).getByRole("group", { name: "Projects in lanes" })
    expect(
      (within(chosen).getByRole("checkbox", { name: "Beta" }) as HTMLInputElement).checked,
    ).toBe(true)
    fireEvent.click(within(chosen).getByRole("checkbox", { name: "Gamma" }))
    expect(onSwimlanesChange).toHaveBeenLastCalledWith({
      ...on,
      projects: "chosen",
      chosen: ["p2", "p3"],
    })
  })

  test("a lane hides from its header and shows again from Display; it folds to one line", () => {
    const onSwimlanesChange = vi.fn()
    const { rerender, props } = renderWorkspace({ swimlanes: on, onSwimlanesChange })
    statusBoard()
    fireEvent.click(within(lane("Alpha")).getByRole("button", { name: "Hide Alpha lane" }))
    expect(onSwimlanesChange).toHaveBeenLastCalledWith({ ...on, hidden: ["p1"] })
    rerender(<TasksWorkspace {...props} swimlanes={{ ...on, hidden: ["p1"] }} />)
    expect(screen.queryByRole("region", { name: "Alpha lane" })).toBeNull()
    const hidden = within(screen.getByTestId("tasks-display-panel")).getByRole("group", {
      name: "Hidden lanes",
    })
    fireEvent.click(within(hidden).getByRole("button", { name: "Show Alpha lane" }))
    expect(onSwimlanesChange).toHaveBeenLastCalledWith({ ...on, hidden: [] })

    // Fold: a click on the header; a folded lane shows its header only.
    rerender(<TasksWorkspace {...props} swimlanes={on} />)
    const fold = within(lane("Beta")).getByRole("button", { name: /Beta/, expanded: true })
    fireEvent.click(fold)
    expect(onSwimlanesChange).toHaveBeenLastCalledWith({ ...on, folded: ["p2"] })
    rerender(<TasksWorkspace {...props} swimlanes={{ ...on, folded: ["p2"] }} />)
    expect(within(lane("Beta")).queryByRole("group", { name: "Beta In Progress" })).toBeNull()
    expect(within(lane("Beta")).getByTestId("swimlane-open-count").textContent).toBe("1 open")
    expect(within(lane("Beta")).getByRole("button", { name: /Beta/, expanded: false })).toBeTruthy()
  })

  test("Add task in a lane writes to that project's TODO file", async () => {
    const onCreate = vi.fn(async () => {})
    renderWorkspace({ swimlanes: on, onCreate })
    statusBoard()
    const column = within(lane("Beta")).getByRole("group", { name: "Beta In Progress" })
    fireEvent.click(within(column).getByTestId("task-add"))
    const field = within(column).getByRole("textbox", { name: "New task title" })
    fireEvent.change(field, { target: { value: "Plot results" } })
    fireEvent.keyDown(field, { key: "Enter" })
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        "p2",
        "TODO.md",
        expect.objectContaining({ title: "Plot results", status: "wip" }),
        null,
      ),
    )
    // Not the New task dialog.
    expect(screen.queryByRole("dialog", { name: "New task" })).toBeNull()
  })

  test("a card moves only within its own lane", () => {
    const onMove = vi.fn(async () => {})
    renderWorkspace({ swimlanes: on, onMove })
    statusBoard()
    const card = within(lane("Beta")).getByTestId("task-card")
    // Another project's lane refuses the drop.
    const alphaDone = within(lane("Alpha")).getByRole("group", { name: "Alpha Done" })
    fireEvent.dragStart(card)
    fireEvent.dragOver(alphaDone)
    fireEvent.drop(alphaDone)
    expect(onMove).not.toHaveBeenCalled()
    // Its own lane: the status changes as on the mixed board.
    const betaDone = within(lane("Beta")).getByRole("group", { name: "Beta Done" })
    fireEvent.dragStart(card)
    fireEvent.dragOver(betaDone)
    fireEvent.drop(betaDone)
    expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ key: "two" }), {
      kind: "status",
      status: "done",
    })
  })
})

describe("Split by state on the board by headings", () => {
  const later = { key: "heading:80", label: "Later", path: ["TODO", "Later"] }
  const planned = task({ key: "planned", title: "Write parser", status: "planned" })
  const backlog = task({ key: "backlog", title: "Old idea", status: "backlog" })
  const wip = task({ key: "wip", title: "Tune tokenizer", status: "wip" })
  const review = task({ key: "review", title: "Check grammar", status: "review" })
  const done = task({ key: "done", title: "Set up repo", status: "done" })
  const laterTask = task({
    key: "later",
    title: "Write docs",
    status: "planned",
    heading: later,
    boardHeadingKey: later.key,
  })
  const tasks = [planned, backlog, wip, review, done, laterTask]
  const column = (title: string) => screen.getByRole("region", { name: title })
  const part = (title: string, name: string) => within(column(title)).getByRole("group", { name })

  /** The board by headings of Alpha, with done tasks shown. */
  function splitBoard(overrides: Partial<ComponentProps<typeof TasksWorkspace>>) {
    const rendered = renderWorkspace({ tasks, projectId: "p1", splitByState: true, ...overrides })
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Show done" }))
    return rendered
  }

  /** Drag the card of the task with this key onto a part. */
  function drop(key: string, target: HTMLElement) {
    fireEvent.dragStart(
      within(screen.getByTestId(`task-card-frame-${key}`)).getByTestId("task-card"),
    )
    fireEvent.dragOver(target)
    fireEvent.drop(target)
  }

  test("Display has the switch only with the board by headings; off is today's board", () => {
    const onSplitByStateChange = vi.fn()
    renderWorkspace({ tasks, projectId: "p1", onSplitByStateChange })
    openDisplay()
    fireEvent.click(screen.getByRole("checkbox", { name: "Split by state" }))
    expect(onSplitByStateChange).toHaveBeenLastCalledWith(true)
    // Off: one column per heading, no parts.
    expect(screen.queryByRole("region", { name: "TODO / Implementation" })).toBeNull()
    expect(screen.getByRole("group", { name: "TODO / Implementation" })).toBeTruthy()
    // The board by status and the list have no switch.
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))
    expect(screen.queryByRole("checkbox", { name: "Split by state" })).toBeNull()
  })

  test("each heading column has To do, In progress and Done parts and a header with its count", () => {
    splitBoard({})
    expect(
      within(column("TODO / Implementation")).getByText("TODO / Implementation (5)"),
    ).toBeTruthy()
    expect(within(column("TODO / Later")).getByText("TODO / Later (1)")).toBeTruthy()
    const todo = part("TODO / Implementation", "Todo")
    expect(within(todo).getByText("Write parser")).toBeTruthy()
    expect(within(todo).getByText("Old idea")).toBeTruthy()
    const progress = part("TODO / Implementation", "In Progress")
    expect(within(progress).getByText("Tune tokenizer")).toBeTruthy()
    // Waiting for review counts as in progress.
    expect(within(progress).getByText("Check grammar")).toBeTruthy()
    expect(within(part("TODO / Implementation", "Done")).getByText("Set up repo")).toBeTruthy()
    expect(within(part("TODO / Later", "Todo")).getByText("Write docs")).toBeTruthy()
    // The column hides from its header, as on today's board.
    expect(
      within(column("TODO / Implementation")).getByRole("button", {
        name: "Hide TODO / Implementation column",
      }),
    ).toBeTruthy()
  })

  test("a drop on a part sets the state; on another heading's part it also moves the task there", () => {
    const onMove = vi.fn(async () => {})
    splitBoard({ onMove })
    // Same heading, another part: the state only.
    drop("planned", part("TODO / Implementation", "Done"))
    expect(onMove).toHaveBeenLastCalledWith(planned, { kind: "status", status: "done" })
    // A Done task back to In progress is WIP, as on the board by status.
    drop("done", part("TODO / Implementation", "In Progress"))
    expect(onMove).toHaveBeenLastCalledWith(done, { kind: "status", status: "wip" })
    // Another heading, another state: both.
    drop("wip", part("TODO / Later", "Done"))
    expect(onMove).toHaveBeenLastCalledWith(wip, {
      kind: "heading",
      headingKey: "heading:80",
      status: "done",
    })
    // Another heading, the same state: the heading only.
    drop("review", part("TODO / Later", "In Progress"))
    expect(onMove).toHaveBeenLastCalledWith(review, { kind: "heading", headingKey: "heading:80" })
    // Its own part: nothing changes.
    onMove.mockClear()
    drop("review", part("TODO / Implementation", "In Progress"))
    expect(onMove).not.toHaveBeenCalled()
  })

  test("Add task in To do writes a [ ] task and in In progress a [~] task under the heading; Done has none", async () => {
    const onCreate = vi.fn(async () => {})
    splitBoard({ onCreate })
    const todo = part("TODO / Later", "Todo")
    fireEvent.click(within(todo).getByTestId("task-add"))
    const field = within(todo).getByRole("textbox", { name: "New task title" })
    fireEvent.change(field, { target: { value: "Plot results" } })
    fireEvent.keyDown(field, { key: "Enter" })
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        "p1",
        "TODO.md",
        expect.objectContaining({ title: "Plot results", status: "planned" }),
        "heading:80",
      ),
    )
    const progress = part("TODO / Later", "In Progress")
    fireEvent.click(within(progress).getByTestId("task-add"))
    const wipField = within(progress).getByRole("textbox", { name: "New task title" })
    fireEvent.change(wipField, { target: { value: "Run sweep" } })
    fireEvent.keyDown(wipField, { key: "Enter" })
    await waitFor(() =>
      expect(onCreate).toHaveBeenLastCalledWith(
        "p1",
        "TODO.md",
        expect.objectContaining({ title: "Run sweep", status: "wip" }),
        "heading:80",
      ),
    )
    expect(within(part("TODO / Later", "Done")).queryByTestId("task-add")).toBeNull()
  })

  test("with All projects every project's board is split", () => {
    splitBoard({ projectId: "" })
    const boards = screen.getAllByTestId("tasks-heading-project")
    expect(
      within(boards[0] as HTMLElement).getByRole("region", { name: "TODO / Implementation" }),
    ).toBeTruthy()
    expect(
      within(boards[1] as HTMLElement).getByRole("region", { name: "TODO / Experiments" }),
    ).toBeTruthy()
  })
})

test("empty list describes plain dash tasks", () => {
  renderWorkspace({ tasks: [] })
  fireEvent.click(screen.getByRole("button", { name: "List view" }))
  expect(screen.getByTestId("tasks-empty").textContent).toContain("dashes or checkboxes")
})
