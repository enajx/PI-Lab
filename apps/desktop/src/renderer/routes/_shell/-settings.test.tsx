import { QueryClient } from "@tanstack/react-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { describe, expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { SettingsView } from "./settings/-SettingsView"

describe("SettingsView", () => {
  test("keeps Caffeine clickable in the draggable Settings header", async () => {
    const client = createFakeTrpcClient({
      "caffeine.status": () => ({ mode: "on", scope: "system-only", held: true }),
      "settings.get": () => ({ confirmOnQuit: true }),
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const rootRoute = createRootRoute({ component: SettingsView })
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    })

    render(
      <AppProviders client={client} queryClient={queryClient}>
        {/* biome-ignore lint/suspicious/noExplicitAny: test router type plumbing. */}
        <RouterProvider router={router as any} />
      </AppProviders>,
    )

    const control = await screen.findByTestId("caffeine-control")
    const header = control.closest("header")
    expect(header?.classList.contains("app-drag")).toBe(true)
    expect(control.classList.contains("app-no-drag")).toBe(true)
    expect(screen.getByTestId("settings-back").textContent).toContain("Back")
    expect(header?.className).toContain("pl-24")
  })

  test("groups the sections by what they change, and an old Remote experiments link opens Analysis", async () => {
    const client = createFakeTrpcClient({
      "caffeine.status": () => ({ mode: "off", scope: "system-only", held: false }),
      "settings.get": () => ({ editor: {} }),
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const rootRoute = createRootRoute({ component: SettingsView })
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/?section=experiments"] }),
    })
    render(
      <AppProviders client={client} queryClient={queryClient}>
        {/* biome-ignore lint/suspicious/noExplicitAny: test router type plumbing. */}
        <RouterProvider router={router as any} />
      </AppProviders>,
    )

    const nav = await screen.findByRole("navigation", { name: "Settings sections" })
    const groups = within(nav)
      .getAllByRole("group")
      .map((group) => [
        group.getAttribute("aria-label"),
        within(group)
          .getAllByRole("button")
          .map((button) => button.textContent),
      ])
    expect(groups).toEqual([
      [
        "App",
        [
          "General",
          "Appearance",
          "Sections",
          "Notifications",
          "Shortcuts",
          "Dictation",
          "Machines",
          "Caffeine",
        ],
      ],
      [
        "Writing & papers",
        ["Editor", "Quick Editor", "Notes", "LaTeX", "Document tools", "Library"],
      ],
      [
        "Projects",
        ["Dashboard", "Project view", "Project template", "Tasks", "Review", "Analysis"],
      ],
      ["Agents", ["Agents & worktrees", "Terminal", "Triggers"]],
      ["Advanced", ["Experimental"]],
    ])
    expect(within(nav).getByRole("button", { name: "Analysis" }).dataset.active).toBe("true")
    expect(screen.getByTestId("settings-section-experiments").textContent).toContain("Analysis")

    // The old words still find it.
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "experiments" } })
    expect(
      within(nav)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toContain("Analysis")
  })

  test("the Dashboard navigation entry opens the project card buttons list", async () => {
    const client = createFakeTrpcClient({
      "caffeine.status": () => ({ mode: "off", scope: "system-only", held: false }),
      "settings.get": () => ({ editor: {} }),
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const rootRoute = createRootRoute({ component: SettingsView })
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    })

    render(
      <AppProviders client={client} queryClient={queryClient}>
        {/* biome-ignore lint/suspicious/noExplicitAny: test router type plumbing. */}
        <RouterProvider router={router as any} />
      </AppProviders>,
    )

    fireEvent.click(await screen.findByTestId("settings-nav-dashboard"))
    expect(await screen.findByTestId("settings-section-dashboard")).toBeTruthy()
    expect(screen.getByTestId("settings-card-button-auto-research")).toBeTruthy()
  })

  test("opens the Editor typography location from a deep link", async () => {
    const client = createFakeTrpcClient({
      "caffeine.status": () => ({ mode: "off", scope: "system-only", held: false }),
      "system.fonts": () => ({ families: ["Menlo"], error: null }),
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const rootRoute = createRootRoute({ component: SettingsView })
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({
        initialEntries: ["/?section=editor&advanced=editor-typography"],
      }),
    })

    render(
      <AppProviders client={client} queryClient={queryClient}>
        {/* biome-ignore lint/suspicious/noExplicitAny: test router type plumbing. */}
        <RouterProvider router={router as any} />
      </AppProviders>,
    )

    expect(await screen.findByTestId("settings-section-editor")).toBeTruthy()
    expect(screen.getByTestId("editor-typography")).toBeTruthy()
    expect(screen.getByTestId("settings-nav-editor").getAttribute("data-active")).toBe("true")
  })

  test("shows a return error when the editor file was removed while Settings was open", async () => {
    const client = createFakeTrpcClient({
      "caffeine.status": () => ({ mode: "off", scope: "system-only", held: false }),
      "settings.get": () => ({ confirmOnQuit: true }),
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const rootRoute = createRootRoute({ component: SettingsView })
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({
        initialEntries: ["/?section=quick-editor&returnTarget=missing"],
      }),
    })
    vi.stubGlobal("piLab", {
      quickEdit: { resolveRoute: vi.fn().mockRejectedValue(new Error("File missing")) },
    })
    try {
      render(
        <AppProviders client={client} queryClient={queryClient}>
          {/* biome-ignore lint/suspicious/noExplicitAny: test router type plumbing. */}
          <RouterProvider router={router as any} />
        </AppProviders>,
      )

      fireEvent.click(await screen.findByTestId("settings-back"))
      expect((await screen.findByRole("alert")).textContent).toContain(
        "Could not return to the editor",
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

test("Settings restores search and focus for one minute and honors explicit sections", async ({
  onTestFinished,
}) => {
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {})
  onTestFinished(() => scroll.mockRestore())
  const client = createFakeTrpcClient({
    "caffeine.status": () => ({ mode: "off", scope: "system-only", held: false }),
    "settings.get": () => ({ editor: {} }),
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => <p>Home</p> }),
      createRoute({ getParentRoute: () => root, path: "/settings", component: SettingsView }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
  })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      {/* biome-ignore lint/suspicious/noExplicitAny: test router type plumbing. */}
      <RouterProvider router={router as any} />
    </AppProviders>,
  )
  fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "Dashboard" } })
  fireEvent.click(screen.getByTestId("settings-nav-dashboard"))
  const control = await screen.findByTestId("settings-card-button-auto-research")
  control.focus()
  const back = async (): Promise<void> => {
    fireEvent.click(screen.getByTestId("settings-back"))
    await screen.findByText("Home")
  }
  const open = async (href: string): Promise<void> => {
    await act(async () => router.navigate({ href }))
  }
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000)
  try {
    await back()
    clock.mockReturnValue(159_999)
    await open("/settings")
    expect(screen.getByTestId("settings-nav-dashboard").getAttribute("aria-current")).toBe("page")
    expect(screen.getByDisplayValue("Dashboard")).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByTestId("settings-card-button-auto-research"))
    await back()
    await open("/settings?section=notifications")
    expect(screen.getByTestId("settings-nav-notifications").getAttribute("aria-current")).toBe(
      "page",
    )
    await back()
    clock.mockReturnValue(219_999)
    await open("/settings")
    expect(screen.getByTestId("settings-nav-general").getAttribute("aria-current")).toBe("page")
  } finally {
    clock.mockRestore()
  }
})
