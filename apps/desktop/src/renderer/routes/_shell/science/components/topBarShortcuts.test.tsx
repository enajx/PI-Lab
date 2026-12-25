import type { Project } from "@pi-lab/local-db"
import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { QueryClient } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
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
const { HeaderShortcuts } = await import("../../../../components/HeaderShortcuts/HeaderShortcuts")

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

function analysisHandlers(): FakeHandlers {
  return {
    ...sessionHandlers(),
    "projects.list": () => [project("p1", "alpha")],
    "projects.capabilities": () => ({ git: true }),
    "workflows.status": () => ({ planResearch: null, fetchExperiments: null }),
    "science.analysis.listFiles": () => ({ groups: [], total: 0, truncated: false }),
  }
}

beforeEach(() => {
  window.localStorage.clear()
  mocks.navigate.mockReset()
})
afterEach(() => cleanup())

describe("science view top bars", () => {
  test("Tasks keeps its project filter and disables project diary across all projects", () => {
    mount(<ScienceTasks initialProjectId={undefined} />, {
      ...sessionHandlers(),
      "science.tasks.list": () => ({ tasks: [], sources: [source("p1", "alpha")] }),
    })
    expect(screen.getByTestId("tasks-project-select")).toBeTruthy()
    expect(screen.queryByTestId("tasks-shortcuts-add")).toBeNull()
    expect(screen.getByTestId("tasks-research-diary").hasAttribute("disabled")).toBe(true)
  })

  test("Analysis keeps its project picker and actions without the shortcut menu", () => {
    mount(
      <ScienceAnalysis initialProjectId={undefined} initialFile={null} focusSession={null} />,
      analysisHandlers(),
    )
    expect(screen.getByTestId("analysis-project-select")).toBeTruthy()
    expect(screen.queryByTestId("analysis-shortcuts-add")).toBeNull()
    expect(screen.getByTestId("analysis-analyze-experiments")).toBeTruthy()
  })

  test("Analyze experiments still opens its session in Analysis", async () => {
    const started: unknown[] = []
    mount(<ScienceAnalysis initialProjectId={undefined} initialFile={null} focusSession={null} />, {
      ...analysisHandlers(),
      "sessions.startAnalyzeExperiments": (input) => {
        started.push(input)
        return {
          sessionId: "analyze-1",
          workspaceId: "ws-1",
          kind: "branch",
          agentId: "claude-code",
          warning: null,
        }
      },
    })
    const button = await screen.findByTestId("analysis-analyze-experiments")
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false))
    fireEvent.click(button)
    await waitFor(() =>
      expect(started).toEqual([{ projectId: "p1", launchId: expect.any(String) }]),
    )
    const panel = screen.getByTestId("science-sessions")
    expect((await within(panel).findByTestId("terminal")).getAttribute("data-session-id")).toBe(
      "analyze-1",
    )
  })

  test("Report still shows errors when the report skill is missing", async () => {
    mount(<ScienceAnalysis initialProjectId={undefined} initialFile={null} focusSession={null} />, {
      ...analysisHandlers(),
      "sessions.startReport": () => {
        throw new Error('The report skill "experiment-report" was not found.')
      },
    })
    const button = await screen.findByTestId("analysis-report")
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false))
    fireEvent.click(button)
    expect((await screen.findByTestId("analysis-shortcut-error")).textContent).toContain(
      'The report skill "experiment-report" was not found.',
    )
  })

  test("a saved legacy report action stays available without the menu", () => {
    window.localStorage.setItem(
      "pi-lab.analysis.headerShortcuts",
      JSON.stringify(["html-report", "analyze-experiments"]),
    )
    window.localStorage.setItem("pi-lab.analysis.headerShortcutsVersion", "4")
    mount(
      <ScienceAnalysis initialProjectId={undefined} initialFile={null} focusSession={null} />,
      analysisHandlers(),
    )
    expect(screen.getByTestId("analysis-report")).toBeTruthy()
    expect(screen.queryByTestId("analysis-shortcuts-add")).toBeNull()
  })
})

test("a saved routine header action still runs without the shortcut menu", async () => {
  window.localStorage.setItem("pi-lab.projectView.headerShortcuts", JSON.stringify(["routine:a1"]))
  const runs: unknown[] = []
  const errors: (string | null)[] = []
  mount(
    <HeaderShortcuts
      view="project"
      projectId="p1"
      picker={null}
      builtins={[]}
      onSkillSessionStarted={() => {}}
      onError={(message) => errors.push(message)}
    />,
    {
      ...sessionHandlers(),
      "automations.list": () => [
        {
          id: "a1",
          name: "Nightly sweep",
          agentId: "codex",
          executionMode: "interactive",
          projectId: "p1",
          recurrenceRule: "FREQ=DAILY",
          scheduleSummary: "Daily",
          timezone: "UTC",
          enabled: true,
          nextRunAt: null,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      "automations.runNow": (input) => {
        runs.push(input)
        return { runId: "r1" }
      },
    },
  )
  const button = await screen.findByTestId("project-view-shortcut-routine-a1")
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false))
  fireEvent.click(button)
  await waitFor(() => expect(runs).toEqual([{ id: "a1" }]))
  expect(errors).toEqual([null])
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/automations",
    search: {
      notificationId: "header-shortcut-r1",
      notificationWorkflowId: "a1",
      notificationRunId: "r1",
    },
  })
})
