import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { QueryClient } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../../test/fakeTrpcClient"
import type { TaskCheck } from "./SpecCheck"
import type { TaskRecord, TaskSource } from "./TasksWorkspace"

/**
 * Component tests for the TODO view, opened from the Tasks tab. The tRPC server
 * and the router are fakes (mocked); tests/e2e/tasks.spec.ts covers the real app.
 */
const mocks = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }))
vi.mock("../../../../../Terminal", () => ({ Terminal: () => <div data-testid="terminal" /> }))

const { ScienceTasks } = await import("./ScienceTasks")

const SOURCE: TaskSource = {
  projectId: "p1",
  projectName: "Alpha",
  state: "ready",
  relPath: "TODO.md",
  path: "/work/alpha/TODO.md",
  candidates: ["TODO.md"],
  revision: "sha256:one",
  headings: [
    { key: "heading:0", label: "TODO", path: ["TODO"] },
    { key: "heading:7", label: "Implementation", path: ["TODO", "Implementation"] },
    { key: "heading:40", label: "Experiments", path: ["TODO", "Experiments"] },
  ],
  boardHeadings: [
    { key: "heading:7", label: "Implementation", path: ["TODO", "Implementation"] },
    { key: "heading:40", label: "Experiments", path: ["TODO", "Experiments"] },
  ],
}

function task(overrides: Partial<TaskRecord>): TaskRecord {
  return {
    key: "p1:TODO.md:source:20",
    id: null,
    projectId: "p1",
    projectName: "Alpha",
    relPath: "TODO.md",
    revision: "sha256:one",
    title: "Sweep learning rates",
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
    heading: { key: "heading:7", label: "Implementation", path: ["TODO", "Implementation"] },
    boardHeadingKey: "heading:7",
    parentKey: null,
    source: { start: 20, end: 60, line: 3 },
    ...overrides,
  }
}

const RESEARCH = {
  research: {
    relPath: "RESEARCH.md",
    found: true,
    questions: [{ id: "RQ1", title: "Warmup", question: "Does warmup help?" }],
  },
  experiments: {
    relPath: "EXPERIMENTS.md",
    found: true,
    subquestions: [
      { id: "RQ1.1", parentId: "RQ1", parentLabel: "RQ1 · Warmup", text: "Fewer loss spikes?" },
    ],
  },
}

/** The query client of the last renderTasks call, to read the task list again. */
let lastQueryClient: QueryClient | null = null

function renderTasks(record: TaskRecord | (() => TaskRecord), handlers: FakeHandlers) {
  const client = createFakeTrpcClient({
    "science.tasks.syncIssues": () => undefined,
    "science.tasks.list": () => ({
      tasks: [typeof record === "function" ? record() : record],
      sources: [SOURCE],
    }),
    "science.tasks.researchQuestions": () => RESEARCH,
    "science.tasks.activity": () => ({ state: "ready", entries: [] }),
    "agents.startOptions": () => ({
      models: [],
      branches: ["main"],
      currentBranch: "main",
      gitAvailable: true,
      workspaceMode: "main",
      model: null,
      effort: null,
    }),
    "agents.list": () => [
      { id: "claude-code", label: "Claude Code" },
      { id: "codex", label: "Codex" },
    ],
    "settings.get": () => ({
      editor: {
        ...DEFAULT_EDITOR_SETTINGS,
        taskPriorityFormat: {
          write: { urgent: "P0", high: "P1", medium: "P2", low: "P3" },
          read: { urgent: ["critical"], high: [], medium: [], low: [] },
        },
      },
      agents: { defaultAgentId: "claude-code" },
    }),
    "system.homeDir": () => "/Users/ada",
    "agents.projectChoice": () => ({ agentId: null, storage: "app" }),
    "workspaces.ensureMain": () => ({ id: "ws-1" }),
    "terminal.list": () => [],
    "files.tree": () => [],
    "sessions.taskSessions": () => [],
    ...handlers,
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  lastQueryClient = queryClient
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <ScienceTasks initialProjectId="p1" />
    </AppProviders>,
  )
}

async function openTask(): Promise<HTMLElement> {
  const card = await screen.findByRole("button", { name: /Sweep learning rates/ })
  fireEvent.click(card)
  return screen.findByTestId("todo-view")
}

beforeEach(() => {
  window.localStorage.clear()
  mocks.navigate.mockReset()
})
afterEach(() => cleanup())

test("clicking a task opens the TODO view in the right panel next to the board, and Close closes it", async () => {
  renderTasks(task({ details: "Use a log scale." }), {})
  const view = await openTask()
  expect((within(view).getByLabelText("Title") as HTMLInputElement).value).toBe(
    "Sweep learning rates",
  )
  expect((within(view).getByLabelText("Description") as HTMLTextAreaElement).value).toBe(
    "Use a log scale.",
  )
  // The view is the panel's task tab; the board stays.
  expect(screen.getByTestId("panel-todo").contains(view)).toBe(true)
  expect(screen.getByTestId("panel-tab-todo").getAttribute("aria-selected")).toBe("true")
  expect(screen.getByTestId("tasks-heading-board")).toBeTruthy()
  fireEvent.click(within(view).getByRole("button", { name: "Close task" }))
  expect(screen.queryByTestId("todo-view")).toBeNull()
  expect(screen.queryByTestId("panel-tab-todo")).toBeNull()
  expect(screen.getByTestId("tasks-heading-board")).toBeTruthy()
})

test("the view's button saves the pop-up choice, and with it set the task opens in a pop-up that Escape closes", async () => {
  let mode: "panel" | "popup" = "panel"
  const updateEditor = vi.fn((input: unknown) => {
    const patch = input as { taskViewMode?: "panel" | "popup" }
    if (patch.taskViewMode) mode = patch.taskViewMode
    return {}
  })
  renderTasks(task({}), {
    "settings.get": () => ({
      editor: { ...DEFAULT_EDITOR_SETTINGS, taskViewMode: mode },
      agents: { defaultAgentId: "claude-code" },
    }),
    "settings.updateEditor": updateEditor,
  })
  const view = await openTask()
  fireEvent.click(within(view).getByRole("button", { name: "Open as pop-up" }))
  await waitFor(() => expect(updateEditor).toHaveBeenCalled())
  expect(updateEditor.mock.calls[0]?.[0]).toEqual({ taskViewMode: "popup" })
  const popup = await screen.findByTestId("todo-popup")
  expect(within(popup).getByTestId("todo-view")).toBeTruthy()
  expect(screen.queryByTestId("panel-tab-todo")).toBeNull()
  // The panel shows Summary again.
  expect(screen.getByTestId("panel-tab-summary").getAttribute("aria-selected")).toBe("true")
  expect(screen.getByTestId("tasks-heading-board")).toBeTruthy()

  // Escape in the title field is the field's own (it puts the saved title back).
  fireEvent.keyDown(within(popup).getByLabelText("Title"), { key: "Escape" })
  expect(screen.getByTestId("todo-popup")).toBeTruthy()
  fireEvent.keyDown(popup, { key: "Escape" })
  expect(screen.queryByTestId("todo-popup")).toBeNull()
  expect(screen.getByTestId("tasks-heading-board")).toBeTruthy()
})

/** A second task in the same file, after "Sweep learning rates". */
const OTHER = task({
  key: "p1:TODO.md:source:70",
  title: "Plot loss curves",
  source: { start: 70, end: 100, line: 5 },
})

/** settings.get and settings.updateEditor handlers around a saved `taskViewMode`. */
function viewModeHandlers(initial: "panel" | "popup") {
  let mode = initial
  const updateEditor = vi.fn((input: unknown) => {
    const patch = input as { taskViewMode?: "panel" | "popup" }
    if (patch.taskViewMode) mode = patch.taskViewMode
    return {}
  })
  return {
    updateEditor,
    handlers: {
      "settings.get": () => ({
        editor: { ...DEFAULT_EDITOR_SETTINGS, taskViewMode: mode },
        agents: { defaultAgentId: "claude-code" },
      }),
      "settings.updateEditor": updateEditor,
    },
  }
}

test("coming back to Tasks after the panel showed a task, the panel shows Summary", async () => {
  // The panel's last tab is kept for the app session; the task tab is not.
  window.sessionStorage.setItem("pi-lab.sciencePanel.tab.tasks", "todo")
  renderTasks(task({}), {})
  await screen.findByRole("button", { name: /Sweep learning rates/ })
  await waitFor(() =>
    expect(screen.getByTestId("panel-tab-summary").getAttribute("aria-selected")).toBe("true"),
  )
  window.sessionStorage.clear()
})

test("a list row opens the task as the panel's tab, and another task shows in the same tab", async () => {
  renderTasks(task({}), {
    "science.tasks.list": () => ({ tasks: [task({}), OTHER], sources: [SOURCE] }),
  })
  fireEvent.click(await screen.findByRole("button", { name: "List view" }))
  const rowButton = (title: string) =>
    within(
      screen
        .getAllByTestId("task-row")
        .find((row) => row.textContent?.includes(title)) as HTMLElement,
    ).getByRole("button", { name: new RegExp(`^${title}`) })
  fireEvent.click(rowButton("Sweep learning rates"))
  const panelTodo = await screen.findByTestId("panel-todo")
  expect((within(panelTodo).getByLabelText("Title") as HTMLInputElement).value).toBe(
    "Sweep learning rates",
  )
  expect(screen.getAllByTestId("task-row")).toHaveLength(2)

  fireEvent.click(rowButton("Plot loss curves"))
  await waitFor(() =>
    expect(
      (within(screen.getByTestId("panel-todo")).getByLabelText("Title") as HTMLInputElement).value,
    ).toBe("Plot loss curves"),
  )
  expect(screen.getAllByTestId("todo-view")).toHaveLength(1)
  expect(screen.getAllByTestId("panel-tab-todo")).toHaveLength(1)
  expect(screen.getByTestId("panel-tab-todo").textContent).toBe("Plot loss curves")
})

test("the pop-up closes on ✕ and on a click outside, the choice is kept, and its button moves the task back to the panel", async () => {
  const { updateEditor, handlers } = viewModeHandlers("popup")
  renderTasks(task({}), handlers)
  await openTask()
  const popup = await screen.findByTestId("todo-popup")
  expect(screen.queryByTestId("panel-todo")).toBeNull()

  // A click outside the pop-up closes it.
  fireEvent.mouseDown(popup.parentElement as HTMLElement)
  expect(screen.queryByTestId("todo-popup")).toBeNull()
  expect(screen.getByTestId("tasks-heading-board")).toBeTruthy()

  // ✕ closes it too; the next task opens in a pop-up again.
  await openTask()
  fireEvent.click(
    within(screen.getByTestId("todo-popup")).getByRole("button", { name: "Close task" }),
  )
  expect(screen.queryByTestId("todo-popup")).toBeNull()

  // The pop-up's button moves the task to the panel and saves the choice.
  await openTask()
  fireEvent.click(
    within(screen.getByTestId("todo-popup")).getByRole("button", { name: "Open in side panel" }),
  )
  await waitFor(() => expect(updateEditor).toHaveBeenCalledWith({ taskViewMode: "panel" }))
  const panelTodo = await screen.findByTestId("panel-todo")
  expect(within(panelTodo).getByTestId("todo-view")).toBeTruthy()
  expect(screen.queryByTestId("todo-popup")).toBeNull()
})

test("Escape leaves the pop-up open while the Assign to agent menu or the delete dialog is open", async () => {
  const child = task({
    key: "p1:TODO.md:source:70",
    title: "Plot loss curves",
    parentKey: "p1:TODO.md:source:20",
    source: { start: 70, end: 100, line: 5 },
  })
  const { handlers } = viewModeHandlers("popup")
  renderTasks(task({}), {
    ...handlers,
    "science.tasks.list": () => ({ tasks: [task({}), child], sources: [SOURCE] }),
  })
  await openTask()
  const popup = await screen.findByTestId("todo-popup")

  const assign = within(popup).getByRole("button", { name: "Assign to agent" })
  fireEvent.click(assign)
  fireEvent.keyDown(assign, { key: "Escape" })
  expect(screen.getByTestId("todo-popup")).toBeTruthy()

  const remove = within(popup).getByRole("button", { name: "Delete task" })
  fireEvent.click(remove)
  await screen.findByTestId("delete-task-dialog")
  fireEvent.keyDown(remove, { key: "Escape" })
  expect(screen.queryByTestId("delete-task-dialog")).toBeNull()
  expect(screen.getByTestId("todo-popup")).toBeTruthy()
})

/** "Sweep learning rates" with one done sub-task, "Plot loss curves". */
const CHILD = task({
  key: "p1:TODO.md:source:70",
  title: "Plot loss curves",
  status: "done",
  parentKey: "p1:TODO.md:source:20",
  source: { start: 70, end: 100, line: 5 },
})

test("the view lists the task's sub-tasks; one opens in the same place and links back to its parent", async () => {
  renderTasks(task({}), {
    "science.tasks.list": () => ({ tasks: [task({}), CHILD], sources: [SOURCE] }),
  })
  const view = await openTask()
  const subTasks = within(view).getByTestId("todo-subtasks")
  expect(within(subTasks).getByRole("button", { name: "Mark planned" })).toBeTruthy()
  fireEvent.click(within(subTasks).getByRole("button", { name: "Plot loss curves" }))
  await waitFor(() =>
    expect((within(view).getByLabelText("Title") as HTMLInputElement).value).toBe(
      "Plot loss curves",
    ),
  )
  expect(screen.getAllByTestId("todo-view")).toHaveLength(1)
  // Two levels: a sub-task has no sub-tasks of its own.
  expect(within(view).queryByTestId("todo-subtasks")).toBeNull()
  expect(within(view).queryByLabelText("Add sub-task")).toBeNull()
  fireEvent.click(within(within(view).getByTestId("todo-parent")).getByRole("button"))
  await waitFor(() =>
    expect((within(view).getByLabelText("Title") as HTMLInputElement).value).toBe(
      "Sweep learning rates",
    ),
  )
})

test("Add sub-task writes a new sub-task under the task, and a sub-task's status toggles from the list", async () => {
  const added = vi.fn(() => ({
    task: task({}),
    subTask: task({ key: "p1:TODO.md:id:new", id: "new", title: "Label axes" }),
    revision: "sha256:two",
  }))
  const update = vi.fn((_input: unknown) => ({
    task: { ...CHILD, status: "planned" },
    revision: "sha256:two",
  }))
  renderTasks(task({}), {
    "science.tasks.list": () => ({ tasks: [task({}), CHILD], sources: [SOURCE] }),
    "science.tasks.addSubTask": added,
    "science.tasks.update": update,
  })
  const view = await openTask()
  const input = within(view).getByLabelText("Add sub-task")
  fireEvent.change(input, { target: { value: "Label axes" } })
  fireEvent.keyDown(input, { key: "Enter" })
  await waitFor(() =>
    expect(added).toHaveBeenCalledWith({
      projectId: "p1",
      relPath: "TODO.md",
      expectedRevision: "sha256:one",
      selector: { sourceStart: 20 },
      title: "Label axes",
    }),
  )
  await waitFor(() => expect((input as HTMLInputElement).value).toBe(""))

  fireEvent.click(
    within(within(view).getByTestId("todo-subtasks")).getByRole("button", { name: "Mark planned" }),
  )
  await waitFor(() => expect(update).toHaveBeenCalled())
  expect(update.mock.calls[0]?.[0]).toMatchObject({
    selector: { sourceStart: 70 },
    status: "planned",
  })
})

test("a sub-task toggled right after a description edit starts from the file as that edit left it", async () => {
  let revision = "sha256:one"
  const update = vi.fn((input: unknown) => {
    const patch = input as { details?: string }
    revision = patch.details === undefined ? "sha256:three" : "sha256:two"
    return { task: task({ details: patch.details ?? "", revision }), revision }
  })
  renderTasks(task({}), {
    "science.tasks.list": () => ({
      tasks: [task({ revision }), { ...CHILD, revision }],
      sources: [{ ...SOURCE, revision }],
    }),
    "science.tasks.update": update,
  })
  const view = await openTask()
  const description = within(view).getByLabelText("Description")
  fireEvent.change(description, { target: { value: "Use a log scale." } })
  // Clicking the checkbox first takes focus from the description, which saves it.
  fireEvent.blur(description)
  fireEvent.click(
    within(within(view).getByTestId("todo-subtasks")).getByRole("button", { name: "Mark planned" }),
  )
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
  expect(update.mock.calls[0]?.[0]).toMatchObject({ expectedRevision: "sha256:one" })
  expect(update.mock.calls[1]?.[0]).toMatchObject({
    expectedRevision: "sha256:two",
    selector: { sourceStart: 70 },
    status: "planned",
  })
})

test("Activity lists what happened to the task, newest first", async () => {
  const activity = vi.fn(() => ({
    state: "ready",
    entries: [
      {
        commit: "b",
        date: "2026-01-02T10:00:00Z",
        author: "Bob",
        changes: [
          { kind: "status", from: "planned", to: "wip" },
          { kind: "owner", from: null, to: "test-echo" },
        ],
      },
      { commit: "a", date: "2026-01-01T10:00:00Z", author: "Ada", changes: [{ kind: "created" }] },
    ],
  }))
  renderTasks(task({ id: "sw", key: "p1:TODO.md:id:sw" }), { "science.tasks.activity": activity })
  const view = await openTask()
  const items = await within(within(view).getByTestId("todo-activity")).findAllByRole("listitem")
  expect(activity).toHaveBeenCalledWith({ projectId: "p1", relPath: "TODO.md", id: "sw" })
  expect(items).toHaveLength(2)
  expect(items[0]?.textContent).toContain("Bob")
  expect(items[0]?.textContent).toContain("Status: Planned → WIP")
  expect(items[0]?.textContent).toContain("Assignee: none → test-echo")
  expect(items[1]?.textContent).toContain("Ada")
  expect(items[1]?.textContent).toContain("Created")
})

test("Activity: a task with no id has none yet, and a project that is not a git repo says so", async () => {
  const activity = vi.fn(() => ({ state: "not-git", entries: [] }))
  renderTasks(task({}), { "science.tasks.activity": activity })
  const view = await openTask()
  expect(
    within(within(view).getByTestId("todo-activity")).getByText("No activity yet"),
  ).toBeTruthy()
  expect(activity).not.toHaveBeenCalled()
  cleanup()

  renderTasks(task({ id: "sw", key: "p1:TODO.md:id:sw" }), { "science.tasks.activity": activity })
  const tagged = await openTask()
  expect(
    await within(within(tagged).getByTestId("todo-activity")).findByText(
      "This project is not a git repository, so there is no activity to show.",
    ),
  ).toBeTruthy()
})

test("editing the title writes only the title to the TODO Markdown", async () => {
  const update = vi.fn(() => ({ task: task({ title: "Sweep rates" }), revision: "sha256:two" }))
  renderTasks(task({}), { "science.tasks.update": update })
  const view = await openTask()
  const title = within(view).getByLabelText("Title")
  fireEvent.change(title, { target: { value: "Sweep rates" } })
  fireEvent.blur(title)
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith({
      projectId: "p1",
      relPath: "TODO.md",
      expectedRevision: "sha256:one",
      selector: { sourceStart: 20 },
      title: "Sweep rates",
    }),
  )
})

/** The Kanban card of the task with this title. */
async function findCard(title: string): Promise<HTMLElement> {
  await screen.findByRole("button", { name: title })
  const card = screen.getAllByTestId("task-card").find((c) => c.textContent?.includes(title))
  if (!card) throw new Error(`No card ${title}`)
  return card
}

test("shows the priority flag and writes the value set in the priority format", async () => {
  const update = vi.fn(() => ({ task: task({ priority: "P1" }), revision: "sha256:two" }))
  renderTasks(task({ priority: "critical" }), { "science.tasks.update": update })
  const card = await findCard("Sweep learning rates")
  expect(within(card).getByLabelText("Priority: Urgent")).toBeTruthy()
  const view = await openTask()
  const priority = within(view).getByLabelText("Priority") as HTMLSelectElement
  expect(priority.value).toBe("urgent")
  fireEvent.change(priority, { target: { value: "high" } })
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ priority: "P1" })),
  )
})

test("an unparsable priority is shown as plain text with no flag", async () => {
  renderTasks(task({ priority: "someday" }), {})
  const card = await findCard("Sweep learning rates")
  expect(within(card).getByText("someday")).toBeTruthy()
  expect(within(card).queryByLabelText(/^Priority:/)).toBeNull()
})

test("the right panel shows this TODO's research question branch", async () => {
  renderTasks(task({ rq: "RQ1.1" }), {})
  const view = await openTask()
  const branch = await within(view).findByTestId("todo-research-branch")
  expect(branch.textContent).toContain("RQ1")
  expect(branch.textContent).toContain("Does warmup help?")
  expect(branch.textContent).toContain("RQ1.1")
  expect(branch.textContent).toContain("Fewer loss spikes?")
  expect(branch.textContent).toContain("Sweep learning rates")
})

test("a research question that is not in the files is shown as missing", async () => {
  renderTasks(task({ rq: "RQ4.2" }), {})
  const view = await openTask()
  const branch = await within(view).findByTestId("todo-research-branch")
  expect(branch.textContent).toContain("RQ4 is not in RESEARCH.md")
  expect(branch.textContent).toContain("RQ4.2 is not in EXPERIMENTS.md")
})

test("shows links, documents and images of the details as artifacts", async () => {
  const image = vi.fn(() => "data:image/png;base64,AQID")
  renderTasks(
    task({
      details: "See https://example.org/paper and docs/spec.md\n![loss](md/attachments/loss.png)",
    }),
    { "science.tasks.image": image },
  )
  const view = await openTask()
  const artifacts = within(view).getAllByTestId("todo-artifact")
  expect(artifacts.map((chip) => chip.getAttribute("data-kind"))).toEqual([
    "link",
    "document",
    "image",
  ])
  const thumbnail = await within(artifacts[2] as HTMLElement).findByRole("img")
  expect(thumbnail.getAttribute("src")).toBe("data:image/png;base64,AQID")
  expect(image).toHaveBeenCalledWith({ projectId: "p1", relPath: "md/attachments/loss.png" })
})

test("Add document or link adds a web link or a path to the task's resources", async () => {
  const addResource = vi.fn(() => ({ task: task({}), revision: "sha256:two" }))
  renderTasks(task({ details: "Notes." }), { "science.tasks.addResource": addResource })
  const view = await openTask()
  fireEvent.click(within(view).getByRole("button", { name: "Add document or link" }))
  fireEvent.change(screen.getByLabelText("Link or path"), {
    target: { value: " ../data/runs.csv " },
  })
  fireEvent.click(screen.getByRole("button", { name: "Add" }))
  await waitFor(() =>
    expect(addResource).toHaveBeenCalledWith(
      expect.objectContaining({ target: "../data/runs.csv", label: "../data/runs.csv" }),
    ),
  )
})

test("shows the resources of both styles, and links in the details that are not resources as artifacts", async () => {
  renderTasks(
    task({
      details: "See https://example.org/other\nResources:\n- [Spec](docs/spec.md)",
      resources: [
        {
          target: "zotero://select/library/items/P1",
          label: "zotero://select/library/items/P1",
          style: "tag",
        },
        { target: "docs/spec.md", label: "Spec", style: "list" },
      ],
    }),
    {},
  )
  const view = await openTask()
  const resources = within(view).getAllByTestId("todo-resource")
  expect(resources.map((chip) => chip.textContent)).toEqual(["Zotero item P1", "Spec"])
  const artifacts = within(view).getAllByTestId("todo-artifact")
  expect(artifacts.map((chip) => chip.getAttribute("title"))).toEqual(["https://example.org/other"])
})

test("typing @ searches the library tree and adds the chosen Zotero item as a resource", async () => {
  const addResource = vi.fn(() => ({ task: task({}), revision: "sha256:two" }))
  const listItems = vi.fn((input: unknown) => ({
    ok: true,
    items: (input as { collectionKey?: string } | undefined)?.collectionKey
      ? [{ id: "P3", title: "Vision transformers", authors: [] }]
      : [
          { id: "P1", title: "Attention is all you need", authors: ["A. Vaswani"], year: 2017 },
          { id: "P2", title: "Deep residual learning", authors: ["K. He"], year: 2016 },
        ],
  }))
  renderTasks(task({}), {
    "science.tasks.addResource": addResource,
    "science.library.getStatus": () => ({
      connected: true,
      kind: "zotero",
      mode: "local",
      libraryType: "user",
      libraryId: "0",
      canWrite: false,
    }),
    "science.library.listCollections": () => ({
      ok: true,
      collections: [{ key: "C1", name: "Transformers", itemCount: 1, subcollectionCount: 0 }],
    }),
    "science.library.listItems": listItems,
  })
  const view = await openTask()
  fireEvent.click(within(view).getByRole("button", { name: "Add document or link" }))
  const input = screen.getByLabelText("Link or path")
  fireEvent.change(input, { target: { value: "@" } })
  // The tree: its collections and the library's items.
  const picker = await screen.findByTestId("library-picker")
  await within(picker).findByRole("button", { name: /Transformers/ })
  await within(picker).findByRole("button", { name: /Deep residual learning/ })
  // Fuzzy search; "zotero" after @ only names the library.
  fireEvent.change(input, { target: { value: "@zotero attn" } })
  await waitFor(() =>
    expect(listItems).toHaveBeenCalledWith(expect.objectContaining({ query: "attn" })),
  )
  await waitFor(() =>
    expect(within(picker).queryByRole("button", { name: /Deep residual learning/ })).toBeNull(),
  )
  fireEvent.click(within(picker).getByRole("button", { name: /Attention is all you need/ }))
  await waitFor(() =>
    expect(addResource).toHaveBeenCalledWith(
      expect.objectContaining({
        target: "zotero://select/library/items/P1",
        label: "Attention is all you need",
      }),
    ),
  )
})

test("lists linked tasks with their titles in both directions and opens one on click", async () => {
  const tasks = [
    task({ id: "a1", key: "p1:TODO.md:id:a1", blockedBy: ["b1"], related: ["zz9"] }),
    task({
      id: "b1",
      key: "p1:TODO.md:id:b1",
      title: "Prepare data",
      source: { start: 70, end: 90, line: 5 },
    }),
    task({
      id: "c1",
      key: "p1:TODO.md:id:c1",
      title: "Write paper",
      status: "done",
      blocks: ["a1"],
      source: { start: 100, end: 120, line: 7 },
    }),
  ]
  renderTasks(task({}), {
    "science.tasks.list": () => ({ tasks, sources: [SOURCE] }),
  })
  const view = await openTask()
  const links = within(view).getByRole("region", { name: "Linked tasks" })
  expect(within(links).getByTestId("todo-links-blocked-by").textContent).toContain("Prepare data")
  expect(within(links).getByTestId("todo-links-blocked-by").textContent).toContain("Write paper")
  expect(within(links).getByTestId("todo-links-related").textContent).toContain("zz9")
  expect(within(links).getByTestId("todo-links-related").textContent).toContain("not found")
  fireEvent.click(within(links).getByRole("button", { name: /Prepare data/ }))
  await waitFor(() =>
    expect(
      (within(screen.getByTestId("todo-view")).getByLabelText("Title") as HTMLInputElement).value,
    ).toBe("Prepare data"),
  )
})

test("a task with an open blocker shows a Blocked mark; done blockers do not count", async () => {
  const tasks = [
    task({ id: "a1", key: "p1:TODO.md:id:a1", blockedBy: ["b1"] }),
    task({
      id: "b1",
      key: "p1:TODO.md:id:b1",
      title: "Prepare data",
      blocks: ["d1"],
      source: { start: 70, end: 90, line: 5 },
    }),
    task({
      id: "c1",
      key: "p1:TODO.md:id:c1",
      title: "Write paper",
      blockedBy: ["e1"],
      source: { start: 100, end: 120, line: 7 },
    }),
    task({
      id: "d1",
      key: "p1:TODO.md:id:d1",
      title: "Train model",
      source: { start: 130, end: 150, line: 9 },
    }),
    task({
      id: "e1",
      key: "p1:TODO.md:id:e1",
      title: "Old step",
      status: "done",
      source: { start: 160, end: 180, line: 11 },
    }),
  ]
  renderTasks(task({}), {
    "science.tasks.list": () => ({ tasks, sources: [SOURCE] }),
  })
  await screen.findByRole("button", { name: /Sweep learning rates/ })
  const blocked = (title: string) =>
    within(
      screen.getAllByTestId("task-card").find((card) => card.textContent?.includes(title)) ??
        (() => {
          throw new Error(`No card ${title}`)
        })(),
    ).queryByTestId("task-blocked-badge") !== null
  expect(blocked("Sweep learning rates")).toBe(true)
  expect(blocked("Train model")).toBe(true)
  expect(blocked("Prepare data")).toBe(false)
  expect(blocked("Write paper")).toBe(false)
})

test("the assignee picker offers the user and free text, not PI Lab's agents", async () => {
  const update = vi.fn(() => ({ task: task({}), revision: "sha256:two" }))
  renderTasks(task({}), { "science.tasks.update": update })
  const view = await openTask()
  const assignee = within(view).getByLabelText("Assignee") as HTMLSelectElement
  await waitFor(() =>
    expect([...assignee.options].map((option) => option.value)).toEqual(["", "ada", "__other__"]),
  )
  fireEvent.change(assignee, { target: { value: "ada" } })
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ owner: "ada" })),
  )
  fireEvent.change(assignee, { target: { value: "__other__" } })
  const other = within(view).getByLabelText("Other assignee")
  fireEvent.change(other, { target: { value: "lin" } })
  fireEvent.blur(other)
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ owner: "lin" })),
  )
})

test("moving to another heading uses the move action", async () => {
  const move = vi.fn(() => ({ task: task({}), revision: "sha256:two" }))
  renderTasks(task({}), { "science.tasks.move": move })
  const view = await openTask()
  fireEvent.change(within(view).getByLabelText("Heading"), { target: { value: "heading:40" } })
  await waitFor(() =>
    expect(move).toHaveBeenCalledWith(
      expect.objectContaining({ destination: { mode: "heading", headingKey: "heading:40" } }),
    ),
  )
})

test("Assign to agent starts the chosen agent in a new worktree and marks the task WIP without assigning it", async () => {
  const update = vi.fn(() => ({
    task: task({ id: "abc123", status: "wip" }),
    revision: "sha256:two",
  }))
  const start = vi.fn(() => ({ sessionId: "s-1", workspaceId: "ws-2", kind: "worktree" }))
  renderTasks(task({ details: "Use a log scale." }), {
    "science.tasks.update": update,
    "sessions.start": start,
  })
  const view = await openTask()
  fireEvent.click(within(view).getByRole("button", { name: "Assign to agent" }))
  fireEvent.change(screen.getByLabelText("Agent to start"), { target: { value: "codex" } })
  fireEvent.click(screen.getByLabelText("New git worktree"))
  await screen.findByTestId("start-branch")
  fireEvent.click(screen.getByRole("button", { name: "Start" }))

  await waitFor(() => expect(start).toHaveBeenCalled())
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ status: "wip", selector: { sourceStart: 20 } }),
  )
  expect((update.mock.calls[0] as unknown[] | undefined)?.[0]).not.toHaveProperty("owner")
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "p1",
      agentId: "codex",
      workspaceMode: "worktree",
      prompt: expect.stringContaining("/work/alpha/TODO.md"),
    }),
  )
  await waitFor(() => expect(mocks.navigate).toHaveBeenCalled())
})

test("Assign to agent starts the chosen agent on the task, records the task with the session and opens Project view", async () => {
  let current = task({})
  const update = vi.fn(() => {
    current = task({ id: "abc123", status: "wip", revision: "sha256:two" })
    return { task: current, revision: "sha256:two" }
  })
  const start = vi.fn(() => ({
    sessionId: "s-1",
    workspaceId: "ws-1",
    kind: "branch",
    warning: null,
    shellKeyWarning: null,
  }))
  renderTasks(() => current, { "science.tasks.update": update, "sessions.start": start })
  const view = await openTask()
  fireEvent.click(within(view).getByRole("button", { name: "Assign to agent" }))
  fireEvent.change(screen.getByLabelText("Agent to start"), { target: { value: "codex" } })
  await screen.findByTestId("start-branch")
  fireEvent.click(screen.getByRole("button", { name: "Start" }))

  await waitFor(() => expect(mocks.navigate).toHaveBeenCalled())
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: "wip" }))
  expect((update.mock.calls[0] as unknown[] | undefined)?.[0]).not.toHaveProperty("owner")
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      agentId: "codex",
      workspaceMode: "main",
      task: { relPath: "TODO.md", id: "abc123" },
    }),
  )
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/projects/$projectId",
    params: { projectId: "p1" },
  })
  expect(screen.queryByTestId("tasks-agent-session")).toBeNull()
  expect(screen.getByTestId("tasks-board").hidden).toBe(false)
})

test("Assign to agent offers Supervised and Autonomous, the main checkout and a new git worktree, and the prompt asks for no new branch", async () => {
  const update = vi.fn(() => ({
    task: task({ id: "abc123", status: "wip", owner: "claude-code" }),
    revision: "sha256:two",
  }))
  const start = vi.fn(() => ({ sessionId: "s-1", workspaceId: "ws-1", kind: "branch" }))
  renderTasks(task({}), { "science.tasks.update": update, "sessions.start": start })
  const view = await openTask()
  fireEvent.click(within(view).getByRole("button", { name: "Assign to agent" }))
  expect(screen.getAllByRole("radio").map((radio) => radio.getAttribute("aria-label"))).toEqual([
    "Supervised",
    "Autonomous",
    "Main checkout",
    "New git worktree",
  ])
  fireEvent.click(screen.getByLabelText("Main checkout"))
  await screen.findByTestId("start-branch")
  fireEvent.click(screen.getByRole("button", { name: "Start" }))
  await waitFor(() => expect(start).toHaveBeenCalled())
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({ agentId: "claude-code", workspaceMode: "main" }),
  )
  const { prompt } = (start.mock.calls[0] as unknown as [{ prompt: string }])[0]
  expect(prompt).not.toContain("git switch")
})

test("when the agent fails to start, the task's status is put back, the owner is not touched, and the error shows", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  let record = task({ status: "planned", owner: "alex" })
  let count = 0
  const update = vi.fn((input: unknown) => {
    const call = input as { status: TaskRecord["status"] }
    count += 1
    record = task({
      id: "abc123",
      key: "p1:TODO.md:id:abc123",
      status: call.status,
      owner: "alex",
      revision: `sha256:after-${count}`,
    })
    return { task: record, revision: record.revision }
  })
  const start = vi.fn(() => {
    throw new Error("Could not create the worktree")
  })
  renderTasks(() => record, {
    "science.tasks.update": update,
    "sessions.start": start,
  })
  const view = await openTask()
  fireEvent.click(within(view).getByRole("button", { name: "Assign to agent" }))
  fireEvent.click(screen.getByLabelText("New git worktree"))
  await screen.findByTestId("start-branch")
  fireEvent.click(screen.getByRole("button", { name: "Start" }))
  await screen.findByText("Could not create the worktree")
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
  expect(update.mock.calls[0]?.[0]).toMatchObject({ status: "wip" })
  expect((update.mock.calls[0] as unknown[] | undefined)?.[0]).not.toHaveProperty("owner")
  expect(update.mock.calls[1]?.[0]).toMatchObject({
    status: "planned",
    selector: { id: "abc123" },
    expectedRevision: "sha256:after-1",
  })
  expect(update.mock.calls[1]?.[0]).not.toHaveProperty("owner")
  expect(mocks.navigate).not.toHaveBeenCalled()
  warn.mockRestore()
})

test("a refused title save keeps the typed text in the field and shows the error", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const update = vi.fn(() => {
    throw new Error("TODO Markdown changed since it was loaded")
  })
  renderTasks(task({}), { "science.tasks.update": update })
  const view = await openTask()
  const title = within(view).getByLabelText("Title") as HTMLInputElement
  fireEvent.change(title, { target: { value: "Sweep rates" } })
  fireEvent.blur(title)
  await waitFor(() => expect(update).toHaveBeenCalled())
  await screen.findByText("TODO Markdown changed since it was loaded")
  expect((within(view).getByLabelText("Title") as HTMLInputElement).value).toBe("Sweep rates")
  warn.mockRestore()
})

test("a refused description save keeps the typed text", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const update = vi.fn(() => {
    throw new Error("TODO Markdown changed since it was loaded")
  })
  renderTasks(task({ details: "Old." }), { "science.tasks.update": update })
  const view = await openTask()
  const description = within(view).getByLabelText("Description")
  fireEvent.change(description, { target: { value: "New text." } })
  fireEvent.blur(description)
  await waitFor(() => expect(update).toHaveBeenCalled())
  await screen.findByText("TODO Markdown changed since it was loaded")
  expect((within(view).getByLabelText("Description") as HTMLTextAreaElement).value).toBe(
    "New text.",
  )
  warn.mockRestore()
})

test("two quick edits are written one after the other, the second with the new revision", async () => {
  const calls: Array<{ expectedRevision: string; selector: unknown }> = []
  let count = 0
  const update = vi.fn(async (input: unknown) => {
    const call = input as { expectedRevision: string; selector: unknown }
    calls.push(call)
    count += 1
    await new Promise((resolve) => setTimeout(resolve, 20))
    // The listing below keeps returning the old revision, like a poll not yet run.
    return {
      task: task({ id: "abc123", key: "p1:TODO.md:id:abc123", revision: `sha256:after-${count}` }),
      revision: `sha256:after-${count}`,
    }
  })
  renderTasks(task({}), { "science.tasks.update": update })
  const view = await openTask()
  fireEvent.change(within(view).getByLabelText("Status"), { target: { value: "wip" } })
  fireEvent.change(within(view).getByLabelText("Priority"), { target: { value: "high" } })
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
  expect(calls[0]).toMatchObject({ expectedRevision: "sha256:one", selector: { sourceStart: 20 } })
  expect(calls[1]).toMatchObject({ expectedRevision: "sha256:after-1", selector: { id: "abc123" } })
})

test("a lowercase #rq/ value selects its research question without rewriting it", async () => {
  const update = vi.fn()
  renderTasks(task({ rq: "rq1.1" }), { "science.tasks.update": update })
  const view = await openTask()
  const select = within(view).getByLabelText("Research question") as HTMLSelectElement
  await waitFor(() => expect(select.value).toBe("RQ1.1"))
  expect(await within(view).findByTestId("todo-research-branch")).toBeTruthy()
  expect(update).not.toHaveBeenCalled()
})

test("a description changed in the file during an edit is not overwritten without a warning", async () => {
  let record = task({ details: "Old." })
  const update = vi.fn((input: unknown) => {
    const { details } = input as { details: string }
    record = task({ details, revision: "sha256:three" })
    return { task: record, revision: "sha256:three" }
  })
  let served = ""
  renderTasks(
    () => {
      served = record.details
      return record
    },
    { "science.tasks.update": update },
  )
  const view = await openTask()
  const description = within(view).getByLabelText("Description")
  fireEvent.change(description, { target: { value: "Old. Mine." } })
  // An agent changes the details while the user is typing; the list is read again.
  record = task({ details: "Old. Agent notes.", revision: "sha256:two" })
  await act(async () => {
    await lastQueryClient?.invalidateQueries()
  })
  await waitFor(() => expect(served).toBe("Old. Agent notes."))
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  fireEvent.blur(description)
  await screen.findByText(/changed in the TODO file while you were editing/)
  expect(update).not.toHaveBeenCalled()
  expect((within(view).getByLabelText("Description") as HTMLTextAreaElement).value).toBe(
    "Old. Mine.",
  )
  // Leaving the field again saves the typed text over the new one.
  fireEvent.focus(description)
  fireEvent.blur(description)
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
  expect(update.mock.calls[0]?.[0]).toMatchObject({
    details: "Old. Mine.",
    expectedRevision: "sha256:two",
  })
})

test("two quick label adds keep both labels", async () => {
  let count = 0
  const update = vi.fn(async (input: unknown) => {
    const { labels } = input as { labels: string[] }
    count += 1
    await new Promise((resolve) => setTimeout(resolve, 20))
    return {
      task: task({ id: "abc123", labels, revision: `sha256:after-${count}` }),
      revision: `sha256:after-${count}`,
    }
  })
  renderTasks(task({ labels: ["ml"] }), { "science.tasks.update": update })
  const view = await openTask()
  const input = within(view).getByLabelText("Add label")
  fireEvent.change(input, { target: { value: "a" } })
  fireEvent.submit(input)
  fireEvent.change(input, { target: { value: "b" } })
  fireEvent.submit(input)
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
  expect(update.mock.calls[1]?.[0]).toMatchObject({ labels: ["ml", "a", "b"] })
})

test("a failed file pick shows its error in a window notice", async () => {
  renderTasks(task({}), {
    "system.pickFile": () => {
      throw new Error("The file picker could not open")
    },
  })
  const view = await openTask()
  fireEvent.click(within(view).getByRole("button", { name: "Add document or link" }))
  fireEvent.click(screen.getByRole("button", { name: "Choose file…" }))
  await screen.findByText("The file picker could not open")
})

type Check = TaskCheck
const NEEDS_INPUT: Check = {
  state: "needs-input",
  questions: ["How do we know it is done?"],
  error: null,
  checkedAt: 1,
}
const READY: Check = { state: "ready", questions: [], error: null, checkedAt: 2 }

test("Check spec checks an unchecked item; answers to its questions go into the details, then it is checked again", async () => {
  let listed: Check | null = null
  let details = ""
  const checks: Array<{ details: string; force: boolean }> = []
  const update = vi.fn(async (raw: unknown) => {
    details = (raw as { details?: string }).details ?? details
    return { task: task({ id: "t1", details }), revision: "sha256:two" }
  })
  renderTasks(() => task({ id: "t1", details, check: listed }), {
    "science.tasks.checkSpec": async (raw: unknown) => {
      checks.push(raw as { details: string; force: boolean })
      listed = checks.length === 1 ? NEEDS_INPUT : READY
      return listed
    },
    "science.tasks.update": update,
  })
  const view = await openTask()
  const spec = within(view).getByTestId("todo-spec-check")
  fireEvent.click(within(spec).getByRole("button", { name: "Check spec" }))
  await waitFor(() => expect(checks).toHaveLength(1))
  expect(checks[0]).toMatchObject({ details: "", force: true })
  // One line with the number of questions, closed until the user opens it.
  await waitFor(() =>
    expect(within(spec).getByTestId("todo-spec-state").textContent).toBe("Needs input"),
  )
  expect(spec.textContent).toContain("1 question")
  const questions = spec.querySelector("details") as HTMLDetailsElement
  expect(questions.open).toBe(false)
  fireEvent.click(within(spec).getByText("Needs input"))
  expect(questions.open).toBe(true)
  fireEvent.change(within(spec).getByLabelText("How do we know it is done?"), {
    target: { value: "The plot file exists." },
  })
  fireEvent.click(within(spec).getByRole("button", { name: "Add answers and check again" }))
  await waitFor(() => expect(checks).toHaveLength(2))
  expect(update.mock.calls[0]?.[0]).toMatchObject({
    details: "Question: How do we know it is done?\nAnswer: The plot file exists.",
  })
  expect(checks[1]).toMatchObject({
    details: "Question: How do we know it is done?\nAnswer: The plot file exists.",
  })
  await waitFor(() =>
    expect(within(view).getByTestId("todo-spec-state").textContent).toContain("Ready to hand off"),
  )
})

test("Autonomous waits for the answers and opens the session in Project view", async () => {
  let details = ""
  const starts: unknown[] = []
  let listed: Check = READY
  renderTasks(() => task({ id: "t1", details, check: listed }), {
    "science.tasks.checkSpec": async () => {
      listed = READY
      return READY
    },
    "science.tasks.startAutonomous": async (input: unknown) => {
      starts.push(input)
      if (starts.length === 1) listed = NEEDS_INPUT
      return starts.length === 1
        ? { started: false, check: NEEDS_INPUT }
        : { started: true, sessionId: "s1", workspaceId: "w1", check: READY }
    },
    "science.tasks.update": async (raw: unknown) => {
      details = (raw as { details?: string }).details ?? details
      return { task: task({ id: "t1", details }), revision: "sha256:two" }
    },
  })
  const view = await openTask()
  fireEvent.click(within(view).getByRole("button", { name: "Assign to agent" }))
  fireEvent.click(screen.getByLabelText("Autonomous"))
  const model = screen.getByLabelText<HTMLSelectElement>("Model")
  const custom = Array.from(model.options).find((option) => option.text === "Custom")
  fireEvent.change(model, { target: { value: custom?.value } })
  fireEvent.change(screen.getByLabelText("Custom"), { target: { value: "opus-test" } })
  fireEvent.change(screen.getByLabelText("Reasoning effort"), { target: { value: "high" } })
  await screen.findByTestId("start-branch")
  fireEvent.click(screen.getByRole("button", { name: "Start" }))
  await waitFor(() => expect(starts).toHaveLength(1))
  expect(starts[0]).toMatchObject({
    projectId: "p1",
    relPath: "TODO.md",
    selector: { id: "t1" },
    agentId: "claude-code",
    model: "opus-test",
    effort: "high",
  })
  const spec = within(view).getByTestId("todo-spec-check")
  await waitFor(() =>
    expect(spec.textContent).toContain("The autonomous agent starts once the check passes."),
  )
  // The agent waits for the answers, so the questions are open.
  expect((spec.querySelector("details") as HTMLDetailsElement).open).toBe(true)
  fireEvent.change(await within(spec).findByLabelText("How do we know it is done?"), {
    target: { value: "The plot file exists." },
  })
  fireEvent.click(within(spec).getByRole("button", { name: "Add answers and check again" }))
  await waitFor(() => expect(starts).toHaveLength(2))
  await waitFor(() =>
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/projects/$projectId",
      params: { projectId: "p1" },
    }),
  )
  // The waiting start keeps the chosen model and effort.
  expect(starts[1]).toMatchObject({ model: "opus-test", effort: "high" })
  fireEvent.click(within(view).getByRole("button", { name: "Assign to agent" }))
  expect(((await screen.findByLabelText("Model")) as HTMLSelectElement).value).toBe("opus-test")
  expect((screen.getByLabelText("Reasoning effort") as HTMLSelectElement).value).toBe("high")
})

test("opening an item with no verdict starts no check", async () => {
  const check = vi.fn()
  renderTasks(task({ id: "t1", check: null }), { "science.tasks.checkSpec": check })
  const view = await openTask()
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300))
  })
  expect(check).not.toHaveBeenCalled()
  expect(within(view).queryByTestId("todo-spec-state")).toBeNull()
  expect(within(view).getByRole("button", { name: "Check spec" })).toBeTruthy()
})

test("a failed check shows its reason", async () => {
  renderTasks(
    task({
      id: "t1",
      check: { state: "failed", questions: [], error: "not signed in", checkedAt: 1 },
    }),
    {},
  )
  const spec = within(await openTask()).getByTestId("todo-spec-check")
  expect(within(spec).getByTestId("todo-spec-state").textContent).toBe("Spec check failed")
  expect(within(spec).getByText("not signed in")).toBeTruthy()
  expect(within(spec).getByRole("button", { name: "Check again" })).toBeTruthy()
})

test("an assignee conflict over an agent owner preselects Keep GitHub", async () => {
  const conflict = (preselect: "github" | undefined) =>
    task({
      issue: 5,
      owner: "codex",
      issueSync: {
        url: "https://github.com/example/repo/issues/5",
        conflict: {
          fields: ["assignee"],
          todo: { assignee: "codex" },
          github: { assignee: "alice" },
          ...(preselect ? { preselect } : {}),
        },
        error: null,
        syncedAt: 1,
      },
    })
  renderTasks(conflict("github"), { "science.tasks.issueComments": () => [] })
  const view = await openTask()
  const box = await within(view).findByTestId("issue-conflict")
  expect(
    within(box).getByRole("button", { name: "Keep GitHub" }).getAttribute("data-preselected"),
  ).toBe("true")
  expect(
    within(box).getByRole("button", { name: "Keep TODO" }).getAttribute("data-preselected"),
  ).toBe("false")
  cleanup()

  // Any other conflict preselects neither.
  renderTasks(conflict(undefined), { "science.tasks.issueComments": () => [] })
  const other = await within(await openTask()).findByTestId("issue-conflict")
  expect(
    within(other).getByRole("button", { name: "Keep GitHub" }).getAttribute("data-preselected"),
  ).toBe("false")
})

test("the issue icon on a card links an issue (search, pick) or creates one, as in the TODO view", async () => {
  let current = task({})
  const link = vi.fn(() => {
    current = task({ issue: 7 })
    return { task: current, revision: "sha256:two" }
  })
  const search = vi.fn(() => [{ number: 7, title: "Fix the loader", state: "OPEN" }])
  renderTasks(() => current, {
    "science.tasks.linkIssue": link,
    "science.tasks.searchIssues": search,
  })
  const frame = await screen.findByTestId("task-card-frame-p1:TODO.md:source:20")
  fireEvent.click(within(frame).getByRole("button", { name: "Link a GitHub issue" }))
  const menu = screen.getByRole("dialog", { name: "Link a GitHub issue" })
  fireEvent.click(within(menu).getByRole("button", { name: "Link issue" }))
  fireEvent.change(within(menu).getByLabelText("Search issues"), { target: { value: "loader" } })
  fireEvent.click(await within(menu).findByText("Fix the loader"))
  await waitFor(() => expect(link).toHaveBeenCalled())
  expect(link).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "p1",
      relPath: "TODO.md",
      selector: { key: "p1:TODO.md:source:20" },
      issue: 7,
    }),
  )
  // Linked: the pill shows in place of the icon. The TODO view did not open.
  await waitFor(() =>
    expect(within(frame).queryByRole("button", { name: "Link a GitHub issue" })).toBeNull(),
  )
  expect(within(frame).getByTestId("task-issue-pill").textContent).toBe("7")
  expect(screen.queryByTestId("todo-view")).toBeNull()
  cleanup()

  // Create issue, and a failure shows in the pop-up.
  const create = vi.fn(() => {
    throw new Error("GitHub CLI (gh) is not signed in.")
  })
  renderTasks(task({}), { "science.tasks.createIssue": create })
  const other = await screen.findByTestId("task-card-frame-p1:TODO.md:source:20")
  fireEvent.click(within(other).getByRole("button", { name: "Link a GitHub issue" }))
  const popup = screen.getByRole("dialog", { name: "Link a GitHub issue" })
  fireEvent.click(within(popup).getByRole("button", { name: "Create issue" }))
  await waitFor(() => expect(create).toHaveBeenCalled())
  expect((await within(popup).findByTestId("link-issue-error")).textContent).toContain(
    "not signed in",
  )
})

test("GitHub setup from comments keeps the typed URL when sync reports a missing remote", async () => {
  // jsdom has no native modal behavior. The Electron tests cover the real dialog.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  const error = "Add a GitHub remote to connect this project to GitHub."
  let record = task({ issue: 7 })
  let connected = false
  const sync = vi.fn(() => {
    if (connected) record = task({ issue: 7 })
  })
  renderTasks(() => record, {
    "science.tasks.issueComments": () => {
      if (!connected) throw new Error(error)
      return []
    },
    "science.tasks.syncIssues": sync,
    "projects.addGitHubRemote": () => {
      connected = true
    },
  })
  const view = await openTask()
  const comments = within(view).getByTestId("issue-comments")
  fireEvent.click(await within(comments).findByRole("button", { name: "Set up GitHub" }))
  const url = "git@github.com:example/repo.git"
  fireEvent.change(screen.getByLabelText("GitHub repository URL"), { target: { value: url } })
  record = task({ issue: 7, issueSync: { error, url: null, conflict: null, syncedAt: null } })
  await act(async () => {
    await lastQueryClient?.invalidateQueries()
  })
  await within(within(view).getByTestId("todo-git-issue")).findByText(error)
  expect((screen.getByLabelText("GitHub repository URL") as HTMLInputElement).value).toBe(url)
  fireEvent.click(screen.getByRole("button", { name: "Connect repository" }))
  await within(comments).findByText("No comments")
  await waitFor(() => expect(sync).toHaveBeenCalledWith({ projectId: "p1" }))
})
