import type { Project } from "@pi-lab/local-db"
import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { QueryClient } from "@tanstack/react-query"
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AppProviders } from "../../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../test/fakeTrpcClient"
import type { TaskSource } from "./ScienceTasks/TasksWorkspace"

const mocks = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }))
vi.mock("../../../../Terminal", () => ({
  Terminal: ({ sessionId }: { sessionId?: string }) => (
    <div data-testid="terminal" data-session-id={sessionId} />
  ),
}))

const { ScienceTasks } = await import("./ScienceTasks")
const { ScienceAnalysis } = await import("./ScienceAnalysis")

function sessionHandlers(): FakeHandlers {
  return {
    "workspaces.ensureMain": () => ({ id: "ws-1" }),
    "settings.get": () => ({
      editor: DEFAULT_EDITOR_SETTINGS,
      agents: { defaultAgentId: "claude-code" },
    }),
    "system.homeDir": () => "/Users/ada",
    "settings.updateEditor": () => ({}),
    "agents.list": () => [
      { id: "claude-code", label: "Claude Code", available: true, executable: "/usr/bin/claude" },
    ],
    "agents.projectChoice": () => ({ agentId: null, storage: "app" }),
    "terminal.list": () => [],
    "terminal.kill": () => ({ ok: true }),
    "files.tree": () => [],
    "science.skills.list": () => ({ skills: [], roots: [] }),
    "automations.list": () => [],
  }
}

function mount(element: React.ReactElement, handlers: FakeHandlers) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <AppProviders client={createFakeTrpcClient(handlers)} queryClient={queryClient}>
      {element}
    </AppProviders>,
  )
}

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

function project(id: string, name: string): Project {
  return {
    id,
    name,
    repoPath: `/repos/${name}`,
    defaultBranch: "main",
    color: null,
    thumbnail: null,
    gradient: null,
    digitalRain: false,
    metadata: null,
    taskRelPath: null,
    mainRelPath: null,
    typeId: "general",
    agentConfig: null,
    sortIndex: 0,
    sortOrder: null,
    archivedAt: null,
    createdAt: 0,
    updatedAt: 0,
    lastOpenedAt: 0,
  }
}

beforeEach(() => {
  window.localStorage.clear()
  mocks.navigate.mockReset()
})
afterEach(() => cleanup())

describe("science view top bars", () => {
  test("Tasks keeps its project filter without the shortcut menu", () => {
    mount(<ScienceTasks initialProjectId={undefined} focusSession={null} />, {
      ...sessionHandlers(),
      "science.tasks.list": () => ({ tasks: [], sources: [source("p1", "alpha")] }),
    })
    expect(screen.getByTestId("tasks-project-select")).toBeTruthy()
    expect(screen.queryByTestId("tasks-shortcuts-add")).toBeNull()
    expect(screen.getByTestId("tasks-research-diary")).toBeTruthy()
  })

  test("Analysis keeps its project picker and actions without the shortcut menu", () => {
    mount(<ScienceAnalysis initialProjectId={undefined} initialFile={null} focusSession={null} />, {
      ...sessionHandlers(),
      "projects.list": () => [project("p1", "alpha")],
      "projects.capabilities": () => ({ git: true }),
      "workflows.status": () => ({ planResearch: null, fetchExperiments: null }),
      "science.analysis.listFiles": () => ({ groups: [], total: 0, truncated: false }),
    })
    expect(screen.getByTestId("analysis-project-select")).toBeTruthy()
    expect(screen.queryByTestId("analysis-shortcuts-add")).toBeNull()
    expect(screen.getByTestId("analysis-analyze-experiments")).toBeTruthy()
  })
})
