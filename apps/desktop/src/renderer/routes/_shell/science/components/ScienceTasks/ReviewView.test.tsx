import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { QueryClient } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { observable } from "@trpc/server/observable"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../../test/fakeTrpcClient"
import type { TaskRecord, TaskSessionInfo, TaskSource } from "./TasksWorkspace"

/**
 * Component tests for the review of an agent's work on a task, opened from
 * Tasks. The tRPC server and the router are fakes (mocked);
 * tests/e2e/tasks.spec.ts covers the real app.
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
  headings: [{ key: "heading:7", label: "Implementation", path: ["TODO", "Implementation"] }],
  boardHeadings: [{ key: "heading:7", label: "Implementation", path: ["TODO", "Implementation"] }],
}

function task(overrides: Partial<TaskRecord>): TaskRecord {
  return {
    key: "p1:TODO.md:id:t1",
    id: "t1",
    projectId: "p1",
    projectName: "Alpha",
    relPath: "TODO.md",
    revision: "sha256:one",
    title: "Sweep learning rates",
    details: "Use a log scale.",
    status: "review",
    priority: null,
    labels: [],
    owner: "codex",
    rq: "RQ1",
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

const SESSION: TaskSessionInfo = {
  sessionId: "s1",
  projectId: "p1",
  workspaceId: "ws-1",
  agentId: "codex",
  taskRelPath: "TODO.md",
  taskId: "t1",
  baseCommit: "abc",
  live: true,
  state: "waiting",
  waitingReason: "turn-complete",
  createdAt: 1,
}

function renderTasks(record: TaskRecord, handlers: FakeHandlers) {
  const client = createFakeTrpcClient({
    "science.tasks.syncIssues": () => undefined,
    "science.tasks.list": () => ({ tasks: [record], sources: [SOURCE] }),
    "science.tasks.researchQuestions": () => ({
      research: {
        relPath: "RESEARCH.md",
        found: true,
        questions: [{ id: "RQ1", title: "Warmup", question: "Does warmup help?" }],
      },
      experiments: { relPath: "EXPERIMENTS.md", found: true, subquestions: [] },
    }),
    "science.tasks.activity": () => ({ state: "ready", entries: [] }),
    "science.tasks.reviewChanges": () => ({
      checkout: "/work/alpha",
      base: "abc",
      files: [
        { path: "train.py", change: "modified" },
        { path: "figures/loss.png", change: "added" },
      ],
      artefacts: ["figures/loss.png"],
      diff: "diff --git a/train.py b/train.py\n-print('v1')\n+print('v2')\n",
      diffTruncated: false,
      pr: { number: 54, url: "https://github.com/example/repo/pull/54" },
      prNote: null,
    }),
    "chat.view": () =>
      observable((emit) => {
        emit.next({
          sessionId: "s1",
          agentId: "codex",
          supported: true,
          state: "done",
          items: [
            { kind: "user", id: "u1", text: "Work on the task", at: 1 },
            { kind: "assistant", id: "a1", text: "Warmup lowers the loss spikes.", at: 2 },
          ],
          prompt: null,
        })
      }),
    "sessions.taskSessions": () => [SESSION],
    "agents.list": () => [{ id: "codex", label: "Codex" }],
    "settings.get": () => ({
      editor: DEFAULT_EDITOR_SETTINGS,
      agents: { defaultAgentId: "codex" },
    }),
    "system.homeDir": () => "/Users/ada",
    "agents.projectChoice": () => ({ agentId: null, storage: "app" }),
    "workspaces.ensureMain": () => ({ id: "ws-1" }),
    "terminal.list": () => [],
    "files.tree": () => [],
    ...handlers,
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <ScienceTasks initialProjectId="p1" />
    </AppProviders>,
  )
}

/** Open the review from the card's Review button. */
async function openReview(): Promise<HTMLElement> {
  const frame = await screen.findByTestId("task-card-frame-p1:TODO.md:id:t1")
  expect(within(frame).getByTestId("task-review-badge").textContent).toBe("Waiting for review")
  fireEvent.click(await within(frame).findByRole("button", { name: "Review" }))
  return screen.findByTestId("task-review")
}

beforeEach(() => {
  window.localStorage.clear()
  mocks.navigate.mockReset()
})
afterEach(() => cleanup())

test("the review shows the agent's summary, the files changed, the artefacts and the research question", async () => {
  renderTasks(task({}), {})
  const review = await openReview()
  expect(await within(review).findByText("Warmup lowers the loss spikes.")).toBeTruthy()
  const files = await within(review).findByTestId("review-files")
  expect(files.textContent).toContain("train.py")
  expect(files.textContent).toContain("figures/loss.png")
  expect(within(review).getByTestId("review-artefacts").textContent).toContain("loss.png")
  expect(within(review).getByRole("link", { name: "#54" }).getAttribute("href")).toBe(
    "https://github.com/example/repo/pull/54",
  )
  fireEvent.click(within(review).getByRole("button", { name: "Show full diff" }))
  expect(within(review).getByTestId("review-diff").textContent).toContain("+print('v2')")
  expect((await within(review).findByTestId("review-research")).textContent).toContain(
    "Does warmup help?",
  )
})

test("Approve marks the task done and approved", async () => {
  const update = vi.fn(() => ({
    task: task({ status: "done", review: "approved" }),
    revision: "sha256:two",
  }))
  renderTasks(task({}), { "science.tasks.update": update })
  const review = await openReview()
  fireEvent.click(within(review).getByRole("button", { name: "Approve" }))
  await waitFor(() => expect(update).toHaveBeenCalled())
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ status: "done", review: "approved", selector: { id: "t1" } }),
  )
  await waitFor(() => expect(screen.queryByTestId("task-review")).toBeNull())
})

test("Send back puts the task back in WIP with the note in its details, and sends the note to the agent", async () => {
  const update = vi.fn(() => ({
    task: task({ status: "wip", review: "changes" }),
    revision: "sha256:two",
  }))
  const send = vi.fn(() => ({ status: "sent" }))
  renderTasks(task({}), { "science.tasks.update": update, "chat.send": send })
  const review = await openReview()
  fireEvent.change(within(review).getByLabelText("Review note"), {
    target: { value: "Also try a cosine schedule." },
  })
  expect(
    (within(review).getByLabelText("Send the note to the agent session") as HTMLInputElement)
      .checked,
  ).toBe(true)
  fireEvent.click(within(review).getByRole("button", { name: "Send back" }))
  await waitFor(() => expect(send).toHaveBeenCalled())
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      status: "wip",
      review: "changes",
      details: `Use a log scale.\nReview (${today}): Also try a cosine schedule.`,
    }),
  )
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: "s1", text: "Also try a cosine schedule." }),
  )
})

test("the card shows Approved or Sent back from the task's review tag", async () => {
  renderTasks(task({ status: "wip", review: "changes" }), {})
  const frame = await screen.findByTestId("task-card-frame-p1:TODO.md:id:t1")
  expect(within(frame).getByTestId("task-review-badge").textContent).toBe("Sent back")
  cleanup()
  renderTasks(task({ status: "done", review: "approved" }), {})
  fireEvent.click(await screen.findByRole("button", { name: "Display" }))
  fireEvent.click(screen.getByRole("button", { name: "Show done" }))
  const done = await screen.findByTestId("task-card-frame-p1:TODO.md:id:t1")
  expect(within(done).getByTestId("task-review-badge").textContent).toBe("Approved")
})
