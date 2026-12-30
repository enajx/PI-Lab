import type { Project, ProjectMetadata } from "@pi-lab/local-db"
import type { ProjectCardButton } from "@pi-lab/local-db/editor-settings"
import { QueryClient } from "@tanstack/react-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router"
import { type Observer, observable } from "@trpc/server/observable"
import type { ReactNode } from "react"
import { describe, expect, test, vi } from "vitest"
import type { LiveAgentStatus } from "../../../../../../shared/agentStatus"
import { CardGrid, ResizableCardGridItem } from "../../../../../components/CardGrid"
import { setInterfaceLanguage } from "../../../../../i18n/language"
import { WindowNoticeArea } from "../../../../../notifications/WindowNotice"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../../test/fakeTrpcClient"
// StrictMode-wrapped render (see test/render.tsx): reproduces the dev build's
// effect double-invoke so mount effects run as they do in the app.
import { act, fireEvent, render, screen, waitFor, within } from "../../../../../test/render"
import { useProjectCardButtons } from "../../../../../trpc/useProjectCardButtons"
import { ProjectActivityProvider } from "../../../-ProjectActivity"
import { readPendingLaunch } from "../../../projects/-pendingLaunch"
import { type CardMachine, ProjectCard } from "./ProjectCard"

/** Card behavior through renderer providers and a fake IPC client. */
function project(overrides: Partial<Project> & Pick<Project, "id" | "name">): Project {
  return {
    repoPath: `/tmp/${overrides.id}`,
    defaultBranch: "main",
    color: null,
    thumbnail: null,
    digitalRain: false,
    // A stored gradient so the card doesn't try to persist a default on first render.
    gradient: { seed: 1, palette: ["#FFC700"] },
    metadata: null,
    taskRelPath: null,
    mainRelPath: null,
    typeId: "research",
    agentConfig: null,
    sortIndex: 0,
    sortOrder: null,
    archivedAt: null,
    createdAt: 0,
    updatedAt: 0,
    lastOpenedAt: 0,
    ...overrides,
  }
}

/** A "no runs yet" workflow status — both controls render idle. */
const IDLE_STATUS = { summary: null, fetchExperiments: null }

/** Settings with every card button shown (the user turned Auto-research on). */
const ALL_CARD_BUTTONS = {
  "settings.get": () => ({
    editor: {
      autoResearchSkill: "auto-research",
      projectCardButtons: ["tasks", "analysis", "latex", "auto-research"],
    },
  }),
}

function renderCard(p: Project, handlers: FakeHandlers = {}) {
  return renderCardIn(p, handlers, (card) => card, null, null)
}

/** The card as the Dashboard renders it: the chosen buttons come from this Mac's settings (`buttons` forces them). */
function CardWithSettings({
  project,
  machine,
  buttons,
}: {
  project: Parameters<typeof ProjectCard>[0]["project"]
  machine: CardMachine | null
  buttons: ReadonlySet<ProjectCardButton> | null
}) {
  const [fromSettings] = useProjectCardButtons()
  return <ProjectCard project={project} machine={machine} shownButtons={buttons ?? fromSettings} />
}

/** Render the card through `wrap`, e.g. inside a dashboard CardGrid; `machine` null is this Mac. */
function renderCardIn(
  p: Project,
  handlers: FakeHandlers,
  wrap: (card: ReactNode) => ReactNode,
  machine: CardMachine | null,
  buttons: ReadonlySet<ProjectCardButton> | null,
) {
  const { thumbnail, ...fields } = p
  const summary = { ...fields, hasThumbnail: thumbnail !== null }
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient({
    "sessions.onStatus": () => [],
    "agents.list": () => [],
    "agents.projectChoice": () => ({ agentId: null }),
    "projects.capabilities": () => ({ git: true }),
    "workflows.status": () => IDLE_STATUS,
    "sessions.projectAgents": () => [],
    "workflows.onOutput": () => ({ kind: "start", command: "agent" }),
    "projects.artefactTiles": () => [],
    "projects.thumbnail": () => ({ dataUrl: thumbnail, tooLarge: false }),
    // An install that never changed the card buttons setting.
    "settings.get": () => ({ editor: {} }),
    ...handlers,
  })

  const rootRoute = createRootRoute({ component: Outlet })
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () =>
      wrap(<CardWithSettings project={summary} machine={machine} buttons={buttons} />),
  })
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$projectId",
    component: function ProjectRouteMarker() {
      const { projectId } = projectRoute.useParams()
      return <div data-testid="on-project-route" data-project-id={projectId} />
    },
  })
  const analysisRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/science/analysis",
    validateSearch: (search: Record<string, unknown>) => ({
      projectId: typeof search.projectId === "string" ? search.projectId : "",
    }),
    component: () => (
      <div data-testid="on-analysis-route">
        {(analysisRoute.useSearch() as { projectId: string }).projectId}
      </div>
    ),
  })
  const latexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/science/latex",
    validateSearch: (search: Record<string, unknown>) => ({
      projectId: typeof search.projectId === "string" ? search.projectId : "",
    }),
    component: () => (
      <div data-testid="on-latex-route">
        {(latexRoute.useSearch() as { projectId: string }).projectId}
      </div>
    ),
  })
  const tasksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/science/tasks",
    validateSearch: (search: Record<string, unknown>) => ({
      projectId: typeof search.projectId === "string" ? search.projectId : "",
    }),
    component: () => (
      <div data-testid="on-tasks-route">
        {(tasksRoute.useSearch() as { projectId: string }).projectId}
      </div>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      projectRoute,
      analysisRoute,
      latexRoute,
      tasksRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  })

  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <ProjectActivityProvider>
        {/* biome-ignore lint/suspicious/noExplicitAny: test router type plumbing. */}
        <RouterProvider router={router as any} />
      </ProjectActivityProvider>
    </AppProviders>,
  )
}

const FULL_METADATA: ProjectMetadata = {
  collaborators: "Ada Lovelace, Alan Turing",
  venue: "NeurIPS 2026",
  deadline: "2026-11-30",
  emojiTags: ["🔬", "🚀"],
  referenceLinks: [
    { url: "https://example.com/paper", label: "Preprint" },
    { url: "https://example.com/code" },
  ],
}

describe("ProjectCard thumbnail", () => {
  test("the thumbnail height follows the shared card height scale", async () => {
    const renderInGrid = () =>
      renderCardIn(
        project({ id: "p1", name: "Tall" }),
        {},
        (card) => (
          <CardGrid surface="dashboard" cardIds={["p1"]}>
            <ResizableCardGridItem cardId="p1" label="Tall">
              {card}
            </ResizableCardGridItem>
          </CardGrid>
        ),
        null,
        null,
      )
    const first = renderInGrid()
    const baseHeight = Number.parseFloat(
      (await screen.findByTestId("project-card-image")).style.height,
    )
    expect(baseHeight).toBeGreaterThan(0)
    first.unmount()
    window.localStorage.setItem(
      "pi-lab.cardGrid.dashboard.size",
      JSON.stringify({ width: 1, height: 1.5 }),
    )
    renderInGrid()
    const tallHeight = Number.parseFloat(
      (await screen.findByTestId("project-card-image")).style.height,
    )
    expect(tallHeight).toBe(Math.round(baseHeight * 1.5))
  })

  test("hides the project stage timeline on cards by default", async () => {
    renderCard(project({ id: "p1", name: "cpp-research", metadata: { stage: "experiments" } }))
    const title = await screen.findByTestId("project-card-title")
    const status = screen.getByTestId("project-card-status")
    expect(title.textContent).toBe("cpp-research")
    expect(title.parentElement).toBe(screen.getByTestId("project-card-open"))
    expect(title.nextElementSibling).toBe(status)
    expect(title.className).toContain("w-full")
    expect(status.textContent).toBe("No active agents")
    expect(screen.queryByTestId("project-card-stage")).toBeNull()
  })

  test("shows the project stage timeline when enabled in Settings", async () => {
    window.localStorage.setItem("pi-lab.projects.showCardTimeline", "true")
    renderCard(project({ id: "p1", name: "cpp-research", metadata: { stage: "experiments" } }))
    await screen.findByTestId("project-card-title")
    const stage = screen.getByTestId("project-card-stage")
    expect(screen.getByTestId("project-card-actions").nextElementSibling).toBe(stage)
    expect(
      within(stage).getByTestId("project-card-stage-step-experiments").getAttribute("aria-current"),
    ).toBe("step")
    window.localStorage.removeItem("pi-lab.projects.showCardTimeline")
  })

  test("does not expose the removed card type dropdown or fetch control", async () => {
    renderCard(project({ id: "p1", name: "Project" }))
    await screen.findByTestId("project-card")
    expect(screen.queryByTestId("project-card-type-p1")).toBeNull()
    expect(screen.queryByTestId("project-card-fetch-experiments")).toBeNull()
  })

  test("loads the card artwork variant separately from the project summary", async () => {
    const requests: unknown[] = []
    renderCard(project({ id: "p1", name: "Picture", thumbnail: "data:image/gif;base64,AAAA" }), {
      "projects.thumbnail": (input) => {
        requests.push(input)
        return { dataUrl: "data:image/gif;base64,AAAA", tooLarge: false }
      },
    })
    await waitFor(() => {
      expect(
        screen.getByTestId("project-card-image").querySelector("img")?.getAttribute("src"),
      ).toBe("data:image/gif;base64,AAAA")
    })
    expect(requests).toEqual([{ id: "p1", variant: "card" }])
  })

  test("a slow image read cannot replace a later gradient choice", async () => {
    let pendingReader: { onload: (() => void) | null } | null = null
    class SlowFileReader {
      result = "data:image/gif;base64,AAAA"
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      onabort: (() => void) | null = null
      readAsDataURL() {
        pendingReader = this
      }
    }
    vi.stubGlobal("FileReader", SlowFileReader)
    const thumbnails: unknown[] = []
    const gradients: unknown[] = []
    renderCard(project({ id: "p1", name: "Picture" }), {
      "projects.setThumbnail": (input) => {
        thumbnails.push(input)
        return project({ id: "p1", name: "Picture" })
      },
      "projects.setGradient": (input) => {
        gradients.push(input)
        return project({ id: "p1", name: "Picture" })
      },
    })
    fireEvent.change(await screen.findByTestId("project-card-thumbnail-input"), {
      target: { files: [new File(["GIF89a"], "slow.gif", { type: "image/gif" })] },
    })
    await waitFor(() => expect(pendingReader).not.toBeNull())
    fireEvent.contextMenu(screen.getByTestId("project-card"))
    fireEvent.click(screen.getByTestId("project-card-menu-thumbnail"))
    fireEvent.click(screen.getByTestId("project-card-artwork-gradient"))
    await waitFor(() => expect(gradients).toHaveLength(1))
    ;(pendingReader as SlowFileReader | null)?.onload?.()
    await Promise.resolve()
    expect(thumbnails).toHaveLength(0)
    vi.unstubAllGlobals()
  })
})

describe("ProjectCard metadata", () => {
  test("shows a rejected project action without losing the card", async () => {
    renderCardIn(
      project({ id: "failed-hide", name: "Keep this project" }),
      {
        "settings.get": () => ({}),
        "projects.setArchived": () =>
          Promise.reject(new Error("Could not save project visibility")),
      },
      (card) => <WindowNoticeArea>{card}</WindowNoticeArea>,
      null,
      null,
    )
    fireEvent.contextMenu(await screen.findByTestId("project-card-body"))
    fireEvent.click(screen.getByTestId("project-card-menu-hide"))
    const error = await screen.findByTestId("project-card-error")
    expect(error.textContent).toContain("Keep this project: Could not save project visibility")
    expect(screen.getByTestId("project-card").contains(error)).toBe(false)
    fireEvent.click(within(error).getByRole("button", { name: "Dismiss" }))
    expect(screen.queryByTestId("project-card-error")).toBeNull()
    expect(screen.getByTestId("project-card")).toBeTruthy()
  })
  test("translates the card status and artwork chooser when language changes", async () => {
    renderCard(project({ id: "translated", name: "Study" }))
    act(() => setInterfaceLanguage("es"))
    expect((await screen.findByTestId("project-card-status")).textContent).toContain(
      "No hay agentes activos",
    )
    fireEvent.contextMenu(screen.getByTestId("project-card"))
    expect(screen.getByTestId("project-card-menu-thumbnail").textContent).toContain(
      "Establecer miniatura",
    )
    fireEvent.click(screen.getByTestId("project-card-menu-thumbnail"))
    expect(screen.getByRole("dialog", { name: "Establecer miniatura" })).toBeTruthy()
    act(() => setInterfaceLanguage("en"))
  })
  test("a visual look redraws the cover and moves it only while an agent works", async () => {
    localStorage.setItem("pi-lab.visualLook", "halfdots")
    // jsdom has no canvas. The cover has no size here, so it never draws on this one.
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({} as unknown as null)
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true)
    let emit: Observer<LiveAgentStatus[], unknown> | undefined
    const session = {
      sessionId: "look-agent",
      projectId: "look",
      projectName: "Look",
      agentId: "codex",
      workspaceId: "w1",
      origin: "project" as const,
    }
    renderCard(project({ id: "look", name: "Look" }), {
      "sessions.onStatus": () =>
        observable<LiveAgentStatus[]>((observer) => {
          emit = observer
          observer.next([{ ...session, state: "waiting" }])
          return () => {
            emit = undefined
          }
        }),
    })
    const status = await screen.findByTestId("project-card-status")
    await waitFor(() =>
      expect(within(status).getByTestId("look-mark").dataset.mark).toBe("waiting"),
    )
    expect(screen.getByTestId("project-card-look").dataset.animating).toBe("false")
    expect(screen.queryByTestId("project-card-gradient")).toBeNull()

    act(() => emit?.next([{ ...session, state: "working" }]))
    await waitFor(() =>
      expect(screen.getByTestId("project-card-look").dataset.animating).toBe("true"),
    )
    expect(within(status).getByTestId("look-mark").dataset.mark).toBe("working")

    // Like the gradient, it rests while the user is in another app.
    fireEvent(window, new Event("blur"))
    expect(screen.getByTestId("project-card-look").dataset.animating).toBe("false")
    fireEvent(window, new Event("focus"))
    expect(screen.getByTestId("project-card-look").dataset.animating).toBe("true")
    getContext.mockRestore()
    hasFocus.mockRestore()
  })
  test("a visual look never redraws the user's own thumbnail", async () => {
    localStorage.setItem("pi-lab.visualLook", "ascii")
    renderCard(project({ id: "own", name: "Own picture", thumbnail: "data:image/gif;base64,AAAA" }))
    const image = await screen.findByTestId("project-card-image")
    await waitFor(() => expect(image.querySelector("img")).toBeTruthy())
    expect(screen.queryByTestId("project-card-look")).toBeNull()
  })
  test("Digital Rain refreshes from waiting to working without remounting", async () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
    let emit: Observer<LiveAgentStatus[], unknown> | undefined
    const session = {
      sessionId: "rain-agent",
      projectId: "rain-working",
      projectName: "Working rain",
      agentId: "codex",
      workspaceId: "w1",
      origin: "project" as const,
    }

    const idle = renderCard(project({ id: "rain-idle", name: "Idle rain", digitalRain: true }), {
      "projects.digitalRainCharacters": () => ({ characters: "constrain=0" }),
    })
    expect(
      (await screen.findByTestId("project-card-digital-rain")).getAttribute("data-animating"),
    ).toBe("false")
    idle.unmount()

    renderCard(project({ id: "rain-working", name: "Working rain", digitalRain: true }), {
      "sessions.onStatus": () =>
        observable<LiveAgentStatus[]>((observer) => {
          emit = observer
          observer.next([{ ...session, state: "waiting" }])
          return () => {
            emit = undefined
          }
        }),
      "projects.digitalRainCharacters": () => ({ characters: "constrain=1" }),
    })
    await waitFor(() =>
      expect(screen.getByTestId("project-card-status").textContent).toContain("Waiting"),
    )
    expect(
      (await screen.findByTestId("project-card-digital-rain")).getAttribute("data-animating"),
    ).toBe("false")

    act(() => emit?.next([{ ...session, state: "working" }]))
    await waitFor(() =>
      expect(screen.getByTestId("project-card-digital-rain").getAttribute("data-animating")).toBe(
        "true",
      ),
    )
    expect(screen.getByTestId("project-card-status").textContent).toContain("Working")
    getContext.mockRestore()
  })

  test("highlights the entire card, including its action area, on hover", async () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
    renderCard(project({ id: "hover-card", name: "Hover card", digitalRain: true }), {
      "projects.digitalRainCharacters": () => ({ characters: "rain=1" }),
    })

    const card = await screen.findByTestId("project-card")
    const body = screen.getByTestId("project-card-body")
    const actions = screen.getByTestId("project-card-actions")
    const title = screen.getByTestId("project-card-open")

    const image = screen.getByTestId("project-card-image")
    expect(card.className).not.toContain("brightness-105")
    expect(title.className).not.toContain("hover:bg-")
    expect(image.className).toContain("group-hover:brightness-105")
    expect(image.className).toContain("group-hover:contrast-105")
    expect(image.className).toContain("group-hover:saturate-125")
    expect(await screen.findByTestId("project-card-digital-rain")).toBeTruthy()
    const rainHover = screen.getByTestId("project-card-digital-rain-hover")
    expect(rainHover.className).toContain("group-hover:bg-white/[0.06]")
    expect(body.className).toContain("group-hover:brightness-105")
    expect(actions.className).toContain("group-hover:brightness-105")
    getContext.mockRestore()
  })

  test("opens the project when the blank body space above the action divider is clicked", async () => {
    renderCard(project({ id: "open-body", name: "Open body" }))

    fireEvent.click(await screen.findByTestId("project-card-body"))

    expect((await screen.findByTestId("on-project-route")).getAttribute("data-project-id")).toBe(
      "open-body",
    )
  })

  test("renders every filled field under the title, below the image", async () => {
    renderCard(project({ id: "p1", name: "Alpha", metadata: FULL_METADATA }))

    const block = await screen.findByTestId("project-card-metadata")

    // Positioned after the header image within the card (i.e. below the thumbnail).
    const image = screen.getByTestId("project-card-image")
    expect(image.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    expect(within(block).queryByTestId("project-card-collaborators")).toBeNull()
    expect(within(block).queryByTestId("project-card-venue")).toBeNull()
    // Deadline is formatted from the ISO date; assert locale-robustly.
    const deadline = within(block).getByTestId("project-card-deadline").textContent ?? ""
    expect(deadline).toContain("Due")
    expect(deadline).toContain("2026")

    expect(within(block).getAllByTestId("project-card-emoji-tag")).toHaveLength(2)

    expect(within(block).queryByTestId("project-card-links")).toBeNull()
  })

  test("the action buttons render, are compact (icon-only), and share one row", async () => {
    renderCard(project({ id: "pbtn", name: "Kappa", metadata: null }), ALL_CARD_BUTTONS)

    const auto = await screen.findByTestId("project-card-auto-research")
    const analysis = screen.getByTestId("project-card-analysis")
    const latex = screen.getByTestId("project-card-latex")
    const tasks = screen.getByTestId("project-card-tasks")
    const status = screen.getByTestId("project-card-status-button")

    // The Project summary button is replaced by the Project status button.
    expect(screen.queryByTestId("project-card-summary")).toBeNull()

    // Icon-forward: no wrapping text labels, so all fit on one row. Each still
    // carries an accessible name and the hover-help attributes for discoverability.
    for (const button of [auto, analysis, latex, tasks, status]) {
      expect(button.textContent?.trim()).toBe("")
      expect(button.getAttribute("aria-label")).toBeTruthy()
      expect(button.getAttribute("data-feature-help")).toBeTruthy()
    }
    expect(auto.getAttribute("aria-label")).toContain("Auto-research")
    expect(analysis.getAttribute("aria-label")).toContain("Analysis")
    expect(tasks.getAttribute("aria-label")).toContain("Tasks")
    expect(tasks.getAttribute("title")).toBe("Tasks")
    expect(status.getAttribute("aria-label")).toContain("Project status")
    expect(status.getAttribute("title")).toBe("Project status")

    // The action buttons live in one shared footer row, left to right:
    // Project status, Tasks, Analysis, Paper (LaTeX Editor), Auto research.
    for (const button of [analysis, latex, tasks, status]) {
      expect(button.parentElement).toBe(auto.parentElement)
    }
    expect(Array.from(auto.parentElement?.children ?? [])).toEqual([
      status,
      tasks,
      analysis,
      latex,
      auto,
    ])
  })

  test("disables Git-only card actions with an Initialize Git explanation", async () => {
    renderCard(
      project({ id: "plain-folder", name: "Plain", metadata: null, defaultBranch: null }),
      {
        ...ALL_CARD_BUTTONS,
        "projects.capabilities": () => ({ git: false }),
      },
    )

    const auto = await screen.findByTestId("project-card-auto-research")
    const analysis = screen.getByTestId("project-card-analysis")
    const status = screen.getByTestId("project-card-status-button")

    expect((analysis as HTMLButtonElement).disabled).toBe(false)
    // The Project status card opens without Git; only its summary update needs Git.
    expect((status as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(status)
    const summary = await screen.findByTestId("project-status-update-summary")
    for (const button of [auto, summary]) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
      expect(button.getAttribute("data-feature-help")).toContain("Initialize Git")
    }
    fireEvent.click(screen.getByTestId("project-status-close"))

    fireEvent.click(auto)
    expect(screen.queryByTestId("on-project-route")).toBeNull()
    expect(readPendingLaunch("plain-folder")).toBeNull()
  })

  test("legacy optional fields are no longer shown", async () => {
    renderCard(project({ id: "legacy", name: "Legacy", metadata: { venue: "Old venue" } }))
    await screen.findByTestId("project-card")
    expect(screen.queryByTestId("project-card-metadata")).toBeNull()
  })

  test("shows no metadata block when the project has none", async () => {
    renderCard(project({ id: "p3", name: "Gamma", metadata: null }))
    await screen.findByTestId("project-card")
    expect(screen.queryByTestId("project-card-metadata")).toBeNull()
  })

  test("Auto-research opens the project immediately, without awaiting a launch RPC", async () => {
    const calls: unknown[] = []
    renderCard(project({ id: "p5", name: "Epsilon", metadata: null }), {
      ...ALL_CARD_BUTTONS,
      "sessions.startAutoResearch": (input) => {
        calls.push(input)
        return new Promise(() => {})
      },
    })

    const button = await screen.findByTestId("project-card-auto-research")
    fireEvent.click(button)

    const marker = await screen.findByTestId("on-project-route")
    expect(marker.getAttribute("data-project-id")).toBe("p5")
    expect(readPendingLaunch("p5")).toEqual({ kind: "auto-research" })
    expect(calls).toHaveLength(0)
  })

  test("Edit project… opens the dialog and saves project details", async () => {
    const calls: unknown[] = []
    renderCard(project({ id: "p4", name: "Delta", metadata: null }), {
      "projects.updateDetails": (input) => {
        calls.push(input)
        return project({ id: "p4", name: "Delta" })
      },
    })

    fireEvent.contextMenu(await screen.findByTestId("project-card-body"))
    fireEvent.click(screen.getByTestId("project-card-menu-edit"))

    const dialog = screen.getByTestId("edit-project-dialog")
    fireEvent.change(within(dialog).getByTestId("edit-project-name"), {
      target: { value: "Grace Hopper" },
    })
    await waitFor(() =>
      expect((within(dialog).getByTestId("edit-project-save") as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(within(dialog).getByTestId("edit-project-save"))

    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toEqual({
      id: "p4",
      details: {
        name: "Grace Hopper",
        typeId: "research",
        deadline: null,
        agentId: null,
        // "Use default from Settings" clears any per-project analysis format.
        analysisFormat: null,
        emojiTags: [],
        textTags: [],
      },
    })
  })

  test("Set thumbnail opens an artwork chooser for a file, gradient, or Digital Rain", async () => {
    const gradientCalls: unknown[] = []
    const digitalRainCalls: unknown[] = []
    renderCard(project({ id: "artwork-card", name: "Artwork" }), {
      "projects.setGradient": (input) => {
        gradientCalls.push(input)
        return project({ id: "artwork-card", name: "Artwork" })
      },
      "projects.setDigitalRain": (input) => {
        digitalRainCalls.push(input)
        return project({ id: "artwork-card", name: "Artwork", digitalRain: true })
      },
    })

    const image = await screen.findByTestId("project-card-image")
    const picker = screen.getByTestId("project-card-thumbnail-input")
    const pickerClick = vi.spyOn(picker, "click")
    fireEvent.contextMenu(image)
    expect(screen.queryByTestId("project-card-menu-gradient")).toBeNull()

    fireEvent.click(screen.getByTestId("project-card-menu-thumbnail"))
    const dialog = screen.getByTestId("project-card-artwork-dialog")
    expect(dialog).toBeTruthy()

    fireEvent.click(within(dialog).getByTestId("project-card-artwork-file"))
    expect(pickerClick).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId("project-card-artwork-dialog")).toBeNull()

    fireEvent.contextMenu(image)
    fireEvent.click(screen.getByTestId("project-card-menu-thumbnail"))
    fireEvent.click(screen.getByTestId("project-card-artwork-gradient"))
    await waitFor(() => expect(gradientCalls).toHaveLength(1))
    expect(gradientCalls[0]).toMatchObject({ id: "artwork-card" })
    expect(screen.queryByTestId("project-card-artwork-dialog")).toBeNull()

    fireEvent.contextMenu(image)
    fireEvent.click(screen.getByTestId("project-card-menu-thumbnail"))
    fireEvent.click(screen.getByTestId("project-card-artwork-digital-rain"))
    await waitFor(() => expect(digitalRainCalls).toEqual([{ id: "artwork-card", enabled: true }]))
    expect(screen.queryByTestId("project-card-artwork-dialog")).toBeNull()
  })
})

/** Open the card's Project status card and return its "Update project summary" control. */
async function openSummaryControl(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByTestId("project-card-status-button"))
  return screen.findByTestId("project-status-update-summary")
}

describe("ProjectCard Project status summary update", () => {
  test("an idle control triggers a background run on click (no navigation)", async () => {
    const calls: unknown[] = []
    renderCard(project({ id: "wf-idle", name: "Photon", metadata: null }), {
      "workflows.run": (input) => {
        calls.push(input)
        return {
          cached: false,
          running: false,
          result: "done",
          inputHash: "h",
          lastCheckedAt: Date.now(),
          errorMessage: null,
        }
      },
    })

    const summary = await openSummaryControl()
    expect(summary.getAttribute("data-state")).toBe("idle")

    fireEvent.click(summary)

    // The idle click starts a run for this (project, task); it does NOT navigate.
    await waitFor(() => expect(calls).toEqual([{ projectId: "wf-idle", task: "summary" }]))
    expect(screen.queryByTestId("on-project-route")).toBeNull()
  })

  test("a running control shows the loading dots and opens the live log window on click", async () => {
    renderCard(project({ id: "wf-run", name: "Photon", metadata: null }), {
      "workflows.status": () => ({
        summary: {
          running: true,
          result: "",
          inputHash: "",
          lastCheckedAt: 0,
          errorMessage: null,
        },
        fetchExperiments: null,
      }),
      // The window subscribes to the run's live output; emit a streamed line.
      "workflows.onOutput": () => ({ kind: "chunk", stream: "stdout", text: "Reviewing commits…" }),
    })

    const summary = await openSummaryControl()
    await waitFor(() => expect(summary.getAttribute("data-state")).toBe("running"))
    // A running control shows a transform-only moving underline, keeping the
    // workflow window stable while the agent streams activity updates.
    expect(summary.querySelector(".pi-lab-workflow-sweep")).toBeTruthy()
    // A running control is clickable (not disabled) so the user can watch it work.
    expect((summary as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(summary)

    const dialog = await screen.findByTestId("workflow-result-dialog")
    // The live activity log shows the streamed output, and the report is "working…".
    await waitFor(() =>
      expect(within(dialog).getByTestId("workflow-activity-log").textContent).toContain(
        "Reviewing commits…",
      ),
    )
    expect(within(dialog).getByTestId("workflow-result-working")).toBeTruthy()
    expect(within(dialog).queryByTestId("workflow-result-text")).toBeNull()
  })

  test("a done control is neutral (no green) and opens the result popup (result + last-checked) on click", async () => {
    const calls: unknown[] = []
    renderCard(project({ id: "wf-done", name: "Photon", metadata: null }), {
      "workflows.status": () => ({
        summary: {
          running: false,
          result: "Eta is progressing nicely.",
          inputHash: "h",
          lastCheckedAt: Date.now() - 90_000,
          errorMessage: null,
        },
        fetchExperiments: null,
      }),
      "workflows.run": (input) => {
        calls.push(input)
        return {
          cached: true,
          running: false,
          result: "Eta is progressing nicely.",
          inputHash: "h",
          lastCheckedAt: Date.now(),
          errorMessage: null,
        }
      },
    })

    const summary = await openSummaryControl()
    await waitFor(() => expect(summary.getAttribute("data-state")).toBe("done"))
    // A done control is neutral — no green tint (the result lives in the window).
    expect(summary.className).not.toContain("emerald")

    fireEvent.click(summary)

    const dialog = await screen.findByTestId("workflow-result-dialog")
    expect(within(dialog).getByTestId("workflow-result-text").textContent).toContain(
      "Eta is progressing nicely.",
    )
    expect(within(dialog).getByTestId("workflow-result-last-checked").textContent).toContain(
      "Last checked:",
    )
    expect(within(dialog).getByTestId("workflow-result-guidance").textContent).toContain(
      "RESEARCH.md",
    )
    // Clicking a done control also re-checks (the run returns the cache).
    await waitFor(() => expect(calls).toEqual([{ projectId: "wf-done", task: "summary" }]))

    fireEvent.click(within(dialog).getByTestId("workflow-result-close"))
    await waitFor(() => expect(screen.queryByTestId("workflow-result-dialog")).toBeNull())
  })

  test("an errored control stays neutral and opens the popup showing the failure", async () => {
    renderCard(project({ id: "wf-err", name: "Photon", metadata: null }), {
      "workflows.status": () => ({
        summary: {
          running: false,
          result: "",
          inputHash: "h",
          lastCheckedAt: Date.now(),
          errorMessage: "Claude Code is not available",
        },
        fetchExperiments: null,
      }),
      "workflows.run": () => ({
        cached: false,
        running: false,
        result: "",
        inputHash: "h",
        lastCheckedAt: Date.now(),
        errorMessage: "Claude Code is not available",
      }),
    })

    const summary = await openSummaryControl()
    await waitFor(() => expect(summary.getAttribute("data-state")).toBe("error"))
    expect(summary.className).not.toContain("red")

    fireEvent.click(summary)

    const dialog = await screen.findByTestId("workflow-result-dialog")
    expect(within(dialog).getByTestId("workflow-result-error").textContent).toContain(
      "Claude Code is not available",
    )
    expect(within(dialog).queryByTestId("workflow-result-text")).toBeNull()
  })

  test("an idle control opens the result window on the FIRST click", async () => {
    renderCard(project({ id: "wf-first", name: "Photon", metadata: null }), {
      "workflows.run": () => ({
        cached: false,
        running: true,
        result: "",
        inputHash: "h",
        lastCheckedAt: 0,
        errorMessage: null,
      }),
      "workflows.onOutput": () => ({ kind: "start", command: "Claude Code · /usr/bin/claude" }),
    })

    const summary = await openSummaryControl()
    expect(summary.getAttribute("data-state")).toBe("idle")

    // A single click both starts the run AND opens the window (no second click).
    fireEvent.click(summary)
    expect(await screen.findByTestId("workflow-result-dialog")).toBeTruthy()
  })

  test("the window's Recheck button forces a fresh run", async () => {
    const calls: Array<Record<string, unknown>> = []
    renderCard(project({ id: "wf-recheck", name: "Photon", metadata: null }), {
      "workflows.status": () => ({
        summary: {
          running: false,
          result: "Steady progress.",
          inputHash: "h",
          lastCheckedAt: Date.now() - 5_000,
          errorMessage: null,
        },
        fetchExperiments: null,
      }),
      "workflows.run": (input) => {
        calls.push(input as Record<string, unknown>)
        return {
          cached: false,
          running: true,
          result: "Steady progress.",
          inputHash: "h",
          lastCheckedAt: Date.now(),
          errorMessage: null,
        }
      },
      "workflows.onOutput": () => ({ kind: "start", command: "Claude" }),
    })

    const summary = await openSummaryControl()
    await waitFor(() => expect(summary.getAttribute("data-state")).toBe("done"))

    fireEvent.click(summary)
    const dialog = await screen.findByTestId("workflow-result-dialog")
    const recheck = within(dialog).getByTestId("workflow-result-recheck")
    await waitFor(() => expect((recheck as HTMLButtonElement).disabled).toBe(false))

    fireEvent.click(recheck)
    // Recheck re-runs with force:true (bypassing the git-state cache).
    await waitFor(() => expect(calls.some((call) => call.force === true)).toBe(true))
  })
})

test("Analysis opens the selected project without launching an agent", async () => {
  renderCard(project({ id: "analysis-project", name: "Data" }))
  fireEvent.click(await screen.findByTestId("project-card-analysis"))
  expect((await screen.findByTestId("on-analysis-route")).textContent).toBe("analysis-project")
})

test("the Tasks button opens Tasks with this project chosen", async () => {
  renderCard(project({ id: "tasks-project", name: "Tasks", metadata: null }))
  fireEvent.click(await screen.findByTestId("project-card-tasks"))
  expect((await screen.findByTestId("on-tasks-route")).textContent).toBe("tasks-project")
})

test("the LaTeX Editor button opens LaTeX Editor with this project chosen", async () => {
  renderCard(project({ id: "paper-project", name: "Paper", metadata: null }))
  fireEvent.click(await screen.findByTestId("project-card-latex"))
  expect((await screen.findByTestId("on-latex-route")).textContent).toBe("paper-project")
})

test("a paper-only project's card offers only the paper and opens in LaTeX Editor", async () => {
  renderCard(project({ id: "solo", name: "My paper", metadata: { paperOnly: true } }))
  expect(await screen.findByTestId("project-card-latex")).toBeTruthy()
  expect(screen.queryByTestId("project-card-tasks")).toBeNull()
  expect(screen.queryByTestId("project-card-analysis")).toBeNull()
  expect(screen.queryByTestId("project-card-auto-research")).toBeNull()
  expect(screen.queryByTestId("project-card-status-button")).toBeNull()
  fireEvent.click(screen.getByTestId("project-card-body"))
  expect((await screen.findByTestId("on-latex-route")).textContent).toBe("solo")
})

describe("ProjectCard buttons setting", () => {
  test("by default Auto-research is not a button but stays in the card menu", async () => {
    renderCard(project({ id: "default-buttons", name: "Default", metadata: null }), {
      "settings.get": () => ({ editor: { autoResearchSkill: "auto-research" } }),
    })
    expect(await screen.findByTestId("project-card-tasks")).toBeTruthy()
    expect(screen.getByTestId("project-card-analysis")).toBeTruthy()
    expect(screen.getByTestId("project-card-latex")).toBeTruthy()
    expect(screen.queryByTestId("project-card-auto-research")).toBeNull()

    fireEvent.contextMenu(screen.getByTestId("project-card-body"))
    const menu = screen.getByTestId("project-card-menu")
    // Shown buttons are not repeated in the menu.
    expect(within(menu).queryByTestId("project-card-menu-tasks")).toBeNull()
    expect(within(menu).queryByTestId("project-card-menu-analysis")).toBeNull()
    expect(within(menu).queryByTestId("project-card-menu-latex")).toBeNull()
    const item = within(menu).getByTestId("project-card-menu-auto-research")
    expect(item.textContent).toContain("Auto-research")
    fireEvent.click(item)

    const marker = await screen.findByTestId("on-project-route")
    expect(marker.getAttribute("data-project-id")).toBe("default-buttons")
    expect(readPendingLaunch("default-buttons")).toEqual({ kind: "auto-research" })
  })

  test("the card menu changes the Auto-research skill without opening the project", async () => {
    const updateEditor = vi.fn((input: unknown) => input)
    renderCard(project({ id: "skill-card", name: "Skill", metadata: null }), {
      "settings.get": () => ({ editor: { autoResearchSkill: "auto-research" } }),
      "settings.updateEditor": updateEditor,
    })
    fireEvent.contextMenu(await screen.findByTestId("project-card-body"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Change Auto-research skill…" }))
    expect(screen.queryByTestId("project-card-menu")).toBeNull()
    const input = await screen.findByTestId<HTMLInputElement>("skill-link-input")
    await waitFor(() => expect(input.value).toBe("auto-research"))
    fireEvent.change(input, { target: { value: "my-research" } })
    fireEvent.click(screen.getByTestId("skill-link-save"))
    await waitFor(() =>
      expect(updateEditor).toHaveBeenCalledWith({ autoResearchSkill: "my-research" }),
    )
    expect(screen.queryByTestId("on-project-route")).toBeNull()
  })

  test("a hidden Tasks button appears in the card menu instead and opens Tasks", async () => {
    renderCard(project({ id: "no-tasks", name: "No tasks", metadata: null }), {
      "settings.get": () => ({
        editor: { projectCardButtons: ["analysis", "latex", "auto-research"] },
      }),
    })
    expect(await screen.findByTestId("project-card-auto-research")).toBeTruthy()
    expect(screen.queryByTestId("project-card-tasks")).toBeNull()

    fireEvent.contextMenu(screen.getByTestId("project-card-body"))
    const menu = screen.getByTestId("project-card-menu")
    expect(within(menu).queryByTestId("project-card-menu-auto-research")).toBeNull()
    const item = within(menu).getByTestId("project-card-menu-tasks")
    expect(item.textContent).toContain("Tasks")
    fireEvent.click(item)
    expect((await screen.findByTestId("on-tasks-route")).textContent).toBe("no-tasks")
  })

  test("the Auto-research menu item is disabled with the Git reason when Git is missing", async () => {
    renderCard(project({ id: "no-git-menu", name: "Plain", metadata: null, defaultBranch: null }), {
      "projects.capabilities": () => ({ git: false }),
    })
    await screen.findByTestId("project-card-tasks")
    fireEvent.contextMenu(screen.getByTestId("project-card-body"))
    const item = await screen.findByTestId("project-card-menu-auto-research")
    await waitFor(() => expect((item as HTMLButtonElement).disabled).toBe(true))
    expect(item.getAttribute("title")).toContain("Initialize Git")
  })
})

const OFFLINE_MACHINE: CardMachine = { machineId: "m1", name: "Lab server", offline: true }

/** A remote card of a disconnected machine (shown from the cached list) writes nothing to its server. */
test("a remote card of an offline machine does not store a default gradient", async () => {
  const calls: unknown[] = []
  renderCardIn(
    project({ id: "p9", name: "Remote", gradient: null }),
    {
      "projects.setGradient": (input) => {
        calls.push(input)
        return null
      },
    },
    (card) => card,
    OFFLINE_MACHINE,
    null,
  )
  await screen.findByTestId("project-card-body")
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(calls).toEqual([])
})

/** The paper folder picker runs on the machine's server (another host), so a remote card's Edit project has none. */
test("Edit project on a remote card has no paper folder picker", async () => {
  renderCardIn(
    project({ id: "p10", name: "Remote" }),
    {
      "paper.get": () => ({
        paper: null,
        workspaceId: null,
        rootRelPath: null,
        autoDetect: true,
      }),
    },
    (card) => card,
    { machineId: "m1", name: "Lab server", offline: false },
    null,
  )
  fireEvent.contextMenu(await screen.findByTestId("project-card-body"))
  fireEvent.click(screen.getByTestId("project-card-menu-edit"))
  await screen.findByTestId("edit-project-paper-folder")
  expect(screen.queryByTestId("edit-project-paper-choose")).toBeNull()
})

/** The buttons are this Mac's setting. A remote card's own server holds that machine's setting and must not change them. */
describe("remote card buttons", () => {
  test("a remote card shows the buttons chosen on this Mac, not the setting stored on its machine", async () => {
    // The card's own calls go to its machine, whose stored setting shows every button.
    renderCardIn(
      project({ id: "remote-buttons", name: "Remote", metadata: null }),
      ALL_CARD_BUTTONS,
      (card) => card,
      { machineId: "m1", name: "Lab server", offline: false },
      new Set<ProjectCardButton>(["tasks"]),
    )
    expect(await screen.findByTestId("project-card-tasks")).toBeTruthy()
    expect(screen.queryByTestId("project-card-analysis")).toBeNull()
    expect(screen.queryByTestId("project-card-latex")).toBeNull()
    expect(screen.queryByTestId("project-card-auto-research")).toBeNull()
    fireEvent.contextMenu(screen.getByTestId("project-card-body"))
    const menu = screen.getByTestId("project-card-menu")
    expect(within(menu).getByTestId("project-card-menu-auto-research")).toBeTruthy()
  })
})

test("project hover shows the stored summary and timestamps only this project's unresolved requests", async () => {
  const since = Date.UTC(2026, 0, 2, 10)
  const request = {
    key: "request",
    projectId: "p1",
    kind: "agent-waiting",
    title: "Test Waiting",
    detail: "permission",
    since,
    triage: null,
  }
  renderCard(project({ id: "p1", name: "Fixture" }), {
    "workflows.status": () => ({ ...IDLE_STATUS, summary: { result: "Analysis is ready." } }),
    "attention.list": () => [
      request,
      { ...request, key: "another-request", title: "Second agent" },
      { ...request, key: "third-request", title: "Third agent" },
      { ...request, key: "fourth-request", title: "Fourth agent", since: since - 60_000 },
      { ...request, key: "elsewhere", projectId: "p2", title: "Other project" },
      { ...request, key: "triaged", triage: { dismissed: true }, title: "Dismissed" },
      { ...request, key: "finished", detail: "turn-complete", title: "Finished" },
    ],
  })
  const card = await screen.findByTestId("project-card")
  fireEvent.pointerEnter(card)
  const summary = await screen.findByTestId("project-hover-summary")
  await within(summary).findByText("Analysis is ready.")
  await within(summary).findByText("Test Waiting")
  expect(summary.querySelector("time")?.dateTime).toBe(new Date(since).toISOString())
  const fourthRequest = within(summary).getByText("Fourth agent").closest("li")
  expect(fourthRequest?.querySelector("time")?.dateTime).toBe(
    new Date(since - 60_000).toISOString(),
  )
  expect(summary.textContent).not.toMatch(/Other project|Dismissed|Finished/)
  fireEvent.keyDown(window, { key: "Escape" })
  expect(screen.queryByRole("tooltip")).toBeNull()
})

test("Artefacts thumbnail is disabled while checking and reports failed reads", async () => {
  const read = vi.fn(() => Promise.reject(new Error("Read failed")))
  renderCard(project({ id: "missing", name: "Missing" }), { "projects.artefactTiles": read })
  fireEvent.contextMenu(await screen.findByTestId("project-card"))
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByTestId("project-card-menu-thumbnail"))
  const button = screen.getByRole("button", { name: "Artefacts" }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not read project artefacts",
  )
  expect(button.disabled).toBe(true)
  expect((screen.getByRole("checkbox", { name: "ASCII mode" }) as HTMLInputElement).disabled).toBe(
    true,
  )
})

test("Set thumbnail is disabled for an offline project", async () => {
  renderCardIn(
    project({ id: "offline", name: "Offline" }),
    {},
    (card) => card,
    OFFLINE_MACHINE,
    null,
  )
  fireEvent.contextMenu(await screen.findByTestId("project-card"))
  expect((screen.getByTestId("project-card-menu-thumbnail") as HTMLButtonElement).disabled).toBe(
    true,
  )
})
