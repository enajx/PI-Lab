import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { setInterfaceLanguage } from "../../../../../i18n/language"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../../test/fakeTrpcClient"
import { ScienceLibrary } from "./ScienceLibrary"

/**
 * Component test for the Library science tab. The tab renders
 * plain DOM + the hand-authored UI primitives, so jsdom suffices; we assert structure
 * only — the source chooser (disconnected) vs. the collections browser (connected).
 * Item/navigation detail lives in the LibraryBrowser test.
 */
function renderLibrary(handlers: FakeHandlers, initialFile?: { itemId: string; title: string }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient(handlers)
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <ScienceLibrary initialFile={initialFile} />
    </AppProviders>,
  )
}

function collection(key: string, name: string, itemCount = 0, subcollectionCount = 0) {
  return { key, name, itemCount, subcollectionCount }
}

describe("ScienceLibrary", () => {
  afterEach(() => {
    setInterfaceLanguage("en")
    window.localStorage.clear()
  })

  test("shows the source choice in the selected interface language", async () => {
    setInterfaceLanguage("es")
    renderLibrary({
      "science.library.getStatus": () => ({ connected: false }),
      "science.library.detectLocal": () => ({ reachable: true }),
    })
    expect(await screen.findByText("Elige una fuente para la biblioteca")).toBeTruthy()
    expect(screen.getByText("Explora tu biblioteca Zotero o una carpeta de PDF")).toBeTruthy()
  })

  test("shows the source chooser (three sources) when not connected", async () => {
    renderLibrary({
      "science.library.getStatus": () => ({ connected: false }),
      "science.library.detectLocal": () => ({ reachable: true }),
    })
    await waitFor(() => {
      expect(screen.getByTestId("library-source-chooser")).toBeTruthy()
    })
    expect(screen.getByTestId("zotero-chooser-local")).toBeTruthy()
    expect(screen.getByTestId("zotero-chooser-web")).toBeTruthy()
    expect(screen.getByTestId("library-source-folder")).toBeTruthy()
    // No browser while disconnected.
    expect(screen.queryByTestId("library-breadcrumb")).toBeNull()
  })

  test("renders the collections browser + a disconnect affordance when connected", async () => {
    renderLibrary({
      "science.library.getStatus": () => ({
        connected: true,
        kind: "zotero",
        mode: "web",
        libraryType: "user",
        libraryId: "1",
        canWrite: false,
      }),
      "science.library.listCollections": () => ({
        ok: true,
        collections: [collection("C1", "Methods", 3), collection("C2", "Results")],
      }),
    })

    await waitFor(() => {
      expect(screen.getAllByTestId("library-collection")).toHaveLength(2)
    })
    expect(screen.getByTestId("library-breadcrumb")).toBeTruthy()
    expect(screen.getByTestId("library-disconnect").textContent).toBe("Unlink Zotero")
    expect(screen.queryByTestId("library-source-chooser")).toBeNull()
    // Default view = collections (+ an "All items" entry), not a flat item list.
    expect(screen.getByTestId("library-all-items")).toBeTruthy()
    expect(screen.queryByTestId("library-item")).toBeNull()
  })

  test("labels the breadcrumb root with the folder name for a folder source", async () => {
    renderLibrary({
      "science.library.getStatus": () => ({
        connected: true,
        kind: "folder",
        folderPath: "/papers/neuro",
        canWrite: false,
      }),
      "science.library.listCollections": () => ({ ok: true, collections: [] }),
    })
    await waitFor(() => {
      expect(screen.getByTestId("library-crumb-root").textContent).toBe("neuro")
    })
  })

  test("shows the collections-empty hint when the library has no collections", async () => {
    renderLibrary({
      "science.library.getStatus": () => ({
        connected: true,
        kind: "zotero",
        mode: "web",
        libraryType: "user",
        libraryId: "1",
      }),
      "science.library.listCollections": () => ({ ok: true, collections: [] }),
    })
    await waitFor(() => {
      expect(screen.getByTestId("library-collections-empty")).toBeTruthy()
    })
    // "All items" remains available even with no collections.
    expect(screen.getByTestId("library-all-items")).toBeTruthy()
  })

  test("surfaces a collections error", async () => {
    renderLibrary({
      "science.library.getStatus": () => ({
        connected: true,
        kind: "zotero",
        mode: "web",
        libraryType: "user",
        libraryId: "1",
      }),
      "science.library.listCollections": () => ({
        ok: false,
        reason: "error",
        message: "Zotero API 500",
      }),
    })
    await waitFor(() => {
      expect(screen.getByTestId("library-error").textContent).toContain("500")
    })
  })

  /** A connected folder library whose "All items" lists two Markdown notes. */
  const viewerItems = [
    { id: "notes.md", title: "Notes", authors: [] },
    { id: "other.md", title: "Other", authors: [] },
  ]
  const viewerHandlers: FakeHandlers = {
    "science.library.getStatus": () => ({
      connected: true,
      kind: "folder",
      folderPath: "/papers/neuro",
      canWrite: false,
    }),
    "science.library.listCollections": () => ({ ok: true, collections: [] }),
    "science.library.listItems": () => ({ ok: true, items: viewerItems }),
    "science.library.resolveFile": (input) => ({
      ok: true,
      path: `/papers/neuro/${(input as { itemId: string }).itemId}`,
      kind: "markdown",
      size: 100,
      limitBytes: 20 * 1024 * 1024,
    }),
    "science.library.readText": (input) => `# Heading of ${(input as { path: string }).path}`,
  }

  test("a failed disconnect reports the error and leaves the library connected", async () => {
    renderLibrary({
      ...viewerHandlers,
      "science.library.disconnect": () => {
        throw new Error("Disconnect failed")
      },
    })
    fireEvent.click(await screen.findByTestId("library-disconnect"))
    expect((await screen.findByRole("alert")).textContent).toContain("Disconnect failed")
    expect(screen.getByTestId("library-disconnect")).toBeTruthy()
  })

  test("only the active viewer tab keeps its file load error visible", async () => {
    renderLibrary({
      ...viewerHandlers,
      "science.library.readText": (input) => {
        if ((input as { path: string }).path.endsWith("notes.md")) throw new Error("File missing")
        return "# Other document"
      },
    })
    fireEvent.click(await screen.findByTestId("library-all-items"))
    const items = await screen.findAllByTestId("library-item")
    fireEvent.click(items[0] as Element)
    const alert = await screen.findByRole("alert")
    expect(alert.textContent).toContain("File missing")
    expect(alert.querySelector("button")).toBeNull()
    fireEvent.click(items[1] as Element)
    expect(await screen.findByText("Other document")).toBeTruthy()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("stays centered until a file opens; then shows the viewer tab on the right", async () => {
    renderLibrary(viewerHandlers)
    fireEvent.click(await screen.findByTestId("library-all-items"))
    expect(screen.queryByTestId("library-viewer")).toBeNull()
    expect(screen.getByTestId("library-list-pane").getAttribute("data-split")).toBeNull()

    fireEvent.click((await screen.findAllByTestId("library-item"))[0] as Element)
    expect(await screen.findByText("Heading of /papers/neuro/notes.md")).toBeTruthy()
    expect(screen.getByTestId("library-list-pane").getAttribute("data-split")).toBe("true")
    // The browser kept its place (All items), it was not remounted.
    expect(screen.getByTestId("library-breadcrumb").textContent).toContain("All items")

    // A second file opens a second tab; opening the first again switches back to it.
    fireEvent.click(screen.getAllByTestId("library-item")[1] as Element)
    expect(await screen.findByText("Heading of /papers/neuro/other.md")).toBeTruthy()
    expect(screen.getAllByTestId("library-item")[1]?.getAttribute("data-selected")).toBe("true")
    fireEvent.click(
      screen.getAllByTestId("library-viewer-tab")[0]?.querySelector('[role="tab"]') as Element,
    )
    expect(await screen.findByText("Heading of /papers/neuro/notes.md")).toBeTruthy()
    expect(screen.getAllByTestId("library-item")[0]?.getAttribute("data-selected")).toBe("true")
    expect(screen.getAllByTestId("library-viewer-tab")).toHaveLength(2)

    // Closing every tab returns to the centered layout.
    for (const close of screen.getAllByTestId("library-viewer-tab-close")) fireEvent.click(close)
    await waitFor(() => expect(screen.queryByTestId("library-viewer")).toBeNull())
    expect(screen.getByTestId("library-list-pane").getAttribute("data-split")).toBeNull()
  })

  test("the keyboard can move off the active file and Enter opens the selected paper", async () => {
    let items = viewerItems
    renderLibrary({
      ...viewerHandlers,
      "science.library.listItems": () => ({ ok: true, items }),
    })
    fireEvent.click(await screen.findByTestId("library-all-items"))
    const [first, second] = await screen.findAllByTestId("library-item")
    fireEvent.click(first as Element)
    expect(await screen.findByText("Heading of /papers/neuro/notes.md")).toBeTruthy()

    fireEvent.keyDown(window, { key: "ArrowDown" })
    expect(second?.getAttribute("data-selected")).toBe("true")
    expect(screen.getAllByTestId("library-viewer-tab")).toHaveLength(1)
    items = [{ id: "extra.md", title: "Extra", authors: [] }, ...viewerItems]
    fireEvent.click(screen.getByTestId("library-refresh"))
    expect(await screen.findByText("Extra")).toBeTruthy()
    expect(second?.getAttribute("data-selected")).toBe("true")
    fireEvent.keyDown(window, { key: "Enter" })
    expect(await screen.findByText("Heading of /papers/neuro/other.md")).toBeTruthy()

    fireEvent.keyDown(window, { key: "ArrowUp" })
    expect(first?.getAttribute("data-selected")).toBe("true")
    fireEvent.click(second as Element)
    await waitFor(() => expect(second?.getAttribute("data-selected")).toBe("true"))
  })

  test("opening a Zotero web page from a file keeps the selected paper", async () => {
    renderLibrary({
      ...viewerHandlers,
      "science.library.getStatus": () => ({ connected: true, kind: "zotero", mode: "web" }),
      "science.library.listItems": () => ({
        ok: true,
        items: [
          viewerItems[0],
          { id: "web", title: "Web", authors: [], url: "https://example.org" },
        ],
      }),
      "science.library.resolveFile": (input) =>
        (input as { itemId: string }).itemId === "web"
          ? { ok: false, reason: "no-local-file" }
          : viewerHandlers["science.library.resolveFile"]?.(input),
    })
    fireEvent.click(await screen.findByTestId("library-all-items"))
    const [first, second] = await screen.findAllByTestId("library-item")
    fireEvent.click(first as Element)
    expect(await screen.findByText("Heading of /papers/neuro/notes.md")).toBeTruthy()
    fireEvent.keyDown(window, { key: "ArrowDown" })
    fireEvent.keyDown(window, { key: "Enter" })
    expect(await screen.findByTestId("library-viewer-url")).toBeTruthy()
    expect(second?.getAttribute("data-selected")).toBe("true")
  })

  test("an older server never receives a saved project attachment ID", async () => {
    const resolve = vi.fn(viewerHandlers["science.library.resolveFile"])
    renderLibrary(
      {
        ...viewerHandlers,
        "server.hello": () => ({ capabilities: ["project-zotero"] }),
        "science.library.getStatus": () => ({ connected: true, kind: "zotero", mode: "local" }),
        "science.library.resolveFile": resolve,
      },
      { itemId: "project:p:C100:SECOND", title: "Field notes" },
    )
    expect(
      await screen.findByText("Update the PI Lab server to open project attachments."),
    ).toBeTruthy()
    expect(resolve).not.toHaveBeenCalled()
  })

  test("opening a project attachment activates the exact viewer tab without duplicating it", async () => {
    const handlers = {
      ...viewerHandlers,
      "server.hello": () => ({ capabilities: ["project-zotero-viewer"] }),
      "science.library.getStatus": () => ({ connected: true, kind: "zotero", mode: "local" }),
    }
    const item = { itemId: "project:p:C100:SECOND", title: "Field notes" }
    const first = renderLibrary(handlers, item)
    expect(await screen.findByText("Heading of /papers/neuro/project:p:C100:SECOND")).toBeTruthy()
    first.unmount()
    renderLibrary(handlers, item)
    expect(await screen.findByRole("tab", { name: "Field notes", selected: true })).toBeTruthy()
    expect(screen.getAllByTestId("library-viewer-tab")).toHaveLength(1)
    fireEvent.click(screen.getByTestId("library-viewer-tab-close"))
    expect(screen.queryByTestId("library-viewer")).toBeNull()
  })

  test("open tabs come back after the Library is opened again", async () => {
    const first = renderLibrary(viewerHandlers)
    fireEvent.click(await screen.findByTestId("library-all-items"))
    fireEvent.click((await screen.findAllByTestId("library-item"))[0] as Element)
    expect(await screen.findByText("Heading of /papers/neuro/notes.md")).toBeTruthy()
    first.unmount()

    renderLibrary(viewerHandlers)
    expect(await screen.findByText("Heading of /papers/neuro/notes.md")).toBeTruthy()
    expect(screen.getAllByTestId("library-viewer-tab")).toHaveLength(1)
  })

  test("a tab stays loaded after switching away and back", async () => {
    renderLibrary(viewerHandlers)
    fireEvent.click(await screen.findByTestId("library-all-items"))
    fireEvent.click((await screen.findAllByTestId("library-item"))[0] as Element)
    expect(await screen.findByText("Heading of /papers/neuro/notes.md")).toBeTruthy()
    fireEvent.click(screen.getAllByTestId("library-item")[1] as Element)
    expect(await screen.findByText("Heading of /papers/neuro/other.md")).toBeTruthy()
    // The first tab's content is still in the page (hidden), not read again.
    expect(screen.getByText("Heading of /papers/neuro/notes.md")).toBeTruthy()
  })

  test("a file over the limit shows its size and loads on Load anyway", async () => {
    const reads: unknown[] = []
    renderLibrary({
      ...viewerHandlers,
      "science.library.resolveFile": () => ({
        ok: true,
        path: "/papers/neuro/notes.md",
        kind: "markdown",
        size: 30 * 1024 * 1024,
        limitBytes: 20 * 1024 * 1024,
      }),
      "science.library.readText": (input) => {
        reads.push(input)
        return "# Big notes"
      },
    })
    fireEvent.click(await screen.findByTestId("library-all-items"))
    fireEvent.click((await screen.findAllByTestId("library-item"))[0] as Element)
    expect((await screen.findByTestId("library-viewer-large")).textContent).toContain(
      "This file is 30.0 MB, over the viewer's 20.0 MB limit.",
    )
    expect(reads).toEqual([])
    fireEvent.click(screen.getByTestId("library-viewer-load-anyway"))
    expect(await screen.findByText("Big notes")).toBeTruthy()
    expect(reads).toEqual([{ path: "/papers/neuro/notes.md", allowLarge: true }])
  })
})
