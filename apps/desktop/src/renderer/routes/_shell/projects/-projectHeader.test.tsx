import { QueryClient } from "@tanstack/react-query"
import { afterEach, describe, expect, test, vi } from "vitest"
import { AppProviders } from "../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../test/fakeTrpcClient"
// StrictMode-wrapped render (see test/render.tsx): reproduces the dev build's
// effect double-invoke so project-view mount effects are exercised as they run.
import { fireEvent, render, screen, waitFor, within } from "../../../test/render"
import { ProjectWorkspace } from "./-ProjectWorkspace"
import { setPendingLaunch } from "./-pendingLaunch"

/** Settings with Plan research and Auto-research linked to a skill, so their buttons launch. */
const LINKED_SETTINGS = {
  editor: { planResearchSkill: "plan-research", autoResearchSkill: "auto-research" },
}

// A card-launched session attaches to the central panel, which mounts a Terminal
// per pane; stub it so a pane needs no live PTY (mirrors CentralPanel's own test).
vi.mock("../../../Terminal", () => ({
  Terminal: ({ inputKind, sessionId }: { inputKind: "agent" | "terminal"; sessionId?: string }) => (
    <div data-testid="terminal" data-input-kind={inputKind} data-session-id={sessionId} />
  ),
}))

function renderWorkspace(handlers: FakeHandlers = {}) {
  const client = createFakeTrpcClient({
    "caffeine.status": () => ({ mode: "off", scope: "system-only", held: false }),
    "projects.get": () => ({
      id: "p1",
      name: "Photon Drift",
      repoPath: "/tmp/photon-drift",
    }),
    "projects.touch": () => ({}),
    "projects.capabilities": () => ({ git: true }),
    "settings.get": () => LINKED_SETTINGS,
    "workflows.status": () => ({ planResearch: null, fetchExperiments: null }),
    "workspaces.ensureMain": () => new Promise(() => {}),
    ...handlers,
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <ProjectWorkspace projectId="p1" activation={{}} />
    </AppProviders>,
  )
}

describe("Project header", () => {
  afterEach(() => window.localStorage.clear())

  test("keeps skill shortcuts inside the menu and removes navigation buttons", async () => {
    renderWorkspace({ "workspaces.ensureMain": () => ({ id: "w1" }) })
    await screen.findByTestId("project-view-title")
    expect(screen.getByTestId("project-view-shortcuts-add")).toBeTruthy()
    expect(screen.queryByTestId("project-view-tasks")).toBeNull()
    expect(screen.queryByTestId("project-header-paper")).toBeNull()
    expect(screen.getByTestId("central-add-menu")).toBeTruthy()
    expect(screen.getByTestId("right-sidebar-new-file")).toBeTruthy()
  })

  test("header keeps project actions, agents, and Caffeine and prevents duplicate launches", async () => {
    const calls: unknown[] = []
    let rejectLaunch!: (error: Error) => void
    renderWorkspace({
      "workspaces.ensureMain": () => ({ id: "w1" }),
      "sessions.startAutoResearch": (input) => {
        calls.push(input)
        return new Promise((_resolve, reject) => {
          rejectLaunch = reject
        })
      },
    })
    const button = await screen.findByTestId("project-view-auto-research")
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false))
    const plan = screen.getByTestId("project-view-plan-research")
    expect(button.nextElementSibling).toBe(plan)
    const status = screen.getByTestId("project-view-status")
    expect(status.nextElementSibling).toBe(button)
    expect(screen.queryByTestId("project-view-research-diary")).toBeNull()
    const more = screen.getByTestId("project-view-actions")
    expect(more.getAttribute("aria-label")).toBe("Skills")
    fireEvent.click(more)
    const skills = screen.getByRole("group", { name: "Skills" })
    expect(within(skills).getAllByRole("button").at(0)).toBe(status)
    expect(within(skills).getAllByRole("button").at(-1)).toBe(
      screen.getByTestId("project-view-shortcuts-add"),
    )
    const divider = screen.getByTestId("project-view-routines").parentElement?.nextElementSibling
    expect(divider?.getAttribute("data-testid")).toBe("title-bar-controls-divider")
    expect(
      divider?.nextElementSibling?.querySelector("[data-testid=agent-status-control]"),
    ).toBeTruthy()
    expect(screen.getByTestId("project-view-shortcuts-add")).toBeTruthy()
    expect(screen.queryByTestId("project-view-tasks")).toBeNull()
    expect(screen.queryByTestId("project-header-paper")).toBeNull()
    const caffeine = screen.getByTestId("caffeine-control")
    expect(divider?.nextElementSibling?.contains(caffeine)).toBe(true)
    expect(screen.queryByTestId("project-view-fetch-experiments")).toBeNull()
    fireEvent.click(button)
    expect(more.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(more)
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true))
    fireEvent.click(button)
    expect(calls).toEqual([{ projectId: "p1", launchId: expect.any(String) }])
    rejectLaunch(new Error("Launch unavailable"))
    expect((await screen.findByTestId("project-launch-error")).textContent).toContain(
      "Launch unavailable",
    )
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false))
  })

  test("Project status starts the project summary workflow directly", async () => {
    const run = vi.fn(() => ({ running: true }))
    renderWorkspace({ "workflows.run": run })
    fireEvent.click(await screen.findByTestId("project-view-actions"))
    const button = screen.getByTestId("project-view-status")
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false))
    fireEvent.click(button)
    await waitFor(() => expect(run).toHaveBeenCalledWith({ projectId: "p1", task: "summary" }))
    expect(await screen.findByTestId("workflow-result-dialog")).toBeTruthy()
  })

  test("Update research journal launches the bundled skill for the active project", async () => {
    const start = vi.fn(() => {
      throw new Error("Journal launch failed")
    })
    renderWorkspace({
      "workspaces.ensureMain": () => ({ id: "w1" }),
      "sessions.startSkill": start,
    })
    fireEvent.click(await screen.findByTestId("project-view-actions"))
    fireEvent.click(screen.getByRole("button", { name: "Update research journal" }))
    expect((await screen.findByTestId("project-launch-error")).textContent).toContain(
      "Journal launch failed",
    )
    expect(start).toHaveBeenCalledWith({
      projectId: "p1",
      origin: "project",
      skillSlug: "research-diary",
      launchId: expect.any(String),
    })
  })

  test("Auto research and Plan research show only their icon, named in aria-label, title and helper text", async () => {
    renderWorkspace({ "workspaces.ensureMain": () => ({ id: "w1" }) })
    const autoResearch = await screen.findByTestId("project-view-auto-research")
    await waitFor(() => expect(autoResearch.hasAttribute("disabled")).toBe(false))
    const status = screen.getByTestId("project-view-status")
    const iconButtons: [string, string][] = [
      ["project-view-auto-research", "Auto research"],
      ["project-view-plan-research", "Plan research"],
    ]
    for (const [testId, name] of iconButtons) {
      const button = screen.getByTestId(testId)
      expect(button.textContent, testId).toBe("")
      expect(button.querySelector("svg"), testId).toBeTruthy()
      expect(button.getAttribute("aria-label"), testId).toContain(name)
      expect(button.getAttribute("title"), testId).toBe(name)
      expect(button.getAttribute("data-feature-label"), testId).toBe(name)
      const help = button.getAttribute("data-feature-help") ?? ""
      expect(help, testId).not.toBe("")
      expect(help, testId).not.toBe(name)
      // Same square size and style as the Project status button.
      expect(button.className, testId).toContain("size-7")
      expect(button.className, testId).not.toContain("px-2")
    }
    expect(status.className).toContain("size-7")
  })

  test("records opening a project for the recent-project menu", async () => {
    const touched: unknown[] = []
    renderWorkspace({
      "projects.touch": (input) => {
        touched.push(input)
        return {}
      },
    })
    await waitFor(() => expect(touched).toEqual([{ id: "p1" }]))
  })

  test("omits stage dots even when the project has a saved stage", async () => {
    renderWorkspace({
      "projects.get": () => ({
        id: "p1",
        name: "Photon Drift",
        repoPath: "/tmp/photon-drift",
        metadata: { stage: "paperWriting" },
      }),
    })
    const heading = await screen.findByRole("heading", { level: 1, name: "Photon Drift" })
    expect(heading.title).toBe("/tmp/photon-drift")
    expect(screen.queryByTestId("project-view-stage")).toBeNull()
    expect(screen.getByTestId("project-view-shortcuts-add")).toBeTruthy()
  })

  test("shows the computer's short host name and the path from its home folder", async () => {
    renderWorkspace({
      "projects.get": () => ({ id: "p1", name: "Photon Drift", repoPath: "/home/ada/code/drift" }),
      "server.hello": () => ({
        capabilities: [],
        hostname: "lab-mini.local",
        homeDir: "/home/ada",
      }),
    })
    expect((await screen.findByTestId("project-view-machine")).textContent).toBe("machine:lab-mini")
    expect(screen.getByTestId("project-view-path").textContent).toBe("~/code/drift")
    expect(screen.getByRole("heading", { name: "Photon Drift" }).title).toBe("/home/ada/code/drift")
  })

  test("shows the full path outside the home folder, and from a server that names no home", async () => {
    renderWorkspace({
      "server.hello": () => ({ capabilities: [], hostname: "10.0.0.5" }),
    })
    expect((await screen.findByTestId("project-view-machine")).textContent).toBe("machine:10.0.0.5")
    expect(screen.getByTestId("project-view-path").textContent).toBe("/tmp/photon-drift")
  })

  test("shows only the path when the server gives no host name", async () => {
    renderWorkspace({ "server.hello": () => ({ capabilities: [], homeDir: "/tmp" }) })
    expect((await screen.findByTestId("project-view-path")).textContent).toBe("~/photon-drift")
    expect(screen.queryByTestId("project-view-machine")).toBeNull()
    expect(screen.getAllByTestId("project-view-divider")).toHaveLength(1)
  })

  test("shows no machine, path or divider until the server names itself", async () => {
    renderWorkspace({ "server.hello": () => new Promise(() => {}) })
    await screen.findByRole("heading", { name: "Photon Drift" })
    expect(screen.getByTestId("project-view-title").textContent).toBe("Photon Drift")
    expect(screen.queryByTestId("project-view-divider")).toBeNull()
  })

  test("keeps project type editing out of the project header", async () => {
    renderWorkspace()
    await screen.findByRole("heading", { name: "Photon Drift" })
    expect(screen.queryByTestId("project-view-type")).toBeNull()
  })

  test("the project title in the top bar is not bold and keeps its size", async () => {
    renderWorkspace()
    const title = await screen.findByRole("heading", { level: 1, name: "Photon Drift" })
    expect(title.className).not.toMatch(/font-(semibold|bold|medium)/)
    expect(title.className).toContain("text-sm")
  })

  test("translates the Git notice while preserving the project name", async () => {
    window.localStorage.setItem("pi-lab.interface.language", "nb")
    renderWorkspace({ "projects.capabilities": () => ({ git: false }) })

    const notice = await screen.findByTestId("non-git-project-notice")
    expect(notice.textContent).toContain("Dette prosjektet er ikke sporet med Git.")
    expect(await screen.findByRole("heading", { name: "Photon Drift" })).toBeTruthy()
  })
  test("renders the shared Caffeine control while the workspace opens", async () => {
    renderWorkspace()

    const control = await screen.findByTestId("caffeine-control")
    expect(control.closest("header")).toBeTruthy()
    expect(await screen.findByRole("heading", { name: "Photon Drift" })).toBeTruthy()
  })

  test("explains disabled Git features and initializes Git explicitly", async () => {
    let git = false
    const initializeCalls: unknown[] = []
    renderWorkspace({
      "projects.capabilities": () => ({ git }),
      "projects.initializeGit": (input) => {
        initializeCalls.push(input)
        git = true
        return {
          id: "p1",
          name: "Photon Drift",
          repoPath: "/tmp/photon-drift",
          defaultBranch: "main",
        }
      },
    })

    const notice = await screen.findByTestId("non-git-project-notice")
    expect(notice.textContent).toContain("This project is not git tracked")
    expect(notice.textContent).toContain("Initialize Git for worktrees.")
    expect(screen.getByTestId("project-view-plan-research").hasAttribute("disabled")).toBe(false)
    expect(screen.getByTestId("project-view-auto-research").hasAttribute("disabled")).toBe(true)

    fireEvent.click(screen.getByRole("button", { name: "Initialize Git" }))

    await waitFor(() => expect(initializeCalls).toEqual([{ id: "p1" }]))
    await waitFor(() => expect(screen.queryByTestId("non-git-project-notice")).toBeNull())
    expect(screen.getByTestId("project-view-plan-research").hasAttribute("disabled")).toBe(false)
  })

  test("allows the concise non-Git notice to be dismissed", async () => {
    renderWorkspace({ "projects.capabilities": () => ({ git: false }) })
    await screen.findByTestId("non-git-project-notice")
    fireEvent.click(screen.getByRole("button", { name: "Dismiss Git notice" }))
    expect(screen.queryByTestId("non-git-project-notice")).toBeNull()
    expect(window.localStorage.getItem("pi-lab.project.p1.nonGitNoticeDismissed")).toBe("true")
  })

  test("keeps Git features disabled and surfaces a capability-check failure", async () => {
    renderWorkspace({
      "projects.capabilities": async () => {
        throw new Error("filesystem unavailable")
      },
    })

    const alert = await screen.findByTestId("project-git-capability-error")
    expect(alert.textContent).toContain("filesystem unavailable")
    expect(screen.getByTestId("project-view-plan-research").hasAttribute("disabled")).toBe(false)
    expect(screen.getByTestId("project-view-auto-research").hasAttribute("disabled")).toBe(true)
    expect(screen.queryByTestId("non-git-project-notice")).toBeNull()
  })

  test("a done Plan research control opens the result popup with a last-checked line", async () => {
    renderWorkspace({
      "workflows.status": () => ({
        planResearch: {
          running: false,
          result: "Photon Drift is on track.",
          inputHash: "h",
          lastCheckedAt: Date.now() - 120_000,
          errorMessage: null,
        },
        fetchExperiments: null,
      }),
      "workflows.run": () => ({
        cached: true,
        running: false,
        result: "Photon Drift is on track.",
        inputHash: "h",
        lastCheckedAt: Date.now(),
        errorMessage: null,
      }),
    })

    const button = await screen.findByTestId("project-view-plan-research")
    await waitFor(() => expect(button.getAttribute("data-state")).toBe("done"))

    fireEvent.click(button)

    const dialog = await screen.findByTestId("workflow-result-dialog")
    expect(within(dialog).getByTestId("workflow-result-text").textContent).toContain(
      "Photon Drift is on track.",
    )
    expect(within(dialog).getByTestId("workflow-result-last-checked").textContent).toContain(
      "Last checked:",
    )
    expect(dialog.textContent).toContain("Research plan")
  })

  test("an errored Plan research control surfaces the failure in the popup (no silent failure)", async () => {
    renderWorkspace({
      "workflows.status": () => ({
        planResearch: {
          running: false,
          result: "",
          inputHash: "h",
          lastCheckedAt: Date.now(),
          errorMessage: "model unavailable",
        },
        fetchExperiments: null,
      }),
      "workflows.run": () => ({
        cached: false,
        running: false,
        result: "",
        inputHash: "h",
        lastCheckedAt: Date.now(),
        errorMessage: "model unavailable",
      }),
    })

    const button = await screen.findByTestId("project-view-plan-research")
    await waitFor(() => expect(button.getAttribute("data-state")).toBe("error"))

    fireEvent.click(button)

    const dialog = await screen.findByTestId("workflow-result-dialog")
    expect(within(dialog).getByTestId("workflow-result-error").textContent).toContain(
      "model unavailable",
    )
    expect(within(dialog).queryByTestId("workflow-result-text")).toBeNull()
  })
})

/**
 * Regression (bug: a card-launched agent left the project workspace wedged on
 * "Opening project…"). A project card now records the launch intent and navigates
 * immediately; the project view picks it up on mount, opens the project via
 * `ensureMain` **independently** of the launch, runs the launch itself, and
 * attaches the returned session so it is selectable — or surfaces a failed launch,
 * never a silent failure or a permanent "Opening project…".
 */
describe("Card-triggered launch on the project view", () => {
  // Distinct projectIds per test: the central panel persists restored state per
  // project in a module-level store, so reusing one id would leak sessions between
  // cases. A resolving `ensureMain` opens the project independently of the launch.
  function renderLaunch(projectId: string, handlers: FakeHandlers) {
    const client = createFakeTrpcClient({
      "caffeine.status": () => ({ mode: "off", scope: "system-only", held: false }),
      "projects.get": () => ({
        id: projectId,
        name: "Photon Drift",
        repoPath: "/tmp/photon-drift",
      }),
      "projects.capabilities": () => ({ git: true }),
      "settings.get": () => LINKED_SETTINGS,
      "workflows.status": () => ({ planResearch: null, fetchExperiments: null }),
      "workspaces.ensureMain": () => ({ id: "w1" }),
      "agents.list": () => [],
      "agents.projectChoice": () => ({ agentId: null }),
      ...handlers,
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <AppProviders client={client} queryClient={queryClient}>
        <ProjectWorkspace projectId={projectId} activation={{}} />
      </AppProviders>,
    )
  }

  test("opens the project and attaches the auto-research session it launches", async () => {
    setPendingLaunch("launch-auto", { kind: "auto-research" })
    const calls: unknown[] = []
    renderLaunch("launch-auto", {
      "sessions.startAutoResearch": (input) => {
        calls.push(input)
        return { sessionId: "auto-1", workspaceId: "wt-1", kind: "worktree" as const }
      },
    })

    // The project opens (central panel mounts) rather than sticking on "Opening project…".
    await screen.findByTestId("central-panel")
    expect(screen.queryByText("Opening project…")).toBeNull()

    // The view — not the card — ran the launch, and its session attached as the
    // active, selectable agent tab (a pane the user can click into).
    await waitFor(() =>
      expect(calls).toEqual([{ projectId: "launch-auto", launchId: expect.any(String) }]),
    )
    const tabSelect = await screen.findByRole("button", { name: "Auto-research" })
    const tab = tabSelect.closest("[data-testid='central-tab']")
    expect(tab?.getAttribute("data-tab-kind")).toBe("agent")
    expect(tab?.getAttribute("data-active")).toBe("true")
    expect((await screen.findByTestId("terminal")).getAttribute("data-session-id")).toBe("auto-1")
  })

  test("surfaces a failed card-triggered launch without wedging the view", async () => {
    setPendingLaunch("launch-auto-fail", { kind: "auto-research" })
    renderLaunch("launch-auto-fail", {
      "sessions.startAutoResearch": () => {
        throw new Error("cluster unreachable")
      },
    })

    // The project still opens, and the failure surfaces (no silent failure).
    await screen.findByTestId("central-panel")
    const banner = await screen.findByTestId("project-launch-error")
    expect(banner.textContent).toContain("cluster unreachable")
    expect(screen.queryByText("Opening project…")).toBeNull()
  })
})
