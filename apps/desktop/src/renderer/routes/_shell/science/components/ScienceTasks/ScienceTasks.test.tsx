import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { QueryClient } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient } from "../../../../../test/fakeTrpcClient"
import { clearPendingLaunch, readPendingLaunch } from "../../../projects/-pendingLaunch"
import type { TaskRecord, TaskSource } from "./TasksWorkspace"

/**
 * Component test for the Tasks project picker in the board toolbar. The tRPC server
 * and the router are fakes (mocked); the e2e test covers the real app.
 */
const mocks = vi.hoisted(() => ({ navigate: vi.fn(), openChat: vi.fn() }))
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }))
vi.mock("../../../../../Chat/ChatSearch", () => ({ useOpenSavedChat: () => mocks.openChat }))

// xterm needs layout APIs jsdom lacks, so the terminal is a stub that shows its session id.
vi.mock("../../../../../Terminal", () => ({
  Terminal: ({ inputKind, sessionId }: { inputKind: "agent" | "terminal"; sessionId?: string }) => (
    <div data-testid="terminal" data-input-kind={inputKind} data-session-id={sessionId} />
  ),
}))

const { ScienceTasks } = await import("./ScienceTasks")

const PREF_KEY = "pi-lab.currentProject"

/** A ready TODO.md source for one project. */
function source(projectId: string, projectName: string): TaskSource {
  return {
    projectId,
    projectName,
    state: "ready",
    relPath: "TODO.md",
    path: "/repo/TODO.md",
    candidates: ["TODO.md"],
    revision: `sha256:${projectId}`,
    headings: [{ key: "heading:0", label: "TODO", path: ["TODO"] }],
    boardHeadings: [{ key: "heading:0", label: "TODO", path: ["TODO"] }],
  }
}

/** One planned task of a project. */
function task(projectId: string, projectName: string, title: string): TaskRecord {
  return {
    key: `${projectId}-${title}`,
    id: null,
    projectId,
    projectName,
    relPath: "TODO.md",
    revision: `sha256:${projectId}`,
    title,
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
    heading: { key: "heading:0", label: "TODO", path: ["TODO"] },
    boardHeadingKey: "heading:0",
    parentKey: null,
    source: { start: 0, end: 10, line: 2 },
  }
}

/** Mount the Tasks tab with two projects, one task each. */
function renderTasks(
  initialProjectId: string | undefined,
  taskViewMode?: "panel" | "popup",
  showTasksWindowButton = false,
) {
  const client = createFakeTrpcClient({
    "science.tasks.syncIssues": () => undefined,
    "science.tasks.list": () => ({
      tasks: [task("p1", "Alpha", "Build parser"), task("p2", "Beta", "Run benchmark")],
      sources: [source("p1", "Alpha"), source("p2", "Beta")],
    }),
    "agents.list": () => [],
    "workspaces.ensureMain": () => ({ id: "ws-2" }),
    "settings.get": () => ({
      editor: {
        ...DEFAULT_EDITOR_SETTINGS,
        taskViewMode: taskViewMode ?? "panel",
        showTasksWindowButton,
      },
      agents: { defaultAgentId: "claude-code" },
    }),
    "system.homeDir": () => "/Users/ada",
    "agents.projectChoice": () => ({ agentId: null, storage: "app" }),
    "terminal.list": () => [{ id: "agent-9", alive: true }],
    "files.tree": () => [],
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <ScienceTasks initialProjectId={initialProjectId} />
    </AppProviders>,
  )
}

/** Text of the Kanban task cards on screen (the default view). */
function cardTitles(): string[] {
  return screen.getAllByTestId("task-card").map((card) => card.textContent ?? "")
}

beforeEach(() => {
  window.localStorage.clear()
  mocks.navigate.mockReset()
})
afterEach(() => cleanup())

test("a saved chat opens the exact task even with no current session and shared task ids", async () => {
  const chat = {
    chatId: "original",
    projectId: "p2",
    title: "First chat",
    agentLabel: "Codex",
    lastActivity: 10,
  }
  const taskChats = vi.fn(() => [chat])
  const client = createFakeTrpcClient({
    "server.hello": () => ({ capabilities: ["chat-links"] }),
    "science.tasks.syncIssues": () => undefined,
    "workspaces.ensureMain": () => ({ id: "ws-2" }),
    "terminal.list": () => [],
    "agents.list": () => [],
    "science.tasks.list": () => ({
      sources: [source("p1", "Alpha"), source("p2", "Beta")],
      tasks: [
        { ...task("p1", "Alpha", "Build parser"), id: "sample" },
        { ...task("p2", "Beta", "Run benchmark"), id: "sample" },
      ],
    }),
    "sessions.taskSessions": () => [],
    "settings.get": () => ({ editor: DEFAULT_EDITOR_SETTINGS }),
    "chat.taskChats": taskChats,
  })
  render(
    <AppProviders client={client}>
      <ScienceTasks initialProjectId="p2" initialTaskId="sample" initialTaskRelPath="TODO.md" />
    </AppProviders>,
  )
  const button = await screen.findByTestId("todo-chat")
  expect(within(screen.getByTestId("todo-view")).getByLabelText("Title")).toHaveProperty(
    "value",
    "Run benchmark",
  )
  expect(taskChats).toHaveBeenCalledWith({ projectId: "p2", relPath: "TODO.md", taskId: "sample" })
  fireEvent.click(button)
  expect(mocks.openChat).toHaveBeenCalledWith(chat)
})

test("with no current project the board picker shows All projects and narrows the tasks to the chosen project", async () => {
  renderTasks(undefined)
  const header = screen.getByRole("banner")
  expect(within(header).queryByTestId("tasks-open-window")).toBeNull()
  expect(within(header).queryByTestId("tasks-markdown-switch")).toBeNull()
  expect(within(header).queryByTestId("tasks-project-select")).toBeNull()
  const select = (await within(screen.getByTestId("tasks-board")).findByTestId(
    "tasks-project-select",
  )) as HTMLButtonElement
  await waitFor(() => expect(screen.getAllByTestId("task-card")).toHaveLength(2))
  expect(select.value).toBe("")
  fireEvent.click(select)
  const list = screen.getByRole("listbox", { name: "Project filter" })
  expect(
    within(list)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["All projects", "Alpha", "Beta"])

  fireEvent.click(within(list).getByRole("option", { name: "Beta" }))
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/science/tasks",
    search: { projectId: "p2" },
    replace: true,
  })
  expect(window.localStorage.getItem(PREF_KEY)).toBe("p2")
  await waitFor(() => expect(cardTitles()).toEqual([expect.stringContaining("Run benchmark")]))

  // Kanban shows only the chosen project, and a new task defaults to it.
  expect(screen.getAllByTestId("tasks-heading-project")).toHaveLength(1)
  fireEvent.click(screen.getByRole("button", { name: "New task" }))
  expect((screen.getByLabelText("Project") as HTMLSelectElement).value).toBe("p2")
  expect(screen.queryByLabelText("Stage")).toBeNull()
  expect(screen.queryByLabelText("TODO file")).toBeNull()
  expect(screen.getByTestId("panel-todo").contains(screen.getByLabelText("Title"))).toBe(true)
})

test("the new-window button appears when enabled in Tasks settings", async () => {
  renderTasks("p1", undefined, true)
  expect(await screen.findByTestId("tasks-open-window")).toBeTruthy()
})

test("arriving with ?projectId selects it and makes it current; the picker then wins", async () => {
  renderTasks("p2")
  const select = (await screen.findByTestId("tasks-project-select")) as HTMLButtonElement
  await waitFor(() => expect(select.value).toBe("p2"))
  expect(cardTitles()).toEqual([expect.stringContaining("Run benchmark")])
  expect(window.localStorage.getItem(PREF_KEY)).toBe("p2")

  fireEvent.click(select)
  fireEvent.click(
    within(screen.getByRole("listbox", { name: "Project filter" })).getByRole("option", {
      name: "All projects",
    }),
  )
  expect(mocks.navigate).toHaveBeenCalledWith({ to: "/science/tasks", search: {}, replace: true })
  // All projects is kept for Tasks; the current project stays p2.
  expect(window.localStorage.getItem("pi-lab.tasks.allProjects")).toBe("true")
  expect(window.localStorage.getItem(PREF_KEY)).toBe("p2")
})

test("opens on the current project", async () => {
  window.localStorage.setItem(PREF_KEY, "p1")
  renderTasks(undefined)
  const select = (await screen.findByTestId("tasks-project-select")) as HTMLButtonElement
  await waitFor(() => expect(select.value).toBe("p1"))
  expect(cardTitles()).toEqual([expect.stringContaining("Build parser")])
})

test("Tasks shows Project Summary without a Sessions tab", async () => {
  renderTasks("p2")
  fireEvent.click(await screen.findByTestId("science-sessions-expand"))
  await screen.findByTestId("panel-tab-summary")
  expect(screen.queryByTestId("panel-tab-sessions")).toBeNull()
  expect(screen.queryByTestId("terminal")).toBeNull()
})

test("the new-session shortcut from Tasks opens the selected project", async () => {
  renderTasks("p1")
  await screen.findByTestId("science-sessions")
  fireEvent.keyDown(window, { key: "t", metaKey: true })
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/projects/$projectId",
    params: { projectId: "p1" },
  })
})

test("the right panel collapses to a thin bar card beside the board, and its button opens it again", async () => {
  // Saved as open by an earlier version.
  window.localStorage.setItem("pi-lab.researchDiary.open", "true")
  renderTasks("p1")
  const aside = await screen.findByTestId("science-sessions")
  expect(aside.getAttribute("data-collapsed")).toBe("false")
  expect(screen.queryByTestId("tasks-collapsed-bar")).toBeNull()
  fireEvent.click(await within(aside).findByTestId("right-sidebar-collapse"))
  expect(aside.getAttribute("data-collapsed")).toBe("true")
  const bar = screen.getByTestId("tasks-collapsed-bar")
  // The expand button is in the bar, not in the board's toolbar.
  expect(screen.getByTestId("tasks-board").contains(bar)).toBe(false)
  fireEvent.click(within(bar).getByTestId("science-sessions-expand"))
  expect(aside.getAttribute("data-collapsed")).toBe("false")
  expect(screen.queryByTestId("tasks-collapsed-bar")).toBeNull()
})

test("the right panel starts collapsed, opens at 282px, and keeps what the user chose for the next visit", async () => {
  const collapsed = async () =>
    (await screen.findByTestId("science-sessions")).getAttribute("data-collapsed")
  const first = renderTasks("p1")
  expect(await collapsed()).toBe("true")
  fireEvent.click(screen.getByTestId("science-sessions-expand"))
  // 20% more than Analysis's 235px.
  expect(screen.getByTestId("science-sessions").style.width).toBe("282px")
  first.unmount()

  const second = renderTasks("p1")
  expect(await collapsed()).toBe("false")
  fireEvent.click(await screen.findByTestId("right-sidebar-collapse"))
  second.unmount()

  // Opening a task shows the panel for this visit only.
  const third = renderTasks("p1")
  expect(await collapsed()).toBe("true")
  fireEvent.click(await screen.findByText("Build parser"))
  await waitFor(async () => expect(await collapsed()).toBe("false"))
  third.unmount()
  renderTasks("p1")
  expect(await collapsed()).toBe("true")
})

test("a width saved before stays", async () => {
  window.localStorage.setItem("pi-lab.sciencePanel.width.v2", "400")
  renderTasks("p1")
  fireEvent.click(await screen.findByTestId("science-sessions-expand"))
  expect(screen.getByTestId("science-sessions").style.width).toBe("400px")
})

test.each([
  ["Start agent", "agent"],
  ["New terminal", "terminal"],
])("the panel's + opens %s in the Project view", async (label, kind) => {
  renderTasks("p1")
  fireEvent.click(await screen.findByTestId("science-sessions-expand"))
  fireEvent.click(await screen.findByTestId("right-sidebar-add-menu"))
  fireEvent.click(screen.getByRole("menuitem", { name: label }))
  expect(readPendingLaunch("p1")).toEqual({ kind })
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/projects/$projectId",
    params: { projectId: "p1" },
  })
  clearPendingLaunch("p1")
})

test("right-clicking a card opens the full editor in the panel even with popup preference", async () => {
  renderTasks(undefined, "popup")
  const board = await screen.findByTestId("tasks-heading-board")
  const card = await within(board).findByText("Run benchmark")
  fireEvent.contextMenu(card)
  const panel = screen.getByTestId("panel-todo")
  expect(within(panel).getByLabelText("Title")).toHaveProperty("value", "Run benchmark")
  expect(within(panel).getByLabelText("Status")).toBeTruthy()
  expect(screen.queryByTestId("todo-popup")).toBeNull()
  fireEvent.click(within(board).getByText("Build parser"))
  expect(screen.getByTestId("todo-popup")).toBeTruthy()
})
