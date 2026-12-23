import { QueryClient } from "@tanstack/react-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router"
import { useState } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { fireEvent, render, screen } from "../../test/render"
import { useGlobalShortcuts } from "./-globalShortcuts"
import type { CentralPanelController } from "./projects/components/CentralPanel"
import { ProjectPalette } from "./projects/components/ProjectPalette"

/**
 * Which palette ⌘P and ⇧⌘P open. The root route mirrors `_shell.tsx` (the global
 * shortcut hook plus a stand-in for the lazy global palette) and the project route
 * mounts the real project palette, as `-ProjectWorkspace.tsx` does once the project
 * is ready. "/" is a Dashboard stand-in.
 */
function renderShell(initialPath: string) {
  const client = createFakeTrpcClient({
    "files.read": () => ({ status: "text", exists: true, content: "# Research\n" }),
    "files.tree": () => [],
    "workspaces.changes": () => [],
    "science.skills.list": () => ({ skills: [], roots: [] }),
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({
    component: function ShellStandIn() {
      const [paletteOpen, setPaletteOpen] = useState(false)
      const location = useLocation()
      useGlobalShortcuts(location.pathname, location.search, () => setPaletteOpen(true))
      return (
        <>
          <Outlet />
          {paletteOpen ? <div data-testid="global-palette" /> : null}
        </>
      )
    },
  })
  const dashboardRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-testid="dashboard" />,
  })
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$projectId",
    component: () => (
      <>
        <div data-testid="project-palette-ready" />
        <ProjectPalette
          controller={
            {
              openAgentChooser: vi.fn(),
              openTerminal: vi.fn(),
              openFile: vi.fn(),
            } as unknown as CentralPanelController
          }
          workspaceId="ws-1"
          pinnedPanels={[]}
          filesPanelOpen={false}
          onSelectPanel={() => {}}
        />
      </>
    ),
  })
  const attentionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/attention",
    component: () => <div data-testid="attention" />,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([dashboardRoute, projectRoute, attentionRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      {/* biome-ignore lint/suspicious/noExplicitAny: test router type plumbing. */}
      <RouterProvider router={router as any} />
    </AppProviders>,
  )
  return router
}

function projectPaletteOpen(): boolean {
  return screen.queryByRole("dialog", { name: "Project command palette" }) !== null
}

beforeEach(() => {
  window.localStorage.clear()
})

describe("palette shortcuts", () => {
  test("⌘P in a project opens the project palette, not the global one", async () => {
    renderShell("/projects/p1")
    await screen.findByTestId("project-palette-ready")
    fireEvent.keyDown(window, { key: "p", metaKey: true })
    expect(projectPaletteOpen()).toBe(true)
    expect(screen.queryByTestId("global-palette")).toBeNull()
  })

  test("⌘P in a terminal inside a project still opens the project palette", async () => {
    renderShell("/projects/p1")
    await screen.findByTestId("project-palette-ready")
    const terminal = document.createElement("div")
    terminal.className = "xterm"
    const input = document.createElement("textarea")
    terminal.appendChild(input)
    document.body.appendChild(terminal)
    // xterm and CodeMirror may stop propagation of keys they handle.
    input.addEventListener("keydown", (event) => event.stopPropagation())
    input.focus()
    fireEvent.keyDown(input, { key: "p", metaKey: true })
    terminal.remove()
    expect(projectPaletteOpen()).toBe(true)
    expect(screen.queryByTestId("global-palette")).toBeNull()
  })

  test("⇧⌘P in a project opens the global palette, not the project one", async () => {
    renderShell("/projects/p1")
    await screen.findByTestId("project-palette-ready")
    fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true })
    expect(screen.getByTestId("global-palette")).toBeTruthy()
    expect(projectPaletteOpen()).toBe(false)
  })

  test("⌘P on the Dashboard opens the global palette", async () => {
    renderShell("/")
    await screen.findByTestId("dashboard")
    fireEvent.keyDown(window, { key: "p", metaKey: true })
    expect(screen.getByTestId("global-palette")).toBeTruthy()
  })

  test("⇧⌘P on the Dashboard opens the global palette", async () => {
    renderShell("/")
    await screen.findByTestId("dashboard")
    fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true })
    expect(screen.getByTestId("global-palette")).toBeTruthy()
  })
})

describe("go-to-dashboard shortcut (⌘Escape)", () => {
  /** Mount `element` inside the project page and focus it. */
  function focusInProject(element: HTMLElement): HTMLElement {
    element.dataset.dashboardShortcutTest = "true"
    document.body.appendChild(element)
    element.focus()
    return element
  }

  afterEach(() => {
    for (const node of document.querySelectorAll("[data-dashboard-shortcut-test]")) node.remove()
  })

  test("⌘Escape with nothing focused opens the Dashboard", async () => {
    renderShell("/projects/p1")
    await screen.findByTestId("project-palette-ready")
    fireEvent.keyDown(document.body, { key: "Escape", metaKey: true })
    expect(await screen.findByTestId("dashboard")).toBeTruthy()
  })

  test("⌘Escape is left alone while focus is in a CodeMirror editor", async () => {
    renderShell("/projects/p1")
    await screen.findByTestId("project-palette-ready")
    const editor = document.createElement("div")
    editor.className = "cm-editor"
    const content = document.createElement("div")
    content.setAttribute("contenteditable", "true")
    content.tabIndex = 0
    editor.appendChild(content)
    focusInProject(editor)
    content.focus()
    const notPrevented = fireEvent.keyDown(content, { key: "Escape", metaKey: true })
    expect(notPrevented).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId("dashboard")).toBeNull()
  })

  test("⌘Escape is left alone while a dialog is open", async () => {
    renderShell("/projects/p1")
    await screen.findByTestId("project-palette-ready")
    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    focusInProject(dialog)
    fireEvent.keyDown(document.body, { key: "Escape", metaKey: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId("dashboard")).toBeNull()
  })
})

test("Decisions opens on Tab, advances with the current shortcut and restores the previous page", async () => {
  const router = renderShell("/projects/p1?file=test")
  await screen.findByTestId("project-palette-ready")
  const next = vi.fn()
  window.addEventListener("next-decision", next)
  fireEvent.keyDown(document.body, { key: "Tab" })
  await screen.findByTestId("attention")
  expect(router.state.location.search).toEqual({ decisions: true })
  fireEvent.keyDown(document.body, { key: "Tab" })
  expect(next).toHaveBeenCalledTimes(1)
  localStorage.setItem("pi-lab.shortcuts", JSON.stringify({ "next-decision": "n" }))
  fireEvent.keyDown(document.body, { key: "Tab" })
  expect(next).toHaveBeenCalledTimes(1)
  fireEvent.keyDown(document.body, { key: "n" })
  expect(next).toHaveBeenCalledTimes(2)
  window.removeEventListener("next-decision", next)
  fireEvent.keyDown(document.body, { key: "Tab", shiftKey: true })
  await screen.findByTestId("project-palette-ready")
  expect(router.state.location.href).toBe("/projects/p1?file=test")
})

test("Decisions leaves Tab to controls and overlays", async () => {
  renderShell("/")
  const dashboard = await screen.findByTestId("dashboard")
  const input = document.createElement("input")
  dashboard.append(input)
  expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true)
  dashboard.setAttribute("role", "dialog")
  expect(fireEvent.keyDown(document.body, { key: "Tab" })).toBe(true)
})
