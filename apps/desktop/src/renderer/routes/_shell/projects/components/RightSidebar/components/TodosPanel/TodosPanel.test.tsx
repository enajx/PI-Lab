import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, test } from "vitest"
import { AppProviders } from "../../../../../../../providers/AppProviders"
import { createFakeTrpcClient } from "../../../../../../../test/fakeTrpcClient"
import { TodosPanel } from "./TodosPanel"

/**
 * Component test for the project view's TODOs panel: the toggle between the
 * TODO Markdown and the grouped view, grouped by status or by worktree.
 * Mocked tRPC client (fake handlers); the E2E spec covers the real server.
 */

const MINUTE = 60_000

function task(key: string, title: string, status: string, projectId = "p1") {
  return {
    key,
    id: key,
    projectId,
    projectName: projectId === "p1" ? "Lab repo" : "Other",
    relPath: "TODO.md",
    revision: "r1",
    title,
    details: "",
    status,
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
    source: { start: 0, end: 0, line: 1 },
    check: null,
  }
}

function session(
  taskId: string,
  workspaceId: string,
  state: "working" | "waiting" | "exited",
  minutesAgo: number,
) {
  return {
    sessionId: `s-${taskId}`,
    projectId: "p1",
    workspaceId,
    agentId: "claude-code",
    taskRelPath: "TODO.md",
    taskId,
    baseCommit: null,
    live: state !== "exited",
    state,
    waitingReason: state === "waiting" ? "question" : null,
    createdAt: Date.now() - minutesAgo * MINUTE,
  }
}

function workspace(id: string, kind: "branch" | "worktree", branch: string) {
  return { id, projectId: "p1", worktreeId: null, kind, name: branch, branch }
}

function renderPanel() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient({
    "projects.get": () => ({ id: "p1", name: "Lab repo", taskRelPath: "TODO.md" }),
    "projects.markdownCandidates": () => [],
    "files.read": () => ({ status: "text", exists: true, content: "# Markdown tasks\n" }),
    "science.tasks.list": () => ({
      sources: [],
      tasks: [
        task("t1", "Answer the agent", "planned"),
        task("t2", "Train model", "wip"),
        task("t3", "Check plots", "review"),
        task("t4", "Write notes", "planned"),
        task("t5", "Old step", "done"),
        task("t6", "Other project task", "planned", "p2"),
      ],
    }),
    "sessions.taskSessions": () => [
      session("t1", "ws-2", "waiting", 5),
      session("t2", "ws-1", "working", 120),
      session("t3", "ws-2", "exited", 60 * 24 * 2),
    ],
    "workspaces.list": () => [
      workspace("ws-1", "branch", "main"),
      workspace("ws-2", "worktree", "pi-lab/answer"),
    ],
    "agents.list": () => [
      { id: "claude-code", label: "Claude Code", available: true, executable: "claude" },
    ],
  })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      <TodosPanel projectId="p1" workspaceId="ws-1" />
    </AppProviders>,
  )
}

/** Each shown group as [header text, row titles]. */
function groups(): Array<[string, string[]]> {
  return screen.getAllByTestId("todo-group").map((group) => [
    within(group).getByTestId("todo-group-header").textContent ?? "",
    within(group)
      .queryAllByTestId("todo-row-title")
      .map((row) => row.textContent ?? ""),
  ])
}

function row(title: string): HTMLElement {
  const found = screen
    .getAllByTestId("todo-row")
    .find((element) => within(element).getByTestId("todo-row-title").textContent === title)
  if (!found) throw new Error(`No row ${title}`)
  return found
}

beforeEach(() => {
  window.localStorage.clear()
})

describe("TodosPanel grouped view", () => {
  test("shows the Markdown by default and switches to tasks grouped by status", async () => {
    renderPanel()
    await waitFor(() =>
      expect(screen.getByTestId("panel-todos").textContent).toContain("Markdown tasks"),
    )

    fireEvent.click(screen.getByRole("button", { name: "Grouped view" }))
    await waitFor(() => expect(screen.getAllByTestId("todo-row")).toHaveLength(5))
    expect(
      screen.getByRole("button", { name: "Group by status" }).getAttribute("aria-pressed"),
    ).toBe("true")
    expect(groups()).toEqual([
      ["Waiting for input1", ["Answer the agent"]],
      ["Working1", ["Train model"]],
      ["In review1", ["Check plots"]],
      ["To do1", ["Write notes"]],
      ["Done1", ["Old step"]],
    ])

    const waiting = row("Answer the agent")
    expect(waiting.getAttribute("data-status")).toBe("waiting")
    expect(within(waiting).getByTestId("todo-row-meta").textContent).toBe(
      "pi-lab/answer · Claude Code",
    )
    expect(within(waiting).getByTestId("todo-row-time").textContent).toBe("5 minutes ago")
    expect(within(waiting).getByTestId("todo-row-attention")).toBeTruthy()
    expect(within(row("Check plots")).getByTestId("todo-row-attention")).toBeTruthy()
    expect(within(row("Train model")).queryByTestId("todo-row-attention")).toBeNull()
    expect(within(row("Train model")).getByTestId("todo-row-time").textContent).toBe("2 hours ago")
    expect(within(row("Write notes")).queryByTestId("todo-row-meta")).toBeNull()
    expect(within(row("Write notes")).queryByTestId("todo-row-time")).toBeNull()
  })

  test("groups by worktree with the repo, the branch and the current tag, and remembers the choice", async () => {
    renderPanel()
    fireEvent.click(await screen.findByRole("button", { name: "Grouped view" }))
    fireEvent.click(await screen.findByRole("button", { name: "Group by worktree" }))
    await waitFor(() =>
      expect(groups()).toEqual([
        ["Lab repomaincurrent1", ["Train model"]],
        ["Lab repopi-lab/answer2", ["Answer the agent", "Check plots"]],
        ["No agent session2", ["Write notes", "Old step"]],
      ]),
    )
    expect(window.localStorage.getItem("pi-lab.projectView.todosView")).toBe("grouped")
    expect(window.localStorage.getItem("pi-lab.projectView.todosGroupBy")).toBe("worktree")

    fireEvent.click(screen.getByRole("button", { name: "Markdown view" }))
    await waitFor(() =>
      expect(screen.getByTestId("panel-todos").textContent).toContain("Markdown tasks"),
    )
  })
})
