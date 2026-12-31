import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query"
import { useEffect, useState } from "react"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { AppRouter } from "../../../../../../main/trpc/appRouter"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../../test/fakeTrpcClient"
import {
  readProjectWorkspaceState,
  writeProjectWorkspaceState,
  writeProjectWorkspaceViewState,
} from "../../-workspaceState"
import { RightSidebar } from "./RightSidebar"

/**
 * Component test for the project view's right sidebar (plan "Settings panel,
 * project-view rework"): Research / TODOs / Files are always present, Status is
 * gone, and the Code diffs panel is hidden by default but revealed (and
 * persisted) via the pin menu. Files opens into the central
 * panel via `onOpenFile`. The collapse button writes the shared
 * `projectView.rightSidebarCollapsed` preference, which the project route reads
 * to drop the sidebar (mirrored by {@link CollapsibleHarness} here).
 */

const TAB_ORDER_KEY = "pi-lab.projectView.sidebarTabOrder"

/** The right-sidebar tab ids in their rendered order. */
function tabOrder(): string[] {
  return screen
    .getAllByRole("tab")
    .map((tab) => (tab.getAttribute("data-testid") ?? "").replace("panel-tab-", ""))
}

/** Drag the tab `from` onto the tab `onto` with native HTML5 drag events. */
function dragTab(from: string, onto: string) {
  fireEvent.dragStart(screen.getByTestId(`panel-tab-${from}`))
  fireEvent.dragOver(screen.getByTestId(`panel-tab-${onto}`))
  fireEvent.drop(screen.getByTestId(`panel-tab-${onto}`))
  fireEvent.dragEnd(screen.getByTestId(`panel-tab-${from}`))
}

function renderSidebar(
  onOpenFile = vi.fn(),
  overrides: FakeHandlers = {},
  props: {
    projectPanels?: boolean
    gitAvailable?: boolean
    projectId?: string
    pinnedPanels?: string[]
    filesPanelOpen?: boolean
    activeId?: string
  } = {},
) {
  const onCollapse = vi.fn()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient({
    "projects.get": () => ({ mainRelPath: null, taskRelPath: null }),
    "projects.getMainDocument": () => "RESEARCH.md",
    "files.read": () => ({ status: "text", exists: true, content: "# Research\n" }),
    "files.tree": () => [{ name: "main.py", relPath: "main.py", kind: "file" as const }],
    "workspaces.changes": () => [],
    "science.skills.list": () => ({ skills: [], roots: [] }),
    ...overrides,
  })
  const trpc = createTRPCOptionsProxy<AppRouter>({ client, queryClient })
  queryClient.setQueryData(
    trpc.projects.getMainDocument.queryKey({ workspaceId: "ws-1" }),
    "RESEARCH.md",
  )
  const view = render(
    <AppProviders client={client} queryClient={queryClient}>
      <RightSidebar
        onNewPane={() => undefined}
        projectPanels={props.projectPanels}
        projectId={props.projectId ?? "p1"}
        workspaceId="ws-1"
        onOpenFile={onOpenFile}
        onCollapse={onCollapse}
        gitAvailable={props.gitAvailable}
        pinnedPanels={props.pinnedPanels}
        filesPanelOpen={props.filesPanelOpen ?? false}
        leadingTabs={[]}
        tabVisibility={null}
        activeId={props.activeId}
      />
    </AppProviders>,
  )
  return { onOpenFile, onCollapse, unmount: view.unmount }
}

/**
 * Stand-in for the project route's layout: the route owns the
 * `projectView.rightSidebarCollapsed` preference, rendering the sidebar (wired to
 * its `onCollapse`) only when expanded and a small expand affordance when collapsed.
 */
function CollapsibleHarness({ onOpenFile = vi.fn() }: { onOpenFile?: () => void }) {
  const [collapsed, setCollapsed] = useState(false)
  return collapsed ? (
    <button
      type="button"
      data-testid="right-sidebar-expand"
      aria-label="Expand panel"
      onClick={() => setCollapsed(false)}
    >
      expand
    </button>
  ) : (
    <RightSidebar
      onNewPane={() => undefined}
      projectId="p1"
      workspaceId="ws-1"
      onOpenFile={onOpenFile}
      onCollapse={() => setCollapsed(true)}
      filesPanelOpen={false}
      leadingTabs={[]}
      tabVisibility={null}
    />
  )
}

function renderCollapsible() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient({
    "projects.get": () => ({ mainRelPath: null, taskRelPath: null }),
    "projects.getMainDocument": () => "RESEARCH.md",
    "files.read": () => ({ status: "text", exists: true, content: "# Research\n" }),
    "files.tree": () => [{ name: "main.py", relPath: "main.py", kind: "file" as const }],
    "workspaces.changes": () => [],
    "science.skills.list": () => ({ skills: [], roots: [] }),
  })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      <CollapsibleHarness />
    </AppProviders>,
  )
}

beforeEach(() => {
  window.localStorage.clear()
})

describe("RightSidebar", () => {
  test("Experiments reuses a detail tab and unmounts it while inactive (mocked server)", async () => {
    renderSidebar(
      vi.fn(),
      {
        "science.experiments.panel": () => ({
          experiments: [{ id: "trial", server: "local", status: "queued", runs: [], parents: [] }],
          warnings: [],
          resultsFolder: "results",
        }),
      },
      { projectPanels: true },
    )
    fireEvent.click(screen.getByTestId("panel-tab-experiments"))
    fireEvent.click(await screen.findByTestId("experiment-row-trial"))
    expect(screen.getByTestId("experiment-detail")).toBeTruthy()
    expect(screen.queryByTestId("experiments-list")).toBeNull()
    fireEvent.click(screen.getByTestId("panel-tab-experiments"))
    expect(screen.queryByTestId("experiment-detail")).toBeNull()
    fireEvent.click(await screen.findByTestId("experiment-row-trial"))
    expect(screen.getAllByTestId("panel-tab-experiment:trial")).toHaveLength(1)
    fireEvent.click(screen.getByTestId("panel-tab-close-experiment:trial"))
    expect(screen.queryByTestId("panel-tab-experiment:trial")).toBeNull()
    expect(screen.getByTestId("experiments-list")).toBeTruthy()
  })

  test("Artefacts opens reports and reveals binary media in Finder (mocked server)", async () => {
    const reveal = vi.fn()
    const { onOpenFile } = renderSidebar(
      vi.fn(),
      {
        "files.artefacts": () => ({
          paths: ["report.pdf", "results/plot.png"],
          partial: false,
          entries: [
            { workspaceId: "ws-1", relPath: "report.pdf", worktree: null, size: 20, mtimeMs: 1 },
            {
              workspaceId: "ws-1",
              relPath: "results/plot.png",
              worktree: null,
              size: 20,
              mtimeMs: 1,
            },
            { workspaceId: "ws-2", relPath: "report.pdf", worktree: "other", size: 30, mtimeMs: 1 },
          ],
        }),
        "files.reveal": reveal,
      },
      { projectPanels: true, activeId: "artefacts" },
    )
    fireEvent.click(await screen.findByRole("button", { name: "report.pdf" }))
    expect(onOpenFile).toHaveBeenCalledWith("report.pdf")
    fireEvent.click(screen.getByRole("button", { name: "results/plot.png" }))
    expect(onOpenFile).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(reveal).toHaveBeenCalledWith({ workspaceId: "ws-1", relPath: "results/plot.png" }),
    )
    fireEvent.click(screen.getByRole("button", { name: "other · report.pdf" }))
    await waitFor(() =>
      expect(reveal).toHaveBeenCalledWith({ workspaceId: "ws-2", relPath: "report.pdf" }),
    )
    expect(onOpenFile).toHaveBeenCalledTimes(1)
  })

  test("TODO panel reads a clear discovered task source when no file is selected yet", async () => {
    const readPaths: string[] = []
    renderSidebar(vi.fn(), {
      "science.tasks.list": () => ({
        sources: [
          {
            projectId: "p1",
            projectName: "Project",
            state: "ready",
            relPath: "Work-TODO.md",
            candidates: ["Work-TODO.md"],
            revision: "r1",
            headings: [],
            boardHeadings: [],
          },
        ],
        tasks: [],
      }),
      "files.read": (input) => {
        readPaths.push((input as { relPath: string }).relPath)
        return { status: "text", exists: true, content: "# Work tasks\n" }
      },
    })

    fireEvent.click(screen.getByTestId("panel-tab-todos"))
    await waitFor(() => expect(readPaths).toContain("Work-TODO.md"))
    await waitFor(() =>
      expect(screen.getByTestId("panel-todos").textContent).toContain("Work tasks"),
    )
  })

  test("translates panel tabs and the pin menu", () => {
    window.localStorage.setItem("pi-lab.interface.language", "nb")
    renderSidebar()

    expect(screen.getByTestId("panel-tab-research").textContent).toBe("Forskning")
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    expect(screen.getByTestId("pin-menu-tab-changes").textContent).toBe("Kodeforskjeller")
  })

  test("shows Research / TODOs / Files / Diary, with no Status and no Code diffs by default", () => {
    renderSidebar()
    expect(screen.getByTestId("panel-tab-research")).toBeTruthy()
    expect(screen.getByTestId("panel-tab-todos")).toBeTruthy()
    expect(screen.getByTestId("panel-tab-files")).toBeTruthy()
    expect(screen.getByTestId("panel-tab-diary")).toBeTruthy()
    expect(screen.queryByTestId("panel-tab-status")).toBeNull()
    expect(screen.queryByTestId("panel-tab-changes")).toBeNull()
    expect(screen.queryByTestId("panel-tab-skills")).toBeNull()
  })

  test("Research journal is the tab after TODOs and shows the project's journal", async () => {
    renderSidebar(vi.fn(), {
      "settings.get": () => ({}),
      "diary.open": () => ({
        relPath: "md/research-diary/diary.md",
        content: "## 2026-11-12\n\nFirst entry.\n",
        baseline: { exists: true, mtimeMs: 1, size: 27 },
      }),
    })
    expect(tabOrder()).toEqual(["files", "research", "todos", "diary"])
    expect(screen.getByTestId("panel-tab-diary").textContent).toBe("Research journal")
    fireEvent.click(screen.getByTestId("panel-tab-diary"))
    const panel = await screen.findByTestId("research-diary-panel")
    expect(within(panel).getByText("Research journal")).toBeTruthy()
    expect(await within(panel).findByText("First entry.")).toBeTruthy()
  })

  test("a selected tab that no longer exists falls back to Files, not the first tab", () => {
    window.localStorage.setItem(TAB_ORDER_KEY, JSON.stringify(["todos", "files", "research"]))
    renderSidebar(vi.fn(), {}, { activeId: "pinned:gone.md" })
    expect(screen.getByTestId("panel-tab-files").getAttribute("data-active")).toBe("true")
  })

  test("Files is the first tab and the tab shown by default", () => {
    renderSidebar()
    expect(tabOrder()).toEqual(["files", "research", "todos", "diary"])
    expect(screen.getByTestId("panel-tab-files").getAttribute("data-active")).toBe("true")
    expect(screen.getByTestId("panel-files")).toBeTruthy()
  })

  test("dragging a tab reorders it, persists the global order, and applies it to another project", () => {
    const first = renderSidebar()
    dragTab("todos", "files")
    expect(tabOrder()).toEqual(["todos", "files", "research", "diary"])
    expect(JSON.parse(window.localStorage.getItem(TAB_ORDER_KEY) ?? "null")).toEqual([
      "summary",
      "todos",
      "files",
      "research",
      "experiments",
      "artefacts",
      "diary",
    ])
    // The drag did not change the selection; a plain click still selects.
    expect(screen.getByTestId("panel-tab-files").getAttribute("data-active")).toBe("true")
    fireEvent.click(screen.getByTestId("panel-tab-research"))
    expect(screen.getByTestId("panel-tab-research").getAttribute("data-active")).toBe("true")

    first.unmount()
    renderSidebar(vi.fn(), {}, { projectId: "p2" })
    expect(tabOrder()).toEqual(["todos", "files", "research", "diary"])
  })

  test("tabs missing from the saved order go after the known ones in their natural order", () => {
    window.localStorage.setItem(TAB_ORDER_KEY, JSON.stringify(["todos", "research", "files"]))
    window.localStorage.setItem("pi-lab.projectView.showSkillsPanel", "true")
    window.localStorage.setItem("pi-lab.projectView.showCodeChanges", "true")
    renderSidebar(vi.fn(), {}, { pinnedPanels: ["notes.md"] })
    expect(tabOrder()).toEqual([
      "todos",
      "research",
      "files",
      "diary",
      "skills",
      "changes",
      "pinned:notes.md",
    ])
  })

  test("Alt+Right / Alt+Left move the focused tab and persist the order", () => {
    renderSidebar()
    const research = screen.getByTestId("panel-tab-research")
    research.focus()
    fireEvent.keyDown(research, { key: "ArrowRight", altKey: true })
    expect(tabOrder()).toEqual(["files", "todos", "research", "diary"])
    expect(document.activeElement).toBe(screen.getByTestId("panel-tab-research"))
    fireEvent.keyDown(screen.getByTestId("panel-tab-research"), { key: "ArrowLeft", altKey: true })
    fireEvent.keyDown(screen.getByTestId("panel-tab-research"), { key: "ArrowLeft", altKey: true })
    expect(tabOrder()).toEqual(["research", "files", "todos", "diary"])
    expect(JSON.parse(window.localStorage.getItem(TAB_ORDER_KEY) ?? "null")).toEqual([
      "summary",
      "research",
      "files",
      "todos",
      "experiments",
      "artefacts",
      "diary",
    ])
  })

  test("gives every project panel a concise purpose instead of its bare label", () => {
    renderSidebar()
    expect(screen.getByTestId("panel-tab-research").getAttribute("data-feature-help")).toBe(
      "Read the project's selected main Markdown file, where durable context and findings are kept.",
    )
    expect(screen.getByTestId("panel-tab-todos").getAttribute("data-feature-help")).toBe(
      "View the project's selected task Markdown file.",
    )
    expect(screen.getByTestId("panel-tab-files").getAttribute("data-feature-help")).toBe(
      "Browse workspace files and open them in the built-in editor.",
    )

    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    fireEvent.click(screen.getByTestId("pin-menu-tab-changes"))
    expect(screen.getByTestId("panel-tab-changes").getAttribute("data-feature-help")).toBe(
      "Review staged, unstaged, and untracked Git changes in this workspace.",
    )
  })

  test("the pin menu reveals Code diffs in the tab list", () => {
    renderSidebar()
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    const tabs = screen.getByRole("menu", { name: "Tabs" })
    const toggle = within(tabs).getByRole("menuitemcheckbox", { name: "Code diffs" })
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(toggle)
    expect(screen.getByTestId("panel-tab-changes")).toBeTruthy()
    expect(window.localStorage.getItem("pi-lab.projectView.showCodeChanges")).toBe("true")
  })

  test("allows pinning Code diffs for a non-Git folder", () => {
    renderSidebar(vi.fn(), {}, { gitAvailable: false })

    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    const toggle = screen.getByTestId("pin-menu-tab-changes")
    expect(toggle.hasAttribute("disabled")).toBe(false)
    fireEvent.click(toggle)
    expect(screen.getByTestId("panel-tab-changes")).toBeTruthy()
  })

  test("Skills stays out of the pin menu even when the panel is enabled in Settings", () => {
    window.localStorage.setItem("pi-lab.projectView.showSkillsPanel", "true")
    renderSidebar(vi.fn(), {}, { projectPanels: true })
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    expect(screen.getByTestId("panel-tab-skills")).toBeTruthy()
    expect(within(screen.getByTestId("pin-menu")).queryByText("Skills")).toBeNull()
  })

  test("Skills panel shows project-local first and shares persisted scope filters", async () => {
    window.localStorage.setItem("pi-lab.projectView.showSkillsPanel", "true")
    renderSidebar(vi.fn(), {
      "science.skills.list": () => ({
        skills: [
          {
            name: "local",
            description: "project skill",
            slug: "local",
            path: "/repo/.agents/skills/local/SKILL.md",
            source: ".agents/skills",
            harness: "agents",
            scope: "project",
          },
          {
            name: "global",
            description: "global skill",
            slug: "global",
            path: "/home/.codex/skills/global/SKILL.md",
            source: "~/.codex/skills",
            harness: "codex",
            scope: "global",
          },
        ],
        roots: [],
      }),
    })
    fireEvent.click(screen.getByTestId("panel-tab-skills"))

    await waitFor(() => expect(screen.getAllByTestId("skill-card")).toHaveLength(2))
    expect(screen.getAllByTestId("skill-name").map((node) => node.textContent)).toEqual([
      "local",
      "global",
    ])
    fireEvent.click(screen.getByTestId("panel-skills-show-global"))
    await waitFor(() => expect(screen.getAllByTestId("skill-card")).toHaveLength(1))
    expect(screen.getByTestId("skill-name").textContent).toBe("local")
    expect(window.localStorage.getItem("pi-lab.skills.showGlobal")).toBe("false")
  })

  test("Skills panel has a clear empty state", async () => {
    window.localStorage.setItem("pi-lab.projectView.showSkillsPanel", "true")
    renderSidebar()
    fireEvent.click(screen.getByTestId("panel-tab-skills"))
    expect(await screen.findByTestId("panel-skills-empty")).toBeTruthy()
  })

  test("Skills panel surfaces a catalog query error", async () => {
    window.localStorage.setItem("pi-lab.projectView.showSkillsPanel", "true")
    renderSidebar(vi.fn(), {
      "science.skills.list": async () => {
        throw new Error("skills index failed")
      },
    })
    fireEvent.click(screen.getByTestId("panel-tab-skills"))
    expect((await screen.findByTestId("panel-skills-error")).textContent).toContain(
      "skills index failed",
    )
  })

  test("Skills panel re-indexes when the project id changes", async () => {
    window.localStorage.setItem("pi-lab.projectView.showSkillsPanel", "true")
    const requested: string[] = []
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const client = createFakeTrpcClient({
      "files.read": () => ({ status: "text", exists: true, content: "# Research\n" }),
      "files.tree": () => [],
      "workspaces.changes": () => [],
      "science.skills.list": (input) => {
        const projectId = (input as { projectId: string }).projectId
        requested.push(projectId)
        return {
          skills: [
            {
              name: `${projectId}-skill`,
              description: "",
              slug: `${projectId}-skill`,
              path: `/repo/${projectId}/.agents/skills/${projectId}-skill/SKILL.md`,
              source: ".agents/skills",
              harness: "agents",
              scope: "project",
            },
          ],
          roots: [],
        }
      },
    })
    const sidebar = (projectId: string) => (
      <AppProviders client={client} queryClient={queryClient}>
        <RightSidebar
          onNewPane={() => undefined}
          projectId={projectId}
          workspaceId={`ws-${projectId}`}
          onOpenFile={() => {}}
          onCollapse={() => {}}
          filesPanelOpen={false}
          leadingTabs={[]}
          tabVisibility={null}
        />
      </AppProviders>
    )
    const view = render(sidebar("p1"))
    fireEvent.click(screen.getByTestId("panel-tab-skills"))
    await screen.findByText("p1-skill")

    view.rerender(sidebar("p2"))
    await screen.findByText("p2-skill")
    expect(requested).toEqual(["p1", "p2"])
    expect(screen.queryByText("p1-skill")).toBeNull()
  })

  test("the Files tab lists the tree and opening a file calls onOpenFile", async () => {
    const { onOpenFile } = renderSidebar()
    fireEvent.click(screen.getByTestId("panel-tab-files"))

    fireEvent.click(await screen.findByTestId("file-tree-file"))
    await waitFor(() => expect(onOpenFile).toHaveBeenCalledWith("main.py"))
  })

  test("excludes the Files tab when the project's left Files column is open", () => {
    renderSidebar(vi.fn(), {}, { filesPanelOpen: true })

    expect(screen.queryByTestId("panel-tab-files")).toBeNull()
    expect(screen.getByTestId("panel-tab-research")).toBeTruthy()
    expect(screen.getByTestId("panel-tab-todos")).toBeTruthy()
    // The active-tab fallback stays valid — Research (the first tab) is selected.
    expect(screen.getByTestId("panel-tab-research").getAttribute("data-active")).toBe("true")
  })

  test("the collapse button sits next to the pin and calls onCollapse", () => {
    const { onCollapse } = renderSidebar()

    expect(screen.getByTestId("right-sidebar-pin")).toBeTruthy()
    fireEvent.click(screen.getByTestId("right-sidebar-collapse"))

    expect(onCollapse).toHaveBeenCalledTimes(1)
  })

  test("a leading tab shows first, and its content stays mounted while another tab shows", () => {
    function LeadingHarness() {
      const [activeId, setActiveId] = useState("sessions")
      return (
        <RightSidebar
          onNewPane={() => undefined}
          projectId="p1"
          workspaceId="ws-1"
          onOpenFile={vi.fn()}
          onCollapse={null}
          filesPanelOpen={false}
          tabVisibility={null}
          activeId={activeId}
          onActiveIdChange={setActiveId}
          leadingTabs={[
            {
              id: "sessions",
              label: "Sessions",
              description: "Agent and terminal sessions.",
              content: <div data-testid="leading-content" />,
              onClose: null,
            },
          ]}
        />
      )
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const client = createFakeTrpcClient({
      "projects.get": () => ({ mainRelPath: null, taskRelPath: null }),
      "files.tree": () => [],
    })
    render(
      <AppProviders client={client} queryClient={queryClient}>
        <LeadingHarness />
      </AppProviders>,
    )
    expect(tabOrder()[0]).toBe("sessions")
    expect(screen.getByTestId("panel-tab-sessions").getAttribute("aria-selected")).toBe("true")
    // No built-in tab is selected or drawn while the leading tab shows.
    expect(screen.getByTestId("panel-tab-files").getAttribute("aria-selected")).toBe("false")
    const content = screen.getByTestId("leading-content")
    expect(content.closest("[hidden]")).toBeNull()

    fireEvent.click(screen.getByTestId("panel-tab-files"))
    expect(screen.getByTestId("panel-tab-files").getAttribute("aria-selected")).toBe("true")
    expect(screen.getByTestId("panel-tab-sessions").getAttribute("aria-selected")).toBe("false")
    expect(screen.getByTestId("leading-content")).toBe(content)
    expect(content.closest("[hidden]")).not.toBeNull()

    fireEvent.click(screen.getByTestId("panel-tab-sessions"))
    expect(screen.getByTestId("leading-content")).toBe(content)
    expect(content.closest("[hidden]")).toBeNull()
  })

  test("a closable leading tab follows the others, shows when selected and closes from its button", () => {
    const onClose = vi.fn()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const client = createFakeTrpcClient({
      "projects.get": () => ({ mainRelPath: null, taskRelPath: null }),
      "projects.getMainDocument": () => "RESEARCH.md",
      "files.read": () => ({ status: "text", exists: true, content: "# Research\n" }),
      "files.tree": () => [],
    })
    render(
      <AppProviders client={client} queryClient={queryClient}>
        <RightSidebar
          onNewPane={() => undefined}
          projectId="p1"
          workspaceId="ws-1"
          onOpenFile={vi.fn()}
          onCollapse={null}
          filesPanelOpen={false}
          tabVisibility={null}
          activeId="todo"
          leadingTabs={[
            {
              id: "sessions",
              label: "Sessions",
              description: "Agent and terminal sessions.",
              content: <div data-testid="sessions-content" />,
              onClose: null,
            },
            {
              id: "todo",
              label: "Run benchmark",
              description: "The open task.",
              content: <div data-testid="todo-content" />,
              onClose,
            },
          ]}
        />
      </AppProviders>,
    )
    expect(tabOrder().slice(0, 2)).toEqual(["sessions", "todo"])
    expect(screen.getByTestId("panel-tab-todo").getAttribute("aria-selected")).toBe("true")
    expect(screen.getByTestId("todo-content").closest("[hidden]")).toBeNull()
    expect(screen.getByTestId("sessions-content").closest("[hidden]")).not.toBeNull()
    expect(screen.queryByTestId("panel-tab-close-sessions")).toBeNull()

    fireEvent.click(screen.getByTestId("panel-tab-close-todo"))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test("collapsing hides the sidebar and the expand affordance brings it back", () => {
    renderCollapsible()
    expect(screen.getByTestId("right-sidebar")).toBeTruthy()

    fireEvent.click(screen.getByTestId("right-sidebar-collapse"))
    expect(screen.queryByTestId("right-sidebar")).toBeNull()

    fireEvent.click(screen.getByTestId("right-sidebar-expand"))
    expect(screen.getByTestId("right-sidebar")).toBeTruthy()
  })
})

/**
 * Pin files as persistent per-project right-sidebar
 * panels. `PinnedHarness` mirrors how the project route (`$projectId.tsx`) owns the
 * pinned list: it seeds/reads it from `-workspaceState`, persists on change via
 * `writeProjectWorkspaceViewState`, and threads pin/unpin handlers into the sidebar —
 * so these tests drive the real persistence path and the sidebar's real controls.
 */
function seedWorkspaceState(projectId: string) {
  // The view-state writer only updates an existing entry, so seed one first (the
  // central panel does this in production before the view effect runs).
  writeProjectWorkspaceState(projectId, {
    buffers: [],
    activeRelPath: null,
    sessions: [],
    active: null,
    belowEditorRun: null,
  })
}

function PinnedHarness({
  projectId,
  withTabVisibility,
}: {
  projectId: string
  withTabVisibility: boolean
}) {
  const [hidden, setHidden] = useState<string[]>(["research", "todos"])
  const tabVisibility = withTabVisibility
    ? {
        shown: (id: string) => !hidden.includes(id),
        setShown: (id: string, shown: boolean) =>
          setHidden((prev) => (shown ? prev.filter((x) => x !== id) : [...prev, id])),
      }
    : null
  const [restored] = useState(() => readProjectWorkspaceState(projectId, true))
  const [pinned, setPinned] = useState<string[]>(() => restored?.pinnedPanels ?? [])
  const [activeId, setActiveId] = useState<string | null>(
    () => restored?.rightSidebarActiveId ?? null,
  )
  useEffect(() => {
    writeProjectWorkspaceViewState(projectId, {
      rightSidebarCollapsed: false,
      rightSidebarActiveId: activeId,
      pinnedPanels: pinned,
      filesPanelOpen: false,
    })
  }, [projectId, pinned, activeId])
  return (
    <RightSidebar
      onNewPane={() => undefined}
      projectId={projectId}
      workspaceId="ws-1"
      onOpenFile={vi.fn()}
      onCollapse={vi.fn()}
      initialActiveId={activeId ?? undefined}
      onActiveIdChange={setActiveId}
      pinnedPanels={pinned}
      onPinFile={(relPath) =>
        setPinned((prev) => (prev.includes(relPath) ? prev : [...prev, relPath]))
      }
      onUnpinFile={(relPath) => setPinned((prev) => prev.filter((path) => path !== relPath))}
      filesPanelOpen={false}
      leadingTabs={[]}
      tabVisibility={tabVisibility}
    />
  )
}

function renderPinned(projectId: string, overrides: FakeHandlers = {}, withTabVisibility = false) {
  seedWorkspaceState(projectId)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient({
    "projects.get": () => ({ mainRelPath: null, taskRelPath: null }),
    "projects.getMainDocument": () => "RESEARCH.md",
    "files.read": () => ({ status: "text", exists: true, content: "# Pinned notes\n" }),
    "files.tree": () => [{ name: "notes.md", relPath: "notes.md", kind: "file" as const }],
    "files.search": () => ({
      hits: [{ relPath: "notes.md" }, { relPath: "main.py" }],
      partial: false,
      skipped: [],
    }),
    "workspaces.changes": () => [],
    "science.skills.list": () => ({ skills: [], roots: [] }),
    ...overrides,
  })
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <PinnedHarness projectId={projectId} withTabVisibility={withTabVisibility} />
    </AppProviders>,
  )
}

describe("RightSidebar pinned files", () => {
  test("right-clicking Markdown offers to set the project's main readme", async () => {
    const selected: unknown[] = []
    renderPinned("p-main", {
      "projects.setDocumentPath": (input) => {
        selected.push(input)
      },
    })
    fireEvent.click(screen.getByTestId("panel-tab-files"))
    fireEvent.contextMenu(await screen.findByTestId("file-tree-file"))

    fireEvent.click(screen.getByTestId("file-tree-set-main"))

    await waitFor(() =>
      expect(selected).toEqual([{ id: "p-main", kind: "main", relPath: "notes.md" }]),
    )
  })

  test("right-clicking a .md file in the tree offers Pin to right side panel, which adds a panel", async () => {
    renderPinned("p-tree")
    fireEvent.click(screen.getByTestId("panel-tab-files"))

    const fileRow = await screen.findByTestId("file-tree-file")
    expect(fileRow.getAttribute("data-rel-path")).toBe("notes.md")
    fireEvent.contextMenu(fileRow)

    fireEvent.click(screen.getByTestId("file-tree-pin"))

    const pinnedTab = await screen.findByTestId("panel-tab-pinned:notes.md")
    fireEvent.click(pinnedTab)
    expect(await screen.findByTestId("panel-pinned:notes.md")).toBeTruthy()
    expect(await screen.findByText("Pinned notes")).toBeTruthy()
  })

  test("the pin menu can pin and unpin non-Markdown files", async () => {
    renderPinned("p-any-file")
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    const menu = screen.getByTestId("pin-menu")
    expect(
      within(menu).getByPlaceholderText("Search for files to pin on the right side panel"),
    ).toBeTruthy()
    expect(within(menu).queryByTestId("pin-menu-empty")).toBeNull()
    fireEvent.change(screen.getByTestId("pin-menu-search"), { target: { value: "main.py" } })
    fireEvent.click(await screen.findByText("main.py"))
    expect(await screen.findByTestId("panel-tab-pinned:main.py")).toBeTruthy()
    expect(screen.queryByTestId("pin-menu")).toBeNull()
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    fireEvent.click(
      within(screen.getByTestId("pin-menu")).getByRole("button", { name: "Unpin main.py" }),
    )
    expect(screen.queryByTestId("panel-tab-pinned:main.py")).toBeNull()
  })

  test("without tab visibility the pin menu shows file search and Code diffs", async () => {
    renderPinned("p-plain")
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    const menu = screen.getByTestId("pin-menu")
    expect(within(menu).getByRole("menu", { name: "Tabs" }).textContent).toBe("Code diffs")
    expect(within(menu).queryByText("View options")).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId("pin-menu-search"))
    // Anchored under the pin button, not a centered dialog over a backdrop.
    expect(screen.queryByTestId("quick-open-backdrop")).toBeNull()
  })

  test("with tab visibility, arrows and Enter toggle tabs and typing searches files to pin", async () => {
    renderPinned("p-keys", {}, true)
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    const search = screen.getByTestId("pin-menu-search")
    expect(document.activeElement).toBe(search)
    expect(screen.queryByTestId("panel-tab-research")).toBeNull()
    await screen.findByTestId("pin-menu-tab-research")
    // Files, Research, TODOs, Diary: the first row is highlighted; down once is Research.
    expect(screen.getByTestId("pin-menu-tab-files").getAttribute("data-highlighted")).toBe("true")
    fireEvent.keyDown(search, { key: "ArrowDown" })
    expect(screen.getByTestId("pin-menu-tab-research").getAttribute("data-highlighted")).toBe(
      "true",
    )
    fireEvent.keyDown(search, { key: "Enter" })
    expect(screen.getByTestId("pin-menu-tab-research").getAttribute("aria-checked")).toBe("true")
    expect(screen.getByTestId("panel-tab-research")).toBeTruthy()
    // The menu stays open after a toggle.
    expect(screen.getByTestId("pin-menu")).toBeTruthy()

    fireEvent.change(search, { target: { value: "notes" } })
    // Enter before the search has run does not toggle the highlighted tab.
    fireEvent.keyDown(search, { key: "Enter" })
    expect(screen.getByTestId("pin-menu-tab-research").getAttribute("aria-checked")).toBe("true")
    await waitFor(() =>
      expect(screen.getAllByTestId("pin-menu-result")[0]?.getAttribute("data-highlighted")).toBe(
        "true",
      ),
    )
    fireEvent.keyDown(search, { key: "Enter" })
    // The pinned file is shown as a tab, and the menu closes.
    expect(await screen.findByTestId("panel-tab-pinned:notes.md")).toBeTruthy()
    expect(screen.queryByTestId("pin-menu")).toBeNull()
  })

  test("pinned panels persist to -workspaceState and restore on a fresh mount", async () => {
    const view = renderPinned("p-persist")
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    fireEvent.change(screen.getByTestId("pin-menu-search"), { target: { value: "notes" } })
    fireEvent.click(await within(screen.getByTestId("pin-menu")).findByText("notes.md"))
    await screen.findByTestId("panel-tab-pinned:notes.md")

    // Persisted through the real workspace-state writer.
    expect(readProjectWorkspaceState("p-persist", true)?.pinnedPanels).toEqual(["notes.md"])

    // A fresh mount (app relaunch) restores the pinned panel from that state.
    view.unmount()
    renderPinned("p-persist")
    expect(await screen.findByTestId("panel-tab-pinned:notes.md")).toBeTruthy()
  })

  test("unpinning removes the panel and the active tab falls back to the first tab", async () => {
    seedWorkspaceState("p-unpin")
    writeProjectWorkspaceViewState("p-unpin", {
      rightSidebarCollapsed: false,
      rightSidebarActiveId: "pinned:notes.md",
      pinnedPanels: ["notes.md"],
      filesPanelOpen: false,
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const client = createFakeTrpcClient({
      "projects.get": () => ({ mainRelPath: null, taskRelPath: null }),
      "projects.getMainDocument": () => "RESEARCH.md",
      "files.read": () => ({ status: "text", exists: true, content: "# Pinned notes\n" }),
      "files.tree": () => [],
      "files.search": () => ({ hits: [], partial: false, skipped: [] }),
      "workspaces.changes": () => [],
      "science.skills.list": () => ({ skills: [], roots: [] }),
    })
    render(
      <AppProviders client={client} queryClient={queryClient}>
        <PinnedHarness projectId="p-unpin" withTabVisibility={false} />
      </AppProviders>,
    )

    expect(screen.getByTestId("panel-tab-pinned:notes.md")).toBeTruthy()
    fireEvent.click(screen.getByTestId("right-sidebar-unpin:notes.md"))

    await waitFor(() => expect(screen.queryByTestId("panel-tab-pinned:notes.md")).toBeNull())
    // The active-tab fallback still resolves — Files (the first tab) is shown.
    expect(await screen.findByTestId("panel-files")).toBeTruthy()
    expect(readProjectWorkspaceState("p-unpin", true)?.pinnedPanels).toEqual([])
  })
})

test("creating a named file selects its new tab and includes it in the pin menu", async () => {
  const create = vi.fn(() => ({ relPath: "plan.md" }))
  renderPinned("p-create", { "files.createFile": create }, true)
  fireEvent.click(screen.getByTestId("right-sidebar-add-menu"))
  fireEvent.click(screen.getByRole("menuitem", { name: "New file" }))
  fireEvent.change(screen.getByLabelText("File name"), { target: { value: "plan.md" } })
  fireEvent.click(screen.getByRole("button", { name: "Create and open" }))
  expect(
    (await screen.findByTestId("panel-tab-pinned:plan.md")).getAttribute("aria-selected"),
  ).toBe("true")
  expect(create).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByTestId("right-sidebar-pin"))
  expect(
    within(screen.getByTestId("right-sidebar")).getAllByText("plan.md").length,
  ).toBeGreaterThan(1)
})

test("a right tab refuses to rename an unsaved right panel draft", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(["right-sidebar-doc-draft", "ws-1", "notes.md"], {
    text: "unsaved",
    base: { status: "text", exists: true, content: "saved" },
    error: null,
  })
  const client = createFakeTrpcClient({
    "files.read": () => ({ status: "text", exists: true, content: "saved" }),
  })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      <RightSidebar
        onNewPane={() => undefined}
        projectId="p-draft"
        workspaceId="ws-1"
        pinnedPanels={["notes.md"]}
        activeId="pinned:notes.md"
        onPinFile={vi.fn()}
        onUnpinFile={vi.fn()}
        onOpenFile={vi.fn()}
        onCollapse={null}
        tabVisibility={null}
        leadingTabs={[]}
        filesPanelOpen={false}
      />
    </AppProviders>,
  )
  fireEvent.click(screen.getByTestId("panel-tab-pinned:notes.md"))
  expect(screen.getByTestId("file-name-error").textContent).toContain("Save your changes")
})

test("a pinned rename checks drafts in the LaTeX Editor and moves its saved tab", async () => {
  const projectId = "p-science"
  const rename = vi.fn(() => ({ relPath: "new.md" }))
  renderPinned(projectId, { "files.rename": rename })
  const state = readProjectWorkspaceState(projectId, true)
  if (!state) throw new Error("Expected project workspace")
  const key = `latex:${projectId}`
  const seed = (content: string) =>
    writeProjectWorkspaceState(
      key,
      {
        ...state,
        buffers: [
          {
            relPath: "notes.md",
            content,
            savedContent: "saved",
            baseline: { mtimeMs: 1, size: 5 },
            externalChange: false,
            epoch: 0,
          },
        ],
        activeRelPath: "notes.md",
        active: { type: "file", relPath: "notes.md" },
      },
      "ws-1",
    )
  seed("changed")
  fireEvent.click(screen.getByTestId("right-sidebar-pin"))
  const search = screen.getByPlaceholderText("Search for files to pin on the right side panel")
  fireEvent.change(search, { target: { value: "notes" } })
  fireEvent.click(await within(screen.getByTestId("pin-menu")).findByText("notes.md"))
  fireEvent.click(await screen.findByTestId("panel-tab-pinned:notes.md"))
  fireEvent.click(screen.getByTestId("panel-tab-pinned:notes.md"))
  expect(screen.getByTestId("file-name-error").textContent).toContain("Save your changes")
  fireEvent.keyDown(screen.getByLabelText("File name"), { key: "Escape" })
  seed("saved")
  fireEvent.click(screen.getByTestId("panel-tab-pinned:notes.md"))
  const field = screen.getByLabelText("File name")
  fireEvent.change(field, { target: { value: "new.md" } })
  fireEvent.keyDown(field, { key: "Enter" })
  await screen.findByTestId("panel-tab-pinned:new.md")
  expect(readProjectWorkspaceState(key, true)?.activeRelPath).toBe("new.md")
  expect(readProjectWorkspaceState(key, true)?.buffers[0]?.relPath).toBe("new.md")
})
