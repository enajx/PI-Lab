import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, test, vi } from "vitest"
import { setCurrentProject } from "../../../../../../../preferences/preferences"
import { AppProviders } from "../../../../../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../../../../test/fakeTrpcClient"
import type { ViewerTab } from "../../libraryTabs"
import { LibraryBrowser } from "./LibraryBrowser"

const navigate = vi.hoisted(() => vi.fn())
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}))

/**
 * Component test for the source-agnostic collections browser:
 * collections-first rendering, the folder "Open" action, the truncation banner, and the
 * keyboard cursor (↓/↑ move, ⌘→ enters, ⌘←/⌘↑ go back, ⌘↓ no-ops).
 */
function collection(key: string, name: string, itemCount = 0) {
  return { key, name, itemCount, subcollectionCount: 0 }
}
function paper(id: string, title: string, url?: string) {
  return { id, title, authors: [] as string[], itemType: "PDF", ...(url ? { url } : {}) }
}

function renderBrowser(
  props: { kind: "zotero" | "folder"; canWrite: boolean; rootLabel: string },
  handlers: FakeHandlers,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const client = createFakeTrpcClient(handlers)
  const onOpenTab = vi.fn((_tab: ViewerTab) => undefined)
  render(
    <AppProviders client={client} queryClient={queryClient}>
      <LibraryBrowser {...props} onOpenTab={onOpenTab} />
    </AppProviders>,
  )
  return { onOpenTab }
}

/** A `resolveFile` fake that finds every item's local PDF. */
const resolvesToPdf = {
  "science.library.resolveFile": () => ({ ok: true, path: "/x.pdf", kind: "pdf" }),
}

/** Press keys on `window`, one keydown each (typing goes to the library, not a field). */
function press(...keys: string[]) {
  for (const key of keys) fireEvent.keyDown(window, { key })
}

/** Two top-level collections at root; C1 (Methods) has one sub-collection (C1a) plus items. */
const browseHandlers: FakeHandlers = {
  "science.library.listCollections": (input) => {
    const parentKey = (input as { parentKey?: string } | undefined)?.parentKey
    if (parentKey === "C1") return { ok: true, collections: [collection("C1a", "Sub-methods")] }
    if (parentKey) return { ok: true, collections: [] }
    return { ok: true, collections: [collection("C1", "Methods", 2), collection("C2", "Results")] }
  },
  "science.library.listItems": (input) => {
    const key = (input as { collectionKey?: string } | undefined)?.collectionKey
    if (key === "C1") return { ok: true, items: [paper("a/p1.pdf", "P1"), paper("a/p2.pdf", "P2")] }
    return { ok: true, items: [paper("top.pdf", "Top")] }
  },
}

describe("LibraryBrowser", () => {
  test("shows a Zotero error and recovers on manual Refresh", async () => {
    let available = false
    const listCollections = vi.fn((_input: unknown) =>
      available
        ? { ok: true, collections: [collection("C1", "Recovered")] }
        : { ok: false, reason: "error", message: "Zotero is unavailable" },
    )
    renderBrowser(
      { kind: "zotero", canWrite: false, rootLabel: "Zotero library" },
      { "science.library.listCollections": listCollections },
    )
    await waitFor(() => expect(screen.getByText("Zotero is unavailable")).toBeTruthy())
    expect(listCollections).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
    expect(screen.queryByTestId("library-error")).toBeNull()
    fireEvent.click(screen.getByTestId("library-refresh"))
    expect((await screen.findByRole("alert")).textContent).toContain("Zotero is unavailable")

    available = true
    fireEvent.click(screen.getByTestId("library-refresh"))
    await waitFor(() => expect(screen.getByText("Recovered")).toBeTruthy())
    expect(
      listCollections.mock.calls.filter(
        ([input]) => (input as { parentKey?: string } | undefined)?.parentKey === undefined,
      ).length,
    ).toBe(3)
  })

  test("a Zotero error clears by itself once Zotero answers again, without Refresh", async () => {
    let zoteroOpen = false
    renderBrowser(
      { kind: "zotero", canWrite: false, rootLabel: "Zotero library" },
      {
        "science.library.listCollections": () =>
          zoteroOpen
            ? { ok: true, collections: [collection("C1", "Methods")] }
            : {
                ok: false,
                reason: "error",
                message: "Zotero needs to be open for this to work. Open Zotero and try again.",
              },
      },
    )
    await screen.findByTestId("library-error")
    zoteroOpen = true
    await waitFor(() => expect(screen.queryByTestId("library-error")).toBeNull(), {
      timeout: 4000,
    })
    expect(screen.getByText("Methods")).toBeTruthy()
  })

  test("renders the root view: All items + collections, with the cursor on All items", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => {
      expect(screen.getAllByTestId("library-collection")).toHaveLength(2)
    })
    expect(screen.getByTestId("library-crumb-root").textContent).toBe("Zotero library")
    expect(screen.getByTestId("library-all-items").getAttribute("data-selected")).toBe("true")
  })

  test("ArrowDown moves the cursor onto the first collection", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "ArrowDown" })
    expect(screen.getAllByTestId("library-collection")[0]?.getAttribute("data-selected")).toBe(
      "true",
    )
    expect(screen.getByTestId("library-all-items").getAttribute("data-selected")).toBeNull()
  })

  test("⌘→ enters the selected collection; ⌘← goes back to root", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))

    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "ArrowDown" }) // → C1
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "ArrowRight", metaKey: true })
    await waitFor(() => {
      expect(screen.getByTestId("library-breadcrumb").textContent).toContain("Methods")
    })
    // The collection's items load asynchronously after navigation.
    await waitFor(() => {
      expect(screen.getAllByTestId("library-item")).toHaveLength(2)
    })

    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "ArrowLeft", metaKey: true })
    await waitFor(() => {
      expect(screen.getByTestId("library-all-items")).toBeTruthy()
    })
    expect(screen.getByTestId("library-breadcrumb").textContent).not.toContain("Methods")
  })

  test("⌘↓ activates the selected row, same as ⌘→", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "ArrowDown" }) // → C1
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "ArrowDown", metaKey: true }) // ⌘↓ enters C1
    await waitFor(() => {
      expect(screen.getByTestId("library-breadcrumb").textContent).toContain("Methods")
    })
  })

  test("folder items expose an Open action that calls openItem", async () => {
    const openItem = vi.fn(() => ({ ok: true }))
    renderBrowser(
      { kind: "folder", canWrite: false, rootLabel: "neuro" },
      { ...browseHandlers, "science.library.openItem": openItem },
    )
    await waitFor(() => expect(screen.getByTestId("library-all-items")).toBeTruthy())
    fireEvent.click(screen.getByTestId("library-all-items")) // → All items view
    await waitFor(() => expect(screen.getAllByTestId("library-item")).toHaveLength(1))
    // Folder items get "Open", never "Attach".
    expect(screen.queryByTestId("library-item-attach")).toBeNull()
    fireEvent.click(screen.getByTestId("library-item-open"))
    await waitFor(() => {
      expect(openItem).toHaveBeenCalledWith({ path: "top.pdf" })
    })
  })

  test("⌘→ on a paper opens it in a viewer tab, like Enter", async () => {
    const { onOpenTab } = renderBrowser(
      { kind: "folder", canWrite: false, rootLabel: "neuro" },
      { ...browseHandlers, ...resolvesToPdf },
    )
    await waitFor(() => expect(screen.getByTestId("library-all-items")).toBeTruthy())
    fireEvent.click(screen.getByTestId("library-all-items")) // → All items (papers shown)
    await waitFor(() => expect(screen.getAllByTestId("library-item")).toHaveLength(1))
    // Cursor starts on the first paper; ⌘→ activates it.
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "ArrowRight", metaKey: true })
    await waitFor(() => {
      expect(onOpenTab).toHaveBeenCalledWith({
        type: "file",
        id: "file:top.pdf",
        itemId: "top.pdf",
        title: "Top",
      })
    })
  })

  test("Enter on a selected folder paper opens it in a viewer tab, not the OS app", async () => {
    const openItem = vi.fn(() => ({ ok: true }))
    const { onOpenTab } = renderBrowser(
      { kind: "folder", canWrite: false, rootLabel: "neuro" },
      { ...browseHandlers, ...resolvesToPdf, "science.library.openItem": openItem },
    )
    await waitFor(() => expect(screen.getByTestId("library-all-items")).toBeTruthy())
    fireEvent.click(screen.getByTestId("library-all-items")) // → All items (cursor lands on the paper)
    await waitFor(() => expect(screen.getAllByTestId("library-item")).toHaveLength(1))
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "Enter" })
    await waitFor(() => {
      expect(onOpenTab).toHaveBeenCalledWith({
        type: "file",
        id: "file:top.pdf",
        itemId: "top.pdf",
        title: "Top",
      })
    })
    expect(openItem).not.toHaveBeenCalled()
  })

  test("clicking a paper card opens it in a viewer tab", async () => {
    const { onOpenTab } = renderBrowser(
      { kind: "zotero", canWrite: false, rootLabel: "Zotero library" },
      { ...browseHandlers, ...resolvesToPdf },
    )
    fireEvent.click(await screen.findByTestId("library-all-items"))
    fireEvent.click(await screen.findByTestId("library-item"))
    await waitFor(() => {
      expect(onOpenTab).toHaveBeenCalledWith(expect.objectContaining({ itemId: "top.pdf" }))
    })
  })

  test("⌘↵ on a selected folder paper also opens it externally", async () => {
    const openItem = vi.fn(() => ({ ok: true }))
    renderBrowser(
      { kind: "folder", canWrite: false, rootLabel: "neuro" },
      { ...browseHandlers, "science.library.openItem": openItem },
    )
    await waitFor(() => expect(screen.getByTestId("library-all-items")).toBeTruthy())
    fireEvent.click(screen.getByTestId("library-all-items"))
    await waitFor(() => expect(screen.getAllByTestId("library-item")).toHaveLength(1))
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "Enter", metaKey: true })
    await waitFor(() => {
      expect(openItem).toHaveBeenCalledWith({ path: "top.pdf" })
    })
  })

  test("⌘↵ on a Zotero paper opens its local copy in the OS app via openZoteroItem", async () => {
    const openZoteroItem = vi.fn(() => ({ ok: true }))
    const { onOpenTab } = renderBrowser(
      { kind: "zotero", canWrite: false, rootLabel: "Zotero library" },
      { ...browseHandlers, "science.library.openZoteroItem": openZoteroItem },
    )
    await waitFor(() => expect(screen.getByTestId("library-all-items")).toBeTruthy())
    fireEvent.click(screen.getByTestId("library-all-items"))
    await waitFor(() => expect(screen.getAllByTestId("library-item")).toHaveLength(1))
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "Enter", metaKey: true })
    await waitFor(() => {
      expect(openZoteroItem).toHaveBeenCalledWith({ itemKey: "top.pdf" })
    })
    expect(onOpenTab).not.toHaveBeenCalled()
    expect(screen.queryByTestId("library-open-error")).toBeNull()
  })

  test("Enter on a Zotero paper with no local copy opens its URL in a tab, with no error line", async () => {
    const { onOpenTab } = renderBrowser(
      { kind: "zotero", canWrite: false, rootLabel: "Zotero library" },
      {
        ...browseHandlers,
        "science.library.listItems": () => ({
          ok: true,
          items: [paper("K1", "Web paper", "https://example.org/paper")],
        }),
        "science.library.resolveFile": () => ({
          ok: false,
          reason: "no-local-file",
          message: "No local copy available (not downloaded).",
        }),
      },
    )
    await waitFor(() => expect(screen.getByTestId("library-all-items")).toBeTruthy())
    fireEvent.click(screen.getByTestId("library-all-items"))
    await waitFor(() => expect(screen.getAllByTestId("library-item")).toHaveLength(1))
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "Enter" })
    await waitFor(() =>
      expect(onOpenTab).toHaveBeenCalledWith({
        type: "url",
        id: "url:https://example.org/paper",
        url: "https://example.org/paper",
        title: "Web paper",
      }),
    )
    expect(screen.queryByTestId("library-open-error")).toBeNull()
    expect(screen.queryByTestId("library-open-note")).toBeNull()
  })

  test("a Zotero paper with no local copy and no web address gets a plain note, not an error", async () => {
    const { onOpenTab } = renderBrowser(
      { kind: "zotero", canWrite: false, rootLabel: "Zotero library" },
      {
        ...browseHandlers,
        "science.library.resolveFile": () => ({
          ok: false,
          reason: "no-local-file",
          message: "No local copy available (not downloaded).",
        }),
      },
    )
    fireEvent.click(await screen.findByTestId("library-all-items"))
    await waitFor(() => expect(screen.getAllByTestId("library-item")).toHaveLength(1))
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "Enter" })
    expect((await screen.findByTestId("library-open-note")).textContent).toBe(
      "This item has no local copy and no web address.",
    )
    expect(screen.queryByTestId("library-open-error")).toBeNull()
    expect(onOpenTab).not.toHaveBeenCalled()
  })

  test("Enter on a selected collection drills into it (universal activate)", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "ArrowDown" }) // → C1 (Methods)
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "Enter" })
    await waitFor(() => {
      expect(screen.getByTestId("library-breadcrumb").textContent).toContain("Methods")
    })
  })

  test("Enter on the 'All items' row opens the All-items view", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getByTestId("library-all-items")).toBeTruthy())
    // The cursor starts on "All items"; Enter activates it.
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "Enter" })
    await waitFor(() => {
      expect(screen.getByTestId("library-breadcrumb").textContent).toContain("All items")
    })
  })

  test("a failed open surfaces the error message in a window notice", async () => {
    const { onOpenTab } = renderBrowser(
      { kind: "folder", canWrite: false, rootLabel: "neuro" },
      {
        ...browseHandlers,
        "science.library.resolveFile": () => ({
          ok: false,
          reason: "error",
          message: "File is gone.",
        }),
      },
    )
    await waitFor(() => expect(screen.getByTestId("library-all-items")).toBeTruthy())
    fireEvent.click(screen.getByTestId("library-all-items"))
    await waitFor(() => expect(screen.getAllByTestId("library-item")).toHaveLength(1))
    fireEvent.keyDown(screen.getByTestId("library-browser"), { key: "Enter" })
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("File is gone.")
    })
    expect(onOpenTab).not.toHaveBeenCalled()
  })

  test("shows the type-to-navigate hint for each source", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    expect((await screen.findByTestId("library-type-hint")).textContent).toBe(
      "Zotero Library: type to navigate library",
    )
  })

  test("the folder hint names the folder", async () => {
    renderBrowser({ kind: "folder", canWrite: false, rootLabel: "neuro" }, browseHandlers)
    expect((await screen.findByTestId("library-type-hint")).textContent).toBe(
      "neuro: type to navigate library",
    )
  })

  test("typing fuzzy-filters this level's rows without opening the finder", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))
    press("r", "s", "l") // fuzzy: R-e-S-u-L-ts
    expect(screen.queryByTestId("quick-find")).toBeNull()
    // While typing, the hint gives way to the typed text.
    expect(screen.queryByTestId("library-type-hint")).toBeNull()
    expect(screen.getByTestId("library-type-query").textContent).toContain("rsl")
    expect(screen.getAllByTestId("library-collection").map((el) => el.textContent)).toEqual([
      "Results0",
    ])
    expect(screen.queryByTestId("library-all-items")).toBeNull()
    expect(screen.getAllByTestId("library-collection")[0]?.getAttribute("data-selected")).toBe(
      "true",
    )
    // Enter activates the filtered match.
    press("Enter")
    await waitFor(() => {
      expect(screen.getByTestId("library-breadcrumb").textContent).toContain("Results")
    })
    // A new level starts with no typed text.
    expect(screen.queryByTestId("library-type-query")).toBeNull()
  })

  test("typing also finds sub-collections one level down, like ⌘F, and Enter opens them", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))
    // Wait for the sub-collection lookups (the same ones ⌘F uses) to load.
    fireEvent.keyDown(window, { key: "f", metaKey: true })
    await screen.findByText("Sub-methods")
    fireEvent.keyDown(screen.getByTestId("quick-find-input"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("quick-find")).toBeNull())

    press("s", "u", "b")
    const rows = screen.getAllByTestId("library-collection")
    expect(rows.map((el) => el.textContent)).toEqual(["Sub-methodsMethods0"])
    expect(rows[0]?.getAttribute("data-selected")).toBe("true")
    press("Enter")
    await waitFor(() => {
      const crumb = screen.getByTestId("library-breadcrumb").textContent ?? ""
      expect(crumb).toContain("Methods")
      expect(crumb).toContain("Sub-methods")
    })
  })

  test("Backspace edits the typed text", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))
    press("m", "x")
    expect(screen.queryAllByTestId("library-collection")).toHaveLength(0)
    press("Backspace")
    // "m" matches Methods and, one level down, Sub-methods (as ⌘F does).
    expect(screen.getAllByTestId("library-collection").map((el) => el.textContent)).toEqual([
      "Methods2",
      "Sub-methodsMethods0",
    ])
  })

  test("Escape clears the typed text first, then goes to the parent folder", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))
    press("ArrowDown", "Enter") // → Methods
    await waitFor(() => expect(screen.getAllByTestId("library-item")).toHaveLength(2))
    press("p", "2")
    expect(screen.getAllByTestId("library-item")).toHaveLength(1)
    press("Escape") // clears the text, stays in Methods
    expect(screen.queryByTestId("library-type-query")).toBeNull()
    expect(screen.getAllByTestId("library-item")).toHaveLength(2)
    expect(screen.getByTestId("library-breadcrumb").textContent).toContain("Methods")
    press("Escape") // → root
    await waitFor(() => expect(screen.getByTestId("library-all-items")).toBeTruthy())
    expect(screen.getByTestId("library-breadcrumb").textContent).not.toContain("Methods")
    press("Escape") // at the root: nothing changes
    expect(screen.getByTestId("library-all-items")).toBeTruthy()
  })

  test("⌘F opens the collection finder; picking one drills in", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))

    // The quick-open shortcut (⌘F) opens the finder over this level's collections.
    fireEvent.keyDown(window, { key: "f", metaKey: true })
    expect(screen.getByTestId("quick-find")).toBeTruthy()
    // Order: this level's collections (`coll:`), then their sub-collections (`deep:`), then
    // papers (`paper:`, when shown). The deep child appears once its query resolves.
    await waitFor(() => {
      expect(
        screen.getAllByTestId("quick-find-item").map((el) => el.getAttribute("data-find-id")),
      ).toEqual(["coll:C1", "coll:C2", "deep:C1a"])
    })

    // Picking a collection drills into it, exactly as clicking its row would.
    const finderItems = screen.getAllByTestId("quick-find-item")
    const results = finderItems.find((el) => el.getAttribute("data-find-id") === "coll:C2")
    if (!results) throw new Error("expected the Results collection in the finder")
    fireEvent.click(results)
    await waitFor(() => {
      expect(screen.getByTestId("library-breadcrumb").textContent).toContain("Results")
    })
    expect(screen.queryByTestId("quick-find")).toBeNull()
  })

  test("the finder offers sub-collections (deep:) and a pick drills two levels in", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))

    fireEvent.keyDown(window, { key: "f", metaKey: true })
    expect(screen.getByTestId("quick-find")).toBeTruthy()
    // The child of "Methods" shows as a `deep:` item once its query resolves.
    const deepLabel = await screen.findByText("Sub-methods")
    const deepItem = deepLabel.closest("[data-testid='quick-find-item']")
    expect(deepItem?.getAttribute("data-find-id")).toBe("deep:C1a")

    fireEvent.click(deepItem as Element)
    // Picking it drills BOTH levels at once: Methods → Sub-methods.
    await waitFor(() => {
      const crumb = screen.getByTestId("library-breadcrumb").textContent ?? ""
      expect(crumb).toContain("Methods")
      expect(crumb).toContain("Sub-methods")
    })
    expect(screen.queryByTestId("quick-find")).toBeNull()
  })

  test("⌘-arrow nav works on window even when the pane isn't focused", async () => {
    renderBrowser({ kind: "zotero", canWrite: false, rootLabel: "Zotero library" }, browseHandlers)
    await waitFor(() => expect(screen.getAllByTestId("library-collection")).toHaveLength(2))

    // Fired on `window` (not the pane): the cursor still moves off "All items" onto C1…
    fireEvent.keyDown(window, { key: "ArrowDown" })
    expect(screen.getAllByTestId("library-collection")[0]?.getAttribute("data-selected")).toBe(
      "true",
    )
    expect(screen.getByTestId("library-all-items").getAttribute("data-selected")).toBeNull()
    // …and ⌘→ on `window` drills into the selected collection.
    fireEvent.keyDown(window, { key: "ArrowRight", metaKey: true })
    await waitFor(() => {
      expect(screen.getByTestId("library-breadcrumb").textContent).toContain("Methods")
    })
  })

  test("shows the truncation note when the listing is capped", async () => {
    renderBrowser(
      { kind: "folder", canWrite: false, rootLabel: "neuro" },
      {
        ...browseHandlers,
        "science.library.listItems": () => ({
          ok: true,
          items: [paper("a.pdf", "A"), paper("b.pdf", "B")],
          truncated: true,
        }),
      },
    )
    fireEvent.click(await screen.findByTestId("library-all-items"))
    await waitFor(() => {
      expect(screen.getByTestId("library-truncated").textContent).toContain("open a subfolder")
    })
  })
})

describe("Chat with agent (mocked server)", () => {
  /** Two projects on this machine and one item, whose local file is `path` (null: none). */
  function chatHandlers(item: object, path: string | null) {
    const start = vi.fn((_input: unknown) => ({ sessionId: "s1", workspaceId: "w1" }))
    const handlers: FakeHandlers = {
      ...browseHandlers,
      "science.library.listItems": () => ({ ok: true, items: [item] }),
      "science.library.resolveFile": () =>
        path
          ? { ok: true, path, kind: "pdf" }
          : { ok: false, reason: "no-local-file", message: "No local copy" },
      "projects.list": () => [
        { id: "p1", name: "Tides" },
        { id: "p2", name: "Dunes" },
      ],
      "agents.projectChoice": () => ({ agentId: null }),
      "settings.get": () => ({ agents: { defaultAgentId: "codex" } }),
      "sessions.start": start,
    }
    return { start, handlers }
  }
  const survey = { ...paper("K1", "Coastal survey"), authors: ["Avery Moss"], year: 2024 }
  const library = { kind: "zotero", canWrite: false, rootLabel: "Zotero library" } as const

  /** Right-click the paper and choose the first menu item. */
  async function chooseChat() {
    fireEvent.click(await screen.findByTestId("library-all-items"))
    fireEvent.contextMenu(await screen.findByTestId("library-item"))
    const [first] = screen.getAllByRole("menuitem")
    expect(first?.textContent).toBe("Chat with agent")
    fireEvent.click(first as Element)
  }

  test("starts the default agent in the current project with the paper's file", async () => {
    setCurrentProject("p2")
    const { start, handlers } = chatHandlers(survey, "/papers/survey.pdf")
    renderBrowser(library, handlers)
    await chooseChat()
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    const input = start.mock.calls[0]?.[0] as { prompt: string }
    expect(input).toMatchObject({ projectId: "p2", agentId: "codex", origin: "project" })
    expect(input).not.toHaveProperty("sessionMode")
    expect(input.prompt).toContain("Coastal survey")
    expect(input.prompt).toContain("Avery Moss")
    expect(input.prompt).toContain("2024")
    expect(input.prompt).toContain("/papers/survey.pdf")
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        expect.objectContaining({ params: { projectId: "p2" } }),
      ),
    )
  })

  test("asks for a project when there is no current one, and gives the link of a paper with no file", async () => {
    setCurrentProject("")
    const { start, handlers } = chatHandlers({ ...survey, url: "https://example.org/k1" }, null)
    renderBrowser(library, handlers)
    await chooseChat()
    const project = await screen.findByLabelText("Choose a project")
    expect(start).not.toHaveBeenCalled()
    fireEvent.change(project, { target: { value: "p1" } })
    fireEvent.click(screen.getByText("Start agent"))
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    expect(start.mock.calls[0]?.[0]).toMatchObject({
      projectId: "p1",
      prompt: expect.stringContaining("https://example.org/k1"),
    })
  })

  test("says why the current project cannot be used when it is not on this machine", async () => {
    setCurrentProject("elsewhere")
    const { start, handlers } = chatHandlers(survey, "/papers/survey.pdf")
    renderBrowser(library, handlers)
    await chooseChat()
    expect(await screen.findByText(/The current project is not on this machine/)).toBeTruthy()
    expect(start).not.toHaveBeenCalled()
  })

  test("says when a paper has no file and no link", async () => {
    setCurrentProject("p1")
    const { start, handlers } = chatHandlers(survey, null)
    renderBrowser(library, handlers)
    await chooseChat()
    expect(await screen.findByText("This item has no local copy and no web address.")).toBeTruthy()
    expect(start).not.toHaveBeenCalled()
  })
})
