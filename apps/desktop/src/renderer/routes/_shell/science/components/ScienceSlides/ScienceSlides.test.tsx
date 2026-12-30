import { QueryClient } from "@tanstack/react-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { observable } from "@trpc/server/observable"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient } from "../../../../../test/fakeTrpcClient"
import { ScienceSlides } from "./index"

/** Fake tRPC folders and deck stream. Real Quarto is covered by the desktop test. */
test("Slides switches folders, filters nested files and stops preview on reset and exit", async () => {
  const stop = vi.fn()
  const pick = vi.fn(() => "/project/talks")
  let folder = "slides"
  const client = createFakeTrpcClient({
    "projects.list": () => [{ id: "p", name: "Research", repoPath: "/project" }],
    "system.pickDirectory": pick,
    "science.slides.setSlidesFolder": (input) => {
      folder = (input as { dir: string | null }).dir === null ? "slides" : "talks"
    },
    "science.slides.listFiles": () => ({
      exists: true,
      overridden: folder !== "slides",
      slidesFolder: folder,
      files: [
        { name: folder, kind: "deck", relPath: `${folder}/2026/${folder}/slides.qmd` },
        { name: "notes.pdf", kind: "pdf", relPath: `${folder}/notes.pdf` },
      ],
    }),
    "science.slides.preview": () =>
      observable((observer) => {
        observer.next({ url: "http://127.0.0.1:4400/" })
        return stop
      }),
  })
  const { unmount } = render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <ScienceSlides />
    </AppProviders>,
  )
  fireEvent.click(await screen.findByText("Change…"))
  await screen.findByText("Reset to default")
  expect(pick).toHaveBeenCalledWith({ defaultPath: "/project" })
  fireEvent.change(screen.getByPlaceholderText("Search slides"), { target: { value: "2026" } })
  expect(screen.getAllByTestId("slides-file")).toHaveLength(1)
  fireEvent.click(screen.getByTitle("talks/2026/talks/slides.qmd"))
  await screen.findByTitle("Slides preview")
  fireEvent.click(screen.getByText("Reset to default"))
  fireEvent.click(await screen.findByTitle("slides/2026/slides/slides.qmd"))
  await screen.findByTitle("Slides preview")
  expect(stop).toHaveBeenCalledTimes(1)
  unmount()
  expect(stop).toHaveBeenCalledTimes(2)
})

/** Fake the iframe messages and tRPC stream, keeping real router navigation. */
test("Slides protects unsaved edits until the active frame confirms they were cleared", async () => {
  let disconnect: () => void = () => {
    throw Error("Missing preview subscription")
  }
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined)
  const stop = vi.fn()
  const client = createFakeTrpcClient({
    "projects.list": () => [
      { id: "a", name: "Alpha" },
      { id: "b", name: "Beta" },
    ],
    "science.slides.listFiles": () => ({
      slidesFolder: "talks",
      overridden: true,
      files: ["One", "Two"].map((name) => ({
        name,
        kind: "deck",
        relPath: `talks/${name}/slides.qmd`,
      })),
    }),
    "science.slides.preview": () =>
      observable((observer) => {
        observer.next({ url: "http://127.0.0.1:4400/" })
        disconnect = () => observer.error(new Error("Preview stopped"))
        return stop
      }),
  })
  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: ScienceSlides }),
      createRoute({
        getParentRoute: () => root,
        path: "/other",
        component: () => <p>Other page</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  )
  fireEvent.click(await screen.findByText("One"))
  const frame = await screen.findByTitle<HTMLIFrameElement>("Slides preview")
  const origin = new URL(frame.src).origin
  const send = (source: Window | null, origin: string, dirty: boolean) =>
    fireEvent(
      window,
      new MessageEvent("message", { source, origin, data: { type: "slides-dirty", dirty } }),
    )
  send(frame.contentWindow, origin, true)
  expect(screen.getByRole("alert").textContent).toContain("Apply or discard")
  send(window, origin, false)
  send(frame.contentWindow, "http://127.0.0.1:4401", false)
  for (const label of ["Two", "New deck", "Change…", "Reset to default"]) {
    expect(screen.getByText(label).closest("button")?.disabled).toBe(true)
  }
  fireEvent.click(screen.getByRole("combobox"))
  const option = screen.queryByRole("option", { name: "Beta" })
  if (option) fireEvent.click(option)
  await act(async () => {
    router.history.push("/other")
  })
  expect(router.history.location.pathname).toBe("/")
  expect(stop).not.toHaveBeenCalled()
  act(() => disconnect())
  await screen.findByText("Preview stopped")
  expect(screen.getByTitle("Slides preview")).toBe(frame)
  send(frame.contentWindow, origin, false)
  expect(screen.queryByText(/Apply or discard/)).toBeNull()
  await act(async () => {
    router.history.push("/other")
  })
  await screen.findByText("Other page")
  expect(stop).toHaveBeenCalledOnce()
})
