import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { QueryClient } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient } from "../../../../../test/fakeTrpcClient"
import type { TaskRecord, TaskSource } from "./TasksWorkspace"

/**
 * Component test for the Tasks header switch between the task view and the
 * Markdown editor on the TODO file. The tRPC server is a fake that keeps one
 * file in memory with the server's revision rule (mocked); CodeMirror is
 * replaced by a textarea, as jsdom has no layout. The e2e test covers the real
 * app, server and editor.
 */
const mocks = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }))
vi.mock("../../../../../Terminal", () => ({ Terminal: () => <div data-testid="terminal" /> }))
vi.mock("../../../../../Editor/components/CodeMirrorBuffer", () => ({
  CodeMirrorBuffer: ({
    relPath,
    initialDoc,
    onChange,
    onSave,
  }: {
    relPath: string
    initialDoc: string
    onChange: (doc: string) => void
    onSave: () => void
  }) => (
    <textarea
      data-testid={`editor-${relPath}`}
      defaultValue={initialDoc}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "s" && event.metaKey) onSave()
      }}
    />
  ),
}))

const { ScienceTasks } = await import("./ScienceTasks")

/** The fake TODO file on disk: its text and the revision the server would give it. */
const disk = { content: "", revision: "" }
let revisions = 0
function writeDisk(content: string): void {
  revisions += 1
  disk.content = content
  disk.revision = `sha256:${revisions}`
}

function source(): TaskSource {
  return {
    projectId: "p1",
    projectName: "Alpha",
    state: "ready",
    relPath: "TODO.md",
    path: "/repo/TODO.md",
    candidates: ["TODO.md"],
    revision: disk.revision,
    headings: [],
    boardHeadings: [],
  }
}

/** One task per `- [ ]` line of the fake file, so a re-read shows Markdown edits. */
function tasksOnDisk(): TaskRecord[] {
  return disk.content
    .split("\n")
    .filter((line) => line.startsWith("- [ ] "))
    .map((line, index) => ({
      key: `p1-${index}`,
      id: null,
      projectId: "p1",
      projectName: "Alpha",
      relPath: "TODO.md",
      revision: disk.revision,
      title: line.slice(6),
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
      heading: null,
      boardHeadingKey: null,
      parentKey: null,
      source: { start: 0, end: 10, line: index + 1 },
    }))
}

const writes: { expectedRevision: string; content: string }[] = []

function renderTasks(initialProjectId: string | undefined) {
  const client = createFakeTrpcClient({
    "science.tasks.list": () => ({ tasks: tasksOnDisk(), sources: [source()] }),
    "science.tasks.readMarkdown": () => ({ ...disk }),
    "science.tasks.writeMarkdown": (input) => {
      const { expectedRevision, content } = input as { expectedRevision: string; content: string }
      writes.push({ expectedRevision, content })
      if (expectedRevision !== disk.revision) {
        throw new Error("TODO Markdown changed since it was loaded")
      }
      writeDisk(content)
      return { revision: disk.revision }
    },
    "science.tasks.pullRequests": () => [],
    "sessions.taskSessions": () => [],
    "agents.list": () => [],
    "settings.get": () => ({
      editor: DEFAULT_EDITOR_SETTINGS,
      agents: { defaultAgentId: "claude-code" },
    }),
    "system.homeDir": () => "/Users/ada",
    "agents.projectChoice": () => ({ agentId: null, storage: "app" }),
    "terminal.list": () => [],
    "files.tree": () => [],
    "diary.open": () => new Promise(() => {}),
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <ScienceTasks initialProjectId={initialProjectId} focusSession={null} />
    </AppProviders>,
  )
}

function switchButton(name: "Task view" | "Markdown"): HTMLButtonElement {
  return within(screen.getByTestId("tasks-markdown-switch")).getByRole("button", {
    name,
  }) as HTMLButtonElement
}

function cardTitles(): string[] {
  return screen.getAllByTestId("task-card").map((card) => card.textContent ?? "")
}

beforeEach(() => {
  window.localStorage.clear()
  writes.length = 0
  writeDisk("# Work\n- [ ] First\n")
})
afterEach(() => cleanup())

test("the switch needs one project: with All projects it is off", async () => {
  renderTasks(undefined)
  await waitFor(() => expect(screen.getAllByTestId("task-card")).toHaveLength(1))
  expect(switchButton("Markdown").disabled).toBe(true)
})

test("Markdown shows the TODO file; a save writes it with the revision read, and the task view re-reads it", async () => {
  renderTasks("p1")
  await waitFor(() => expect(cardTitles()).toEqual([expect.stringContaining("First")]))
  fireEvent.click(switchButton("Markdown"))
  expect(switchButton("Markdown").getAttribute("aria-pressed")).toBe("true")
  const editor = (await screen.findByTestId("editor-TODO.md")) as HTMLTextAreaElement
  expect(editor.value).toBe("# Work\n- [ ] First\n")
  expect(screen.getByTestId("tasks-board").hidden).toBe(true)

  const read = disk.revision
  fireEvent.change(editor, { target: { value: "# Work\n- [ ] First\n- [ ] Second\n" } })
  expect(screen.getByTestId("tasks-markdown-dirty")).toBeTruthy()
  fireEvent.keyDown(editor, { key: "s", metaKey: true })
  await waitFor(() => expect(screen.queryByTestId("tasks-markdown-dirty")).toBeNull())
  expect(writes).toEqual([
    { expectedRevision: read, content: "# Work\n- [ ] First\n- [ ] Second\n" },
  ])

  fireEvent.click(switchButton("Task view"))
  await waitFor(() =>
    expect(cardTitles()).toEqual([
      expect.stringContaining("First"),
      expect.stringContaining("Second"),
    ]),
  )
  expect(screen.queryByTestId("editor-TODO.md")).toBeNull()
})

test("switching back saves unsaved edits first", async () => {
  renderTasks("p1")
  await waitFor(() => expect(switchButton("Markdown").disabled).toBe(false))
  fireEvent.click(switchButton("Markdown"))
  const editor = (await screen.findByTestId("editor-TODO.md")) as HTMLTextAreaElement
  fireEvent.change(editor, { target: { value: "# Work\n- [ ] Renamed\n" } })
  fireEvent.click(switchButton("Task view"))
  await waitFor(() => expect(cardTitles()).toEqual([expect.stringContaining("Renamed")]))
  expect(disk.content).toBe("# Work\n- [ ] Renamed\n")
})

test("the editor follows the file while there are no unsaved edits", async () => {
  renderTasks("p1")
  await waitFor(() => expect(switchButton("Markdown").disabled).toBe(false))
  fireEvent.click(switchButton("Markdown"))
  await screen.findByTestId("editor-TODO.md")
  writeDisk("# Work\n- [ ] Changed by an agent\n")
  await waitFor(
    () =>
      expect((screen.getByTestId("editor-TODO.md") as HTMLTextAreaElement).value).toBe(
        "# Work\n- [ ] Changed by an agent\n",
      ),
    { timeout: 5_000 },
  )
})

test("a file changed on disk while there are unsaved edits: the save is refused, the edits are kept", async () => {
  renderTasks("p1")
  await waitFor(() => expect(switchButton("Markdown").disabled).toBe(false))
  fireEvent.click(switchButton("Markdown"))
  const editor = (await screen.findByTestId("editor-TODO.md")) as HTMLTextAreaElement
  const read = disk.revision
  fireEvent.change(editor, { target: { value: "# Work\n- [ ] My edit\n" } })
  writeDisk("# Work\n- [ ] Changed by an agent\n")

  // The editor keeps the typed text and says the file changed.
  await screen.findByTestId("tasks-markdown-changed", {}, { timeout: 5_000 })
  expect((screen.getByTestId("editor-TODO.md") as HTMLTextAreaElement).value).toBe(
    "# Work\n- [ ] My edit\n",
  )

  // Saving sends the revision that was read, and the server refuses it.
  fireEvent.keyDown(screen.getByTestId("editor-TODO.md"), { key: "s", metaKey: true })
  await waitFor(() => expect(writes).toHaveLength(1))
  expect(writes[0]?.expectedRevision).toBe(read)
  expect(disk.content).toBe("# Work\n- [ ] Changed by an agent\n")
  await screen.findByText("TODO Markdown changed since it was loaded")

  // Switching back also tries to save, is refused, and stays on the Markdown.
  fireEvent.click(switchButton("Task view"))
  await waitFor(() => expect(writes).toHaveLength(2))
  expect(screen.getByTestId("editor-TODO.md")).toBeTruthy()
  expect(disk.content).toBe("# Work\n- [ ] Changed by an agent\n")

  // Reload from file drops the edits and shows the file.
  fireEvent.click(screen.getByRole("button", { name: "Reload from file" }))
  await waitFor(() =>
    expect((screen.getByTestId("editor-TODO.md") as HTMLTextAreaElement).value).toBe(
      "# Work\n- [ ] Changed by an agent\n",
    ),
  )
  expect(screen.queryByTestId("tasks-markdown-changed")).toBeNull()
  expect(screen.queryByTestId("tasks-markdown-dirty")).toBeNull()
})

test("edits whose save is refused when the view closes are kept and shown again", async () => {
  window.localStorage.setItem("pi-lab.currentProject", "p1")
  renderTasks(undefined)
  await waitFor(() => expect(switchButton("Markdown").disabled).toBe(false))
  fireEvent.click(switchButton("Markdown"))
  const editor = (await screen.findByTestId("editor-TODO.md")) as HTMLTextAreaElement
  fireEvent.change(editor, { target: { value: "# Work\n- [ ] My edit\n" } })
  writeDisk("# Work\n- [ ] Changed by an agent\n")
  await screen.findByTestId("tasks-markdown-changed", {}, { timeout: 5_000 })

  // All projects closes the Markdown view; its save is refused.
  fireEvent.click(screen.getByTestId("tasks-project-select"))
  fireEvent.click(screen.getByRole("option", { name: "All projects" }))
  await waitFor(() => expect(screen.queryByTestId("editor-TODO.md")).toBeNull())
  await waitFor(() => expect(writes).toHaveLength(1))
  expect(disk.content).toBe("# Work\n- [ ] Changed by an agent\n")

  fireEvent.click(screen.getByTestId("tasks-project-select"))
  fireEvent.click(screen.getByRole("option", { name: "Alpha" }))
  await waitFor(() => expect(switchButton("Markdown").disabled).toBe(false))
  fireEvent.click(switchButton("Markdown"))
  await waitFor(() =>
    expect((screen.getByTestId("editor-TODO.md") as HTMLTextAreaElement).value).toBe(
      "# Work\n- [ ] My edit\n",
    ),
  )
  await screen.findByTestId("tasks-markdown-changed", {}, { timeout: 5_000 })
})
