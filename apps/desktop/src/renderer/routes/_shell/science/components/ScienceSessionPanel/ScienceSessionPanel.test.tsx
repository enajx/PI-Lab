import { QueryClient } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  SCIENCE_PANEL_MIN_WIDTH,
  useSciencePanelWidth,
} from "../../../../../preferences/preferences"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../../test/fakeTrpcClient"
import {
  readProjectPinnedPanels,
  writeProjectPinnedPanels,
} from "../../../projects/-workspaceState"

/**
 * The Tasks and Analysis session panel, driven through its public component with a
 * faked tRPC client (mocked: no main process). xterm needs layout APIs jsdom lacks, so
 * the terminal is a stub that shows its session id.
 */
vi.mock("../../../../../Terminal", () => ({
  Terminal: ({ inputKind, sessionId }: { inputKind: "agent" | "terminal"; sessionId?: string }) => (
    <div data-testid="terminal" data-input-kind={inputKind} data-session-id={sessionId} />
  ),
}))

const {
  ScienceSessionPanel,
  SciencePanelCollapsedBar,
  SciencePanelDiaryButton,
  useSciencePanel,
  useSciencePanelRow,
  SESSIONS_TAB_ID,
} = await import("./ScienceSessionPanel")
const { SUMMARY_TAB_ID } = await import("../../../projects/components/RightSidebar")

let ensured: string[]
let started: Array<{ agentId: string; origin: string; projectId: string }>

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  // Most tests start from a diary turned off, so the panel starts collapsed.
  window.localStorage.setItem("pi-lab.researchDiary.open", "false")
  ensured = []
  started = []
})

function handlers(): FakeHandlers {
  return {
    "workspaces.ensureMain": (input) => {
      ensured.push((input as { projectId: string }).projectId)
      return { id: "ws-1" }
    },
    "settings.get": () => ({ agents: { defaultAgentId: "claude-code" } }),
    "settings.updateEditor": () => ({}),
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
      { id: "claude-code", label: "Claude Code", available: true, executable: "/usr/bin/claude" },
    ],
    "agents.projectChoice": () => ({ agentId: null, storage: "app" }),
    "sessions.start": (input) => {
      started.push(input as { agentId: string; origin: string; projectId: string })
      return { sessionId: `agent-${started.length}`, workspaceId: "ws-1", kind: "branch" }
    },
    "workspaces.spawnTerminal": () => ({ sessionId: "term-1" }),
    "terminal.list": () => [],
    "terminal.kill": () => ({ ok: true }),
    "files.tree": () => [],
    "files.read": () => ({ content: "", exists: false }),
    "projects.get": () => ({ id: "p-1", name: "Project 1" }),
    "projects.getMainDocument": () => "RESEARCH.md",
    "projects.capabilities": () => ({ git: true }),
    "diary.open": () => ({
      relPath: "md/research-diary/diary.md",
      content: "## 2026-11-12\n\n",
      baseline: { exists: true, mtimeMs: 1, size: 15 },
    }),
  }
}

/** The panel with the top bar diary button, as a view puts them. */
function Harness({
  view,
  project,
}: {
  view: "tasks" | "analysis"
  project: { id: string; name: string } | null
}) {
  const panel = useSciencePanel(view, view === "analysis" ? SESSIONS_TAB_ID : SUMMARY_TAB_ID)
  const row = useSciencePanelRow(panel, useSciencePanelWidth(SCIENCE_PANEL_MIN_WIDTH), 300, null, {
    preferred: 320,
    min: 320,
  })
  return (
    <>
      <SciencePanelDiaryButton
        testId="diary-button"
        panel={row.panel}
        disabled={project === null}
      />
      <SciencePanelCollapsedBar testId="collapsed-bar" panel={row.panel} />
      <ScienceSessionPanel
        view={view}
        project={project}
        panel={row.panel}
        width={row.width}
        openSession={null}
        onSessionOpened={() => undefined}
        taskTab={null}
        onNewPane={null}
      />
    </>
  )
}

function renderPanel(
  view: "tasks" | "analysis",
  project: { id: string; name: string } | null,
  fake: FakeHandlers,
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient(fake)
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <Harness view={view} project={project} />
    </AppProviders>,
  )
}

/** Wait until the agent button can act, so ⌘T is not ignored as "pending". */
async function agentReady(): Promise<void> {
  await waitFor(() =>
    expect(screen.getByTestId("central-new-agent").hasAttribute("disabled")).toBe(false),
  )
}

/** Whether the right sidebar tab `id` is the selected one. */
function tabSelected(id: string): string | null {
  return screen.getByTestId(`panel-tab-${id}`).getAttribute("aria-selected")
}

/** Open the collapsed panel with its expand button, as Analysis starts collapsed. */
async function expandPanel(): Promise<void> {
  fireEvent.click(screen.getByTestId("science-sessions-expand"))
  await screen.findByTestId("right-sidebar")
}

/** The right sidebar tab ids in their shown order. */
function tabIds(): string[] {
  return screen
    .getAllByRole("tab")
    .map((tab) => (tab.getAttribute("data-testid") ?? "").replace("panel-tab-", ""))
}

describe("ScienceSessionPanel", () => {
  test("can retry loading the workspace after a failure in a collapsed panel", async () => {
    const ensure = vi
      .fn()
      .mockRejectedValueOnce(new Error("Workspace unavailable"))
      .mockResolvedValue({ id: "ws-1" })
    renderPanel(
      "analysis",
      { id: "p-1", name: "Project 1" },
      { ...handlers(), "workspaces.ensureMain": ensure },
    )
    await waitFor(() => expect(ensure).toHaveBeenCalled())
    expect(screen.queryByText("Workspace unavailable")).toBeNull()
    fireEvent.click(screen.getByTestId("science-sessions-expand"))
    await screen.findByText("Workspace unavailable")
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    await screen.findByTestId("right-sidebar")
    expect(screen.queryByText("Workspace unavailable")).toBeNull()
  })

  test("starts collapsed, and ⌘T opens an agent in the project and shows the Sessions tab", async () => {
    renderPanel("analysis", { id: "p-1", name: "Project 1" }, handlers())
    await agentReady()
    expect(screen.getByTestId("science-sessions").getAttribute("data-collapsed")).toBe("true")
    expect(screen.getByTestId("collapsed-bar")).toBeTruthy()

    fireEvent.keyDown(window, { key: "t", metaKey: true })
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))

    await screen.findByTestId("terminal")
    expect(started).toEqual([
      expect.objectContaining({ agentId: "claude-code", origin: "analysis", projectId: "p-1" }),
    ])
    expect(ensured).toContain("p-1")
    expect(screen.getByTestId("science-sessions").getAttribute("data-collapsed")).toBe("false")
    expect(screen.queryByTestId("collapsed-bar")).toBeNull()
    expect(tabSelected("sessions")).toBe("true")
  })

  test("keeps its tabs when the view is left and opened again", async () => {
    const first = renderPanel("analysis", { id: "p-1", name: "Project 1" }, handlers())
    await agentReady()
    fireEvent.keyDown(window, { key: "t", metaKey: true })
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))
    await screen.findByTestId("terminal")
    expect(started[0]?.origin).toBe("analysis")
    first.unmount()

    // The agent's PTY is still alive, so the restored tab reattaches to it.
    renderPanel(
      "analysis",
      { id: "p-1", name: "Project 1" },
      {
        ...handlers(),
        "terminal.list": () => [{ id: "agent-1", alive: true }],
      },
    )

    const terminal = await screen.findByTestId("terminal")
    expect(terminal.getAttribute("data-session-id")).toBe("agent-1")
    expect(screen.getByTestId("science-sessions").getAttribute("data-collapsed")).toBe("false")
    // The last tab of the view is kept.
    expect(tabSelected("sessions")).toBe("true")
  })

  test("with no project, ⌘T and the panel buttons ask to pick a project", async () => {
    renderPanel("analysis", null, handlers())

    act(() => {
      fireEvent.keyDown(window, { key: "t", metaKey: true })
    })
    expect((await screen.findByTestId("science-sessions-notice")).textContent).toBe(
      "Pick a project to open a session",
    )
    expect(screen.getByTestId("science-sessions").getAttribute("data-collapsed")).toBe("false")

    fireEvent.click(screen.getByTestId("science-sessions-dismiss-notice"))
    expect(screen.queryByTestId("science-sessions-notice")).toBeNull()
    fireEvent.click(screen.getByTestId("science-sessions-new-terminal"))
    expect(screen.getByTestId("science-sessions-notice")).toBeTruthy()
    expect(ensured).toEqual([])
    expect(started).toEqual([])
  })

  test("Tasks shows only Summary", async () => {
    window.localStorage.setItem("pi-lab.researchDiary.open", "true")
    // A hidden tab from the old defaults stays hidden.
    window.localStorage.setItem("pi-lab.sciencePanel.tabToggles.tasks", '["research"]')
    renderPanel("tasks", { id: "p-1", name: "Project 1" }, handlers())
    expect(screen.getByTestId("science-sessions").getAttribute("data-collapsed")).toBe("false")
    expect(screen.getByTestId("diary-button").getAttribute("aria-pressed")).toBe("false")
    const sidebar = await screen.findByTestId("right-sidebar")
    expect(
      within(sidebar)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Summary"])
    expect(tabSelected("summary")).toBe("true")
  })

  test("Analysis starts collapsed even with the diary on, and opens on the Sessions tab", async () => {
    window.localStorage.removeItem("pi-lab.researchDiary.open")
    window.sessionStorage.clear()
    // A project with no tabs saved by the tests above (restored tabs open the panel).
    renderPanel("analysis", { id: "p-7", name: "Project 7" }, handlers())
    expect(screen.getByTestId("science-sessions").getAttribute("data-collapsed")).toBe("true")
    await expandPanel()
    expect(screen.getByTestId("science-sessions").getAttribute("data-collapsed")).toBe("false")
    expect(tabSelected("sessions")).toBe("true")
    expect(screen.getByTestId("diary-button").getAttribute("aria-pressed")).toBe("false")
  })

  test("the diary button opens the panel on the Diary tab, and while it shows hides the panel", async () => {
    // A project with no tabs saved by the tests above (restored tabs open the panel).
    renderPanel("analysis", { id: "p-2", name: "Project 2" }, handlers())
    const aside = screen.getByTestId("science-sessions")
    const button = screen.getByTestId("diary-button")
    expect(aside.getAttribute("data-collapsed")).toBe("true")

    fireEvent.click(button)
    expect(aside.getAttribute("data-collapsed")).toBe("false")
    expect(button.getAttribute("aria-pressed")).toBe("true")
    const diary = await screen.findByTestId("research-diary-panel")
    expect(aside.contains(diary)).toBe(true)
    // One box: a single right sidebar in the panel.
    expect(within(aside).getAllByTestId("right-sidebar")).toHaveLength(1)

    fireEvent.click(button)
    expect(aside.getAttribute("data-collapsed")).toBe("true")
    expect(button.getAttribute("aria-pressed")).toBe("false")

    fireEvent.click(button)
    expect(aside.getAttribute("data-collapsed")).toBe("false")
    expect(tabSelected("diary")).toBe("true")
  })

  test("Tasks can show and remove a file pinned from Project", async () => {
    window.localStorage.setItem("pi-lab.researchDiary.open", "true")
    writeProjectPinnedPanels("p-1", ["notes/plan.md"])
    renderPanel("tasks", { id: "p-1", name: "Project 1" }, handlers())
    const aside = screen.getByTestId("science-sessions")
    const sidebar = await within(aside).findByTestId("right-sidebar")
    expect(tabIds()).toEqual(["summary"])
    fireEvent.click(within(sidebar).getByTestId("right-sidebar-pin"))
    fireEvent.click(within(sidebar).getByTestId("pin-menu-tab-pinned:notes/plan.md"))
    fireEvent.click(within(sidebar).getByTestId("panel-tab-pinned:notes/plan.md"))
    expect(tabSelected("pinned:notes/plan.md")).toBe("true")

    // Unpinning here changes the project's own list and returns to Summary.
    fireEvent.click(within(sidebar).getByTestId("right-sidebar-unpin:notes/plan.md"))
    expect(readProjectPinnedPanels("p-1")).toEqual([])
    expect(tabSelected("summary")).toBe("true")

    // The sidebar's collapse button collapses the whole panel.
    fireEvent.click(within(sidebar).getByTestId("right-sidebar-collapse"))
    expect(aside.getAttribute("data-collapsed")).toBe("true")
    expect(screen.getByTestId("collapsed-bar")).toBeTruthy()
  })

  test("sessions stay mounted while another tab shows, and a new session shows the Sessions tab", async () => {
    window.localStorage.removeItem("pi-lab.researchDiary.open")
    renderPanel("analysis", { id: "p-3", name: "Project 3" }, handlers())
    await expandPanel()
    await agentReady()
    fireEvent.click(screen.getByTestId("panel-tab-diary"))
    expect(tabSelected("diary")).toBe("true")
    const sessions = screen.getByTestId("panel-sessions")
    expect(sessions.hidden).toBe(true)

    fireEvent.keyDown(window, { key: "t", metaKey: true })
    await screen.findByTestId("start-branch")
    fireEvent.click(screen.getByRole("button", { name: "Start agent" }))
    const terminal = await screen.findByTestId("terminal")
    expect(tabSelected("sessions")).toBe("true")
    expect(sessions.hidden).toBe(false)

    fireEvent.click(screen.getByTestId("panel-tab-diary"))
    expect(await screen.findByTestId("research-diary-panel")).toBeTruthy()
    expect(sessions.hidden).toBe(true)
    // The same terminal node: hidden, not unmounted.
    expect(screen.getByTestId("terminal")).toBe(terminal)
    expect(terminal.isConnected).toBe(true)
  })

  test("the + in Analysis opens a terminal in Sessions and a new file as a tab here", async () => {
    renderPanel("analysis", { id: "p-8", name: "Project 8" }, handlers())
    await expandPanel()
    fireEvent.click(screen.getByTestId("panel-tab-files"))
    fireEvent.click(screen.getByTestId("right-sidebar-add-menu"))
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Start agent",
      "New terminal",
      "New file",
    ])
    fireEvent.click(screen.getByRole("menuitem", { name: "New terminal" }))
    expect(await screen.findByTestId("terminal")).toBeTruthy()
    expect(tabSelected("sessions")).toBe("true")
    fireEvent.click(screen.getByTestId("right-sidebar-add-menu"))
    fireEvent.click(screen.getByRole("menuitem", { name: "New file" }))
    expect(screen.getByLabelText("File name")).toBeTruthy()
  })

  test("Analysis shows Sessions, Files, Experiments and Diary by default", async () => {
    window.localStorage.removeItem("pi-lab.researchDiary.open")
    writeProjectPinnedPanels("p-4", ["notes/plan.md"])
    renderPanel("analysis", { id: "p-4", name: "Project 4" }, handlers())
    await expandPanel()
    expect(tabIds()).toEqual(["sessions", "files", "experiments", "diary"])
  })

  test("the pin menu lists the tabs with which are shown, and a shown tab is kept per view", async () => {
    window.localStorage.removeItem("pi-lab.researchDiary.open")
    const first = renderPanel("analysis", { id: "p-5", name: "Project 5" }, handlers())
    await expandPanel()
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    const menu = screen.getByTestId("pin-menu")
    await within(menu).findByTestId("pin-menu-tab-research")
    const rows = within(menu).getAllByRole("menuitemcheckbox")
    expect(
      rows.map((row) => [row.getAttribute("data-tab-id"), row.getAttribute("aria-checked")]),
    ).toEqual([
      ["sessions", "true"],
      ["files", "true"],
      ["research", "false"],
      ["todos", "false"],
      ["experiments", "true"],
      ["diary", "true"],
      ["changes", "false"],
    ])
    // The file search is focused when the menu opens.
    expect(within(menu).getByTestId("pin-menu-search")).toBeTruthy()

    fireEvent.click(within(menu).getByTestId("pin-menu-tab-research"))
    expect(within(menu).getByTestId("pin-menu-tab-research").getAttribute("aria-checked")).toBe(
      "true",
    )
    expect(tabIds()).toEqual(["sessions", "files", "research", "experiments", "diary"])
    first.unmount()

    // Kept after a reload, and only for Analysis.
    const second = renderPanel("analysis", { id: "p-5", name: "Project 5" }, handlers())
    await expandPanel()
    await screen.findByTestId("panel-tab-research")
    expect(tabIds()).toEqual(["sessions", "files", "research", "experiments", "diary"])
    second.unmount()
    window.localStorage.setItem("pi-lab.researchDiary.open", "true")
    renderPanel("tasks", { id: "p-5", name: "Project 5" }, handlers())
    await screen.findByTestId("right-sidebar")
    expect(tabIds()).toEqual(["summary"])
  })

  test("hiding the shown tab moves to another tab, and a tab that is asked for shows again", async () => {
    window.localStorage.removeItem("pi-lab.researchDiary.open")
    renderPanel("analysis", { id: "p-6", name: "Project 6" }, handlers())
    await expandPanel()
    fireEvent.click(screen.getByTestId("panel-tab-diary"))
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    fireEvent.click(screen.getByTestId("pin-menu-tab-diary"))
    expect(tabIds()).toEqual(["sessions", "files", "experiments"])
    expect(tabSelected("sessions")).toBe("true")
    fireEvent.keyDown(window, { key: "Escape" })
    expect(screen.queryByTestId("pin-menu")).toBeNull()

    // The top bar diary button shows the Diary tab again.
    fireEvent.click(screen.getByTestId("diary-button"))
    expect(tabIds()).toEqual(["sessions", "files", "experiments", "diary"])
    expect(tabSelected("diary")).toBe("true")
  })

  test("with no project, Tasks has no Sessions or Diary", async () => {
    renderPanel("tasks", null, handlers())
    expect(screen.getByTestId("diary-button").hasAttribute("disabled")).toBe(true)
    expect(screen.queryByTestId("research-diary-panel")).toBeNull()
    expect(screen.queryByTestId("right-sidebar")).toBeNull()
    expect(screen.queryByTestId("science-sessions-new-agent")).toBeNull()
  })
})
