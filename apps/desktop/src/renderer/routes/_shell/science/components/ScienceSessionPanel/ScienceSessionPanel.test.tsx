import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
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
 * The Tasks right panel, driven through its public component with a faked tRPC client
 * (mocked: no main process).
 */
const {
  ScienceSessionPanel,
  SciencePanelCollapsedBar,
  SciencePanelDiaryButton,
  useSciencePanel,
  useSciencePanelRow,
} = await import("./ScienceSessionPanel")

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  // Most tests start from a diary turned off, so the panel starts collapsed.
  window.localStorage.setItem("pi-lab.researchDiary.open", "false")
})

function handlers(): FakeHandlers {
  return {
    "workspaces.ensureMain": () => ({ id: "ws-1" }),
    "settings.get": () => ({ agents: { defaultAgentId: "claude-code" } }),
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
function Harness({ project }: { project: { id: string; name: string } | null }) {
  const row = useSciencePanelRow(
    useSciencePanel(),
    useSciencePanelWidth(SCIENCE_PANEL_MIN_WIDTH),
    300,
    { preferred: 320, min: 320 },
  )
  return (
    <>
      <SciencePanelDiaryButton
        testId="diary-button"
        panel={row.panel}
        disabled={project === null}
      />
      <SciencePanelCollapsedBar testId="collapsed-bar" panel={row.panel} />
      <ScienceSessionPanel
        project={project}
        panel={row.panel}
        width={row.width}
        taskTab={null}
        onOpenFile={() => undefined}
        onNewPane={() => undefined}
      />
    </>
  )
}

function renderPanel(project: { id: string; name: string } | null, fake: FakeHandlers) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient(fake)
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <Harness project={project} />
    </AppProviders>,
  )
}

/** Whether the right sidebar tab `id` is the selected one. */
function tabSelected(id: string): string | null {
  return screen.getByTestId(`panel-tab-${id}`).getAttribute("aria-selected")
}

/** Open the collapsed panel with its expand button. */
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

  test("Tasks shows only Summary", async () => {
    window.localStorage.setItem("pi-lab.researchDiary.open", "true")
    // A hidden tab from the old defaults stays hidden.
    window.localStorage.setItem("pi-lab.sciencePanel.tabToggles.tasks", '["research"]')
    renderPanel({ id: "p-1", name: "Project 1" }, handlers())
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

  test("the diary button opens the panel on the Diary tab, and while it shows hides the panel", async () => {
    renderPanel({ id: "p-2", name: "Project 2" }, handlers())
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
    renderPanel({ id: "p-1", name: "Project 1" }, handlers())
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

  test("the pin menu lists the tabs with which are shown, and a shown tab is kept", async () => {
    const first = renderPanel({ id: "p-5", name: "Project 5" }, handlers())
    await expandPanel()
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    const menu = screen.getByTestId("pin-menu")
    await within(menu).findByTestId("pin-menu-tab-research")
    const rows = within(menu).getAllByRole("menuitemcheckbox")
    expect(
      rows.map((row) => [row.getAttribute("data-tab-id"), row.getAttribute("aria-checked")]),
    ).toEqual([
      ["summary", "true"],
      ["files", "false"],
      ["research", "false"],
      ["todos", "false"],
      ["diary", "false"],
      ["changes", "false"],
    ])
    // The file search is focused when the menu opens.
    expect(within(menu).getByTestId("pin-menu-search")).toBeTruthy()

    fireEvent.click(within(menu).getByTestId("pin-menu-tab-research"))
    expect(within(menu).getByTestId("pin-menu-tab-research").getAttribute("aria-checked")).toBe(
      "true",
    )
    expect(tabIds()).toEqual(["summary", "research"])
    first.unmount()

    // Kept after a reload.
    renderPanel({ id: "p-5", name: "Project 5" }, handlers())
    await expandPanel()
    await screen.findByTestId("panel-tab-research")
    expect(tabIds()).toEqual(["summary", "research"])
  })

  test("hiding the shown tab moves to another tab, and a tab that is asked for shows again", async () => {
    renderPanel({ id: "p-6", name: "Project 6" }, handlers())
    fireEvent.click(screen.getByTestId("diary-button"))
    await screen.findByTestId("right-sidebar")
    expect(tabIds()).toEqual(["summary", "diary"])
    fireEvent.click(screen.getByTestId("right-sidebar-pin"))
    fireEvent.click(screen.getByTestId("pin-menu-tab-diary"))
    expect(tabIds()).toEqual(["summary"])
    expect(tabSelected("summary")).toBe("true")
    fireEvent.keyDown(window, { key: "Escape" })
    expect(screen.queryByTestId("pin-menu")).toBeNull()

    // The diary button shows the Diary tab again.
    fireEvent.click(screen.getByTestId("diary-button"))
    expect(tabIds()).toEqual(["summary", "diary"])
    expect(tabSelected("diary")).toBe("true")
  })

  test("with no project there is no Diary", async () => {
    renderPanel(null, handlers())
    expect(screen.getByTestId("diary-button").hasAttribute("disabled")).toBe(true)
    expect(screen.queryByTestId("research-diary-panel")).toBeNull()
    expect(screen.queryByTestId("right-sidebar")).toBeNull()
  })
})
