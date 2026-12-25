import {
  DEFAULT_TASK_DISPLAY_FIELDS,
  DEFAULT_TASK_PRIORITY_FORMAT,
  DEFAULT_TASK_SWIMLANES,
  shownTaskDisplayFields,
  type TaskDisplayField,
} from "@pi-lab/local-db/editor-settings"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  type TaskRecord,
  type TaskSessionInfo,
  type TaskSource,
  TasksWorkspace,
} from "./TasksWorkspace"
import { nextAutoLinks, taskIdentity } from "./workedOn"

const NOW = new Date("2026-12-17T12:00:00Z").getTime()
const MINUTE = 60_000

const source: TaskSource = {
  projectId: "p1",
  projectName: "Alpha",
  state: "ready",
  relPath: "TODO.md",
  path: "/repo/TODO.md",
  candidates: ["TODO.md"],
  revision: "sha256:one",
  headings: [
    { key: "heading:10", label: "Data pipeline", path: ["Data pipeline"] },
    { key: "heading:80", label: "Paper", path: ["Paper"] },
  ],
  boardHeadings: [
    { key: "heading:10", label: "Data pipeline", path: ["Data pipeline"] },
    { key: "heading:80", label: "Paper", path: ["Paper"] },
  ],
}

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
    heading: { key: "heading:10", label: "Data pipeline", path: ["Data pipeline"] },
    boardHeadingKey: "heading:10",
    parentKey: null,
    source: { start: 20, end: 50, line: 4 },
    updatedAt: null,
    ...overrides,
  }
}

function session(overrides: Partial<TaskSessionInfo>): TaskSessionInfo {
  return {
    sessionId: "s1",
    projectId: "p1",
    workspaceId: "w1",
    agentId: "claude-code",
    taskRelPath: "TODO.md",
    taskId: "t12",
    baseCommit: null,
    live: true,
    state: "working",
    waitingReason: null,
    createdAt: 1,
    ...overrides,
  }
}

const TASKS: TaskRecord[] = [
  task({
    key: "a",
    id: "t12",
    title: "Retry failed uploads",
    status: "wip",
    priority: "urgent",
    labels: ["infra"],
    updatedAt: NOW - 2 * MINUTE,
  }),
  task({
    key: "b",
    id: "t14",
    title: "Add CSV export",
    priority: "medium",
    updatedAt: NOW - 24 * 60 * MINUTE,
    source: { start: 60, end: 80, line: 6 },
  }),
  task({
    key: "b1",
    id: "t15",
    title: "Write the CSV writer",
    parentKey: "b",
    status: "done",
    source: { start: 80, end: 90, line: 7 },
  }),
  task({
    key: "b2",
    id: "t16",
    title: "Hook up the button",
    parentKey: "b",
    source: { start: 90, end: 100, line: 8 },
  }),
  task({
    key: "d",
    id: "t09",
    title: "Move config to one file",
    status: "done",
    source: { start: 100, end: 120, line: 9 },
  }),
  task({
    key: "c",
    id: "t17",
    title: "Write done check",
    source: { start: 120, end: 140, line: 10 },
  }),
]

function renderWorkspace(overrides: Partial<ComponentProps<typeof TasksWorkspace>> = {}) {
  const props: ComponentProps<typeof TasksWorkspace> = {
    tasks: TASKS,
    sources: [source],
    projectId: "p1",
    agents: [
      { id: "claude-code", label: "Claude Code" },
      { id: "codex", label: "Codex" },
    ],
    defaultAgentId: "codex",
    onCreate: vi.fn(async () => {}),
    onUpdate: vi.fn(async () => {}),
    onOpen: vi.fn(),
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
    splitByState: false,
    onSplitByStateChange: vi.fn(),
    onSwimlanesChange: vi.fn(),
    runningAgents: [],
    autoLinks: new Map(),
    onLinkAgent: vi.fn(async () => {}),
    ...overrides,
  }
  const rendered = render(<TasksWorkspace {...props} />)
  return { props, ...rendered }
}

const showList = () => fireEvent.click(screen.getByRole("button", { name: "List view" }))
const openDisplay = () => {
  if (!screen.queryByTestId("tasks-display-panel")) {
    fireEvent.click(screen.getByRole("button", { name: "Display" }))
  }
}
const showDone = () => fireEvent.click(screen.getByRole("button", { name: "Show done" }))
const row = (title: string) =>
  screen.getAllByTestId("task-row").find((element) => element.textContent?.includes(title)) ??
  (() => {
    throw new Error(`No row ${title}`)
  })()
const card = (title: string) =>
  screen.getAllByTestId("task-card").find((element) => element.textContent?.includes(title)) ??
  (() => {
    throw new Error(`No card ${title}`)
  })()

describe("Tasks restyle", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
    window.localStorage.removeItem("pi-lab.experimental.linkTaskAgent")
  })

  test("a list row shows priority, id, status icon, title, sub-tasks, label, agent and time", () => {
    renderWorkspace({ taskSessions: [session({})] })
    showList()
    const retry = row("Retry failed uploads")
    expect(within(retry).getByRole("img", { name: "Priority: Urgent" })).toBeTruthy()
    expect(within(retry).getByText("t12")).toBeTruthy()
    expect(within(retry).getByTestId("task-status-icon").getAttribute("data-status")).toBe("wip")
    expect(within(retry).getByTestId("task-label").textContent).toBe("infra")
    expect(within(retry).getByTestId("task-agent").textContent).toBe("CC")
    expect(within(retry).getByTestId("task-updated").textContent).toBe("2m")
    const parent = row("Add CSV export")
    expect(within(parent).getByTestId("task-sub-tasks").textContent).toBe("1/2")
    expect(within(parent).getByTestId("task-updated").textContent).toBe("1d")
  })

  test("a card shows id and parent on top, status icon and title, round pills and the Updated line", () => {
    renderWorkspace({
      taskSessions: [session({})],
      pullRequests: [{ sessionId: "s1", number: 118, url: "https://github.com/x/y/pull/118" }],
    })
    const retry = card("Retry failed uploads")
    expect(within(retry).getByTestId("task-card-id").textContent).toBe("t12")
    expect(within(retry).getByTestId("task-agent").textContent).toBe("CC")
    expect(within(retry).getByTestId("task-status-icon").getAttribute("data-status")).toBe("wip")
    expect(within(retry).getByTestId("task-updated").textContent).toBe("Updated 2m ago")
    const pr = within(screen.getByTestId("task-card-frame-a")).getByTestId("task-pull-request")
    expect(pr.textContent).toBe("#118")
    expect(pr.getAttribute("href")).toBe("https://github.com/x/y/pull/118")
    // A sub-task card away from its parent (Done, by status) names it after its id.
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))
    showDone()
    const subTask = card("Write the CSV writer")
    expect(within(subTask).getByTestId("task-card-id").textContent).toBe("t15")
    expect(within(subTask).getByTestId("task-card-parent").textContent).toBe("› Add CSV export")
  })

  test("the Display panel toggles the fields shown on rows and cards", () => {
    const onDisplayFieldsChange = vi.fn()
    const shown: TaskDisplayField[] = ["status", "labels"]
    renderWorkspace({ displayFields: shown, onDisplayFieldsChange })
    const retry = card("Retry failed uploads")
    expect(within(retry).queryByTestId("task-card-id")).toBeNull()
    expect(within(retry).queryByRole("img", { name: "Priority: Urgent" })).toBeNull()
    expect(within(retry).queryByTestId("task-updated")).toBeNull()
    expect(within(retry).getByTestId("task-label")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Display" }))
    const panel = screen.getByTestId("tasks-display-panel")
    expect(within(panel).getByRole("button", { name: "Labels" }).getAttribute("aria-pressed")).toBe(
      "true",
    )
    expect(
      within(panel).getByRole("button", { name: "Git issue" }).getAttribute("aria-pressed"),
    ).toBe("false")
    fireEvent.click(within(panel).getByRole("button", { name: "Priority" }))
    expect(onDisplayFieldsChange).toHaveBeenCalledWith(["status", "priority", "labels"])
    fireEvent.click(within(panel).getByRole("button", { name: "Labels" }))
    expect(onDisplayFieldsChange).toHaveBeenLastCalledWith(["status"])
  })

  test("Link to running agent is off until enabled", () => {
    const { rerender, props } = renderWorkspace({
      runningAgents: [{ projectId: "p1", sessionId: "s1", agentId: "codex", state: "working" }],
    })
    expect(screen.queryAllByRole("button", { name: "Link to running agent" })).toHaveLength(0)
    window.localStorage.setItem("pi-lab.experimental.linkTaskAgent", "true")
    rerender(<TasksWorkspace {...props} />)
    expect(screen.getAllByRole("button", { name: "Link to running agent" }).length).toBeGreaterThan(
      0,
    )
  })

  test("the issue pill and the link-issue icon follow the Git issue field", () => {
    const linked = task({ key: "i", id: "t30", title: "Linked work", issue: 7 })
    const { rerender, props } = renderWorkspace({ tasks: [linked, ...TASKS] })
    expect(within(card("Linked work")).getByTestId("task-issue-pill").textContent).toBe("7")
    const unlinked = screen.getByTestId("task-card-frame-c")
    expect(within(unlinked).getByRole("button", { name: "Link a GitHub issue" })).toBeTruthy()
    showList()
    expect(within(row("Linked work")).getByTestId("task-issue-pill")).toBeTruthy()
    expect(
      within(row("Write done check")).getByRole("button", { name: "Link a GitHub issue" }),
    ).toBeTruthy()

    rerender(
      <TasksWorkspace
        {...props}
        displayFields={DEFAULT_TASK_DISPLAY_FIELDS.filter((field) => field !== "issue")}
      />,
    )
    expect(within(row("Linked work")).queryByTestId("task-issue-pill")).toBeNull()
    expect(
      within(row("Write done check")).queryByRole("button", { name: "Link a GitHub issue" }),
    ).toBeNull()
  })

  test("done items are greyed and moved to the bottom of each list section and board column", () => {
    renderWorkspace()
    showDone()
    const cards = within(screen.getAllByTestId("board-column")[0] as HTMLElement)
      .getAllByTestId("task-card")
      .map((element) => element.textContent)
    expect(cards.findIndex((text) => text?.includes("Move config"))).toBe(cards.length - 1)
    expect(card("Move config to one file").getAttribute("data-done")).toBe("true")

    showList()
    const rows = screen.getAllByTestId("task-row").map((element) => element.textContent ?? "")
    expect(rows.at(-1)).toContain("Move config")
    // A done sub-task moves to the end of its parent's sub-tasks, under the parent.
    const parentAt = rows.findIndex((text) => text.includes("Add CSV export"))
    expect(rows[parentAt + 1]).toContain("Hook up the button")
    expect(rows[parentAt + 2]).toContain("Write the CSV writer")
  })

  test("Add task in a column and at the end of a list section writes a task there", async () => {
    const onCreate = vi.fn(async () => {})
    renderWorkspace({ onCreate })
    const column = screen.getAllByTestId("board-column")[1] as HTMLElement
    fireEvent.click(within(column).getByRole("button", { name: "Add task" }))
    const field = within(column).getByRole("textbox", { name: "New task title" })
    fireEvent.change(field, { target: { value: "Draft the methods" } })
    fireEvent.keyDown(field, { key: "Enter" })
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1))
    expect(onCreate).toHaveBeenCalledWith(
      "p1",
      "TODO.md",
      expect.objectContaining({ title: "Draft the methods", status: "planned" }),
      "heading:80",
    )

    // Status board: the In Progress column adds a WIP task; Done has no Add task.
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))
    const lanes = screen.getAllByTestId("board-column")
    expect(within(lanes[2] as HTMLElement).queryByRole("button", { name: "Add task" })).toBeNull()
    fireEvent.click(
      within(lanes[1] as HTMLElement).getByRole("button", { name: "Add task to In Progress" }),
    )
    const wipField = within(lanes[1] as HTMLElement).getByRole("textbox", {
      name: "New task title",
    })
    fireEvent.change(wipField, { target: { value: "Collect figures" } })
    fireEvent.keyDown(wipField, { key: "Enter" })
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2))
    expect(onCreate).toHaveBeenLastCalledWith(
      "p1",
      "TODO.md",
      expect.objectContaining({ title: "Collect figures", status: "wip" }),
      null,
    )

    // List grouped by headings: each section ends with an Add task row.
    showList()
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by headings" }))
    const sections = screen.getAllByTestId("task-list-group")
    const last = sections.at(-1) as HTMLElement
    expect(within(last).getByTestId("task-list-heading").textContent).toBe("Data pipeline")
    fireEvent.click(within(last).getByRole("button", { name: "Add task" }))
    const rowField = within(last).getByRole("textbox", { name: "New task title" })
    fireEvent.change(rowField, { target: { value: "Plot run 12" } })
    fireEvent.keyDown(rowField, { key: "Enter" })
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(3))
    expect(onCreate).toHaveBeenLastCalledWith(
      "p1",
      "TODO.md",
      expect.objectContaining({ title: "Plot run 12", status: "planned" }),
      "heading:10",
    )
  })

  test("with All projects, a status column's + and Add task open the New task dialog with its status", () => {
    renderWorkspace({ projectId: "" })
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by Kanban" }))
    fireEvent.click(screen.getByRole("button", { name: "Add task to In Progress" }))
    const dialog = screen.getByRole("dialog", { name: "New task" })
    expect((within(dialog).getByLabelText("Stage") as HTMLSelectElement).value).toBe("wip")
  })

  test("an Ungrouped section of a file with headings has no Add task", () => {
    renderWorkspace({
      tasks: [task({ key: "u", title: "Loose task", heading: null, boardHeadingKey: null })],
    })
    showList()
    openDisplay()
    fireEvent.click(screen.getByRole("button", { name: "Group by headings" }))
    const group = screen.getByTestId("task-list-group")
    expect(within(group).getByTestId("task-list-heading").textContent).toBe("Ungrouped")
    expect(within(group).queryByRole("button", { name: "Add task" })).toBeNull()
  })

  test("a [~] task gets a tint and a still bar; a running agent makes the bar pulse green or amber", () => {
    renderWorkspace({
      tasks: [
        task({ key: "a", id: "t12", title: "Retry failed uploads", status: "wip" }),
        task({
          key: "f",
          id: "t22",
          title: "Collect figures",
          status: "wip",
          source: { start: 60, end: 80, line: 6 },
        }),
        task({
          key: "g",
          id: "t23",
          title: "Linked by hand",
          status: "wip",
          source: { start: 80, end: 90, line: 7 },
        }),
        task({
          key: "c",
          id: "t17",
          title: "Not started",
          source: { start: 90, end: 99, line: 8 },
        }),
      ],
      taskSessions: [session({ sessionId: "s2", taskId: "t22", state: "waiting" })],
      runningAgents: [{ sessionId: "s9", projectId: "p1", agentId: "codex", state: "working" }],
      autoLinks: new Map([[taskIdentity(task({ key: "g", id: "t23", title: "x" })), "s9"]]),
    })
    const bar = (title: string) => within(card(title)).queryByTestId("task-worked-on-bar")
    expect(card("Retry failed uploads").getAttribute("data-worked-on")).toBe("wip")
    expect(bar("Retry failed uploads")?.getAttribute("data-state")).toBe("wip")
    expect(bar("Retry failed uploads")?.className).not.toContain("animate-pulse")
    expect(bar("Collect figures")?.getAttribute("data-state")).toBe("waiting")
    expect(bar("Collect figures")?.className).toContain("motion-safe:animate-pulse")
    expect(bar("Linked by hand")?.getAttribute("data-state")).toBe("working")
    expect(bar("Not started")).toBeNull()
    // The old dot is gone; the running agent's initials open its session.
    expect(within(card("Collect figures")).getByTestId("task-agent-running")).toBeTruthy()
    expect(screen.queryByText("●")).toBeNull()
  })

  test("Link to running agent on a card links the task to a chosen running agent of its project", async () => {
    window.localStorage.setItem("pi-lab.experimental.linkTaskAgent", "true")
    const onLinkAgent = vi.fn(async () => {})
    renderWorkspace({
      onLinkAgent,
      runningAgents: [
        { sessionId: "s9", projectId: "p1", agentId: "codex", state: "working" },
        { sessionId: "s8", projectId: "p2", agentId: "claude-code", state: "working" },
      ],
    })
    const frame = screen.getByTestId("task-card-frame-c")
    fireEvent.click(within(frame).getByRole("button", { name: "Link to running agent" }))
    const menu = screen.getByRole("menu", { name: "Link to running agent" })
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(1)
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Codex/ }))
    await waitFor(() => expect(onLinkAgent).toHaveBeenCalledTimes(1))
    expect(onLinkAgent).toHaveBeenCalledWith(expect.objectContaining({ key: "c" }), "s9")
  })
})

describe("shownTaskDisplayFields", () => {
  const COLUMNS = ["columnTodo", "columnInProgress", "columnReview", "columnDone"]

  test("the default shows the Git issue field and the four board columns", () => {
    const shown = shownTaskDisplayFields({}, "")
    expect(shown).toContain("issue")
    for (const column of COLUMNS) expect(shown).toContain(column)
  })

  test("a list saved before the board columns existed gets Git issue and every column", () => {
    expect(shownTaskDisplayFields({ taskDisplayFields: ["id", "labels"] }, "")).toEqual([
      "id",
      "labels",
      "issue",
      ...COLUMNS,
    ])
    expect(
      shownTaskDisplayFields({ taskDisplayFieldsByProject: { p1: ["status"] } }, "p1"),
    ).toEqual(["status", "issue", ...COLUMNS])
    // A list with a column is as the user left it.
    expect(shownTaskDisplayFields({ taskDisplayFields: ["id", "columnDone"] }, "")).toEqual([
      "id",
      "columnDone",
    ])
  })
})

describe("nextAutoLinks", () => {
  const agent = { sessionId: "s1", projectId: "p1", agentId: "codex", state: "working" as const }

  test("links a task that turns [~] while an agent of its project runs, until it leaves [~] or the agent stops", () => {
    const planned = task({ key: "x", id: "t1", title: "Fit model" })
    const wip = { ...planned, status: "wip" as const }
    let state = nextAutoLinks(null, [planned], [agent])
    expect(state.links.size).toBe(0)
    state = nextAutoLinks(state, [wip], [agent])
    expect(state.links.get(taskIdentity(wip))).toBe("s1")
    state = nextAutoLinks(state, [wip], [{ ...agent, state: "waiting" }])
    expect(state.links.get(taskIdentity(wip))).toBe("s1")
    state = nextAutoLinks(state, [{ ...wip, status: "done" }], [agent])
    expect(state.links.size).toBe(0)
    state = nextAutoLinks(state, [wip], [])
    expect(state.links.size).toBe(0)
  })

  test("does not link a task already [~] when first seen, or one that turns [~] with no agent running", () => {
    const wip = task({ key: "x", id: "t1", title: "Fit model", status: "wip" })
    expect(nextAutoLinks(null, [wip], [agent]).links.size).toBe(0)
    const planned = { ...wip, status: "planned" as const }
    const otherProject = { ...agent, projectId: "p2" }
    const state = nextAutoLinks(
      nextAutoLinks(null, [planned], [otherProject]),
      [wip],
      [otherProject],
    )
    expect(state.links.size).toBe(0)
  })

  test("keeps the link of a [~] task that gets its id later, and links only to a working agent", () => {
    const untagged = task({ key: "rev:1", id: null, title: "Fit model" })
    const wip = { ...untagged, status: "wip" as const }
    let state = nextAutoLinks(nextAutoLinks(null, [untagged], [agent]), [wip], [agent])
    const tagged = { ...wip, key: "t1", id: "t1" }
    state = nextAutoLinks(state, [tagged], [{ ...agent, state: "waiting" }])
    expect(state.links.get(taskIdentity(tagged))).toBe("s1")

    const waitingOnly = nextAutoLinks(
      nextAutoLinks(null, [untagged], [{ ...agent, state: "waiting" }]),
      [wip],
      [{ ...agent, state: "waiting" }],
    )
    expect(waitingOnly.links.size).toBe(0)
  })

  test("follows an untagged task that gets its id when it turns [~]", () => {
    const untagged = task({ key: "rev:1", id: null, title: "Fit model" })
    const tagged = { ...untagged, key: "t1", id: "t1", status: "wip" as const }
    const state = nextAutoLinks(nextAutoLinks(null, [untagged], [agent]), [tagged], [agent])
    expect(state.links.get(taskIdentity(tagged))).toBe("s1")
  })
})
