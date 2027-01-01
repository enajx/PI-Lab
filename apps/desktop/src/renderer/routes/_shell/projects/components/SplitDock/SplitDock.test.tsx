import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { act, render, waitFor } from "@testing-library/react"
import type { SerializedDockview } from "dockview-react"
import { createRef } from "react"
import { expect, test } from "vitest"
import { type DockItem, SplitDock, type SplitDockHandle } from "./SplitDock"

function item(id: string): DockItem {
  return { id, tab: () => <span>{id}</span>, content: () => <div data-testid={`content-${id}`} /> }
}

function groupCount(container: HTMLElement): number {
  return container.querySelectorAll(".dv-groupview").length
}

function tabsPerSplit(container: HTMLElement): number[] {
  return [...container.querySelectorAll(".dv-groupview")].map(
    (group) => group.querySelectorAll(".dv-tab").length,
  )
}

function renderDock(
  items: DockItem[],
  initialLayout: SerializedDockview | null,
  onLayoutChange: (layout: SerializedDockview) => void,
  activeId: string | null,
  restoringIds: string[],
) {
  const handle = createRef<SplitDockHandle>()
  const restoreFailures: string[] = []
  const activated: string[] = []
  const props = {
    onRestoreFailed: (message: string) => restoreFailures.push(message),
    onActivate: (id: string) => activated.push(id),
    onOpenDroppedFile: () => {},
    onPanelTabDropped: null,
    placementFor: () => undefined,
    empty: <p>empty</p>,
    initialLayout,
    onLayoutChange,
    handle,
  }
  const view = render(
    <div style={{ width: 800, height: 600 }}>
      <SplitDock items={items} activeId={activeId} restoringIds={restoringIds} {...props} />
    </div>,
  )
  const rerender = (next: DockItem[], nextRestoringIds: string[], nextActiveId: string | null) =>
    view.rerender(
      <div style={{ width: 800, height: 600 }}>
        <SplitDock
          items={next}
          activeId={nextActiveId}
          restoringIds={nextRestoringIds}
          {...props}
        />
      </div>,
    )
  return { ...view, handle, rerender, restoreFailures, activated }
}

/** A split made in one session comes back when the project reopens with the saved layout. */
test("a saved layout restores the splits", async () => {
  let saved: SerializedDockview | null = null
  const first = renderDock(
    [item("file:a.md")],
    null,
    (layout) => {
      saved = layout
    },
    null,
    [],
  )
  act(() => first.handle.current?.splitFocused("right"))
  first.rerender([item("file:a.md"), item("file:b.md")], [], null)
  expect(groupCount(first.container)).toBe(2)
  await waitFor(() => expect(saved).not.toBeNull())
  first.unmount()

  if (!saved) throw new Error("layout was not reported")
  const second = renderDock([item("file:a.md"), item("file:b.md")], saved, () => {}, null, [])
  expect(groupCount(second.container)).toBe(2)
})

/** "Open in Analysis" from another view: the file it names takes the focus, not the saved tab. */
test("a tab opened together with a restored layout keeps the focus", async () => {
  let saved: SerializedDockview | null = null
  const first = renderDock(
    [item("file:a.md")],
    null,
    (layout) => {
      saved = layout
    },
    "file:a.md",
    [],
  )
  await waitFor(() => expect(saved).not.toBeNull())
  first.unmount()

  const second = renderDock(
    [item("file:a.md"), item("file:b.md")],
    saved,
    () => {},
    "file:b.md",
    [],
  )
  await waitFor(() =>
    expect(second.container.querySelector(".dv-active-tab")?.textContent).toBe("file:b.md"),
  )
  expect(second.activated).toEqual([])
})

/** Tabs restored without a saved layout open as tabs of one split, not one split each. */
test("tabs added together share one split", () => {
  const dock = renderDock(
    [item("file:a.md"), item("file:b.md"), item("session:pane-1")],
    null,
    () => {},
    null,
    [],
  )
  expect(groupCount(dock.container)).toBe(1)
})

/** After ⌘D, a re-render must not pull focus back, so the next new tab lands in the new split. */
test("a new tab lands in the split opened by the shortcut", () => {
  const dock = renderDock([item("session:pane-1")], null, () => {}, "session:pane-1", [])
  act(() => dock.handle.current?.splitFocused("right"))
  dock.rerender([item("session:pane-1")], [], "session:pane-1")
  dock.rerender([item("session:pane-1"), item("session:pane-2")], [], "session:pane-1")
  expect(tabsPerSplit(dock.container)).toEqual([1, 1])
})

/** Pressing the shortcut again while the new split is still empty adds no second empty split. */
test("splitting an empty split does nothing", () => {
  const dock = renderDock([item("file:a.md")], null, () => {}, null, [])
  act(() => dock.handle.current?.splitFocused("right"))
  act(() => dock.handle.current?.splitFocused("right"))
  expect(groupCount(dock.container)).toBe(2)
})

/** A saved layout that cannot be loaded falls back to one split and reports why. */
test("an unloadable saved layout falls back to one split with a notice", () => {
  const broken = {
    grid: { root: { type: "nonsense" } },
    panels: {},
  } as unknown as SerializedDockview
  const dock = renderDock([item("file:a.md"), item("file:b.md")], broken, () => {}, null, [])
  expect(dock.restoreFailures).toHaveLength(1)
  expect(tabsPerSplit(dock.container)).toEqual([2])
})

/** A restored file that reopens late (large files read after startup) keeps its saved split. */
test("a tab still being restored keeps its place in the saved layout", async () => {
  let saved: SerializedDockview | null = null
  const first = renderDock(
    [item("file:a.md")],
    null,
    (layout) => {
      saved = layout
    },
    null,
    [],
  )
  act(() => first.handle.current?.splitFocused("right"))
  first.rerender([item("file:a.md"), item("file:big.csv")], [], null)
  await waitFor(() => expect(saved).not.toBeNull())
  first.unmount()

  if (!saved) throw new Error("layout was not reported")
  const second = renderDock([item("file:a.md")], saved, () => {}, null, ["file:big.csv"])
  expect(groupCount(second.container)).toBe(2)
  second.rerender([item("file:a.md"), item("file:big.csv")], [], null)
  expect(tabsPerSplit(second.container)).toEqual([1, 1])
})

/** An empty split left behind (e.g. a failed terminal launch) closes once another split gets focus. */
test("an empty split closes when another split gets focus", () => {
  const dock = renderDock([item("file:a.md")], null, () => {}, null, [])
  act(() => dock.handle.current?.splitFocused("right"))
  expect(groupCount(dock.container)).toBe(2)
  act(() => dock.rerender([item("file:a.md")], [], "file:a.md"))
  expect(groupCount(dock.container)).toBe(1)
})

test("the split tab row is 28px tall, no taller than the 28px toolbar buttons above it", () => {
  const css = readFileSync(resolve(__dirname, "splitDock.css"), "utf8")
  expect(css).toMatch(/--dv-tabs-and-actions-container-height:\s*28px;/)
})

/** Dockview counts a tab slightly taller than its bar as hidden, and then lists it in a menu. */
test("a tab taller than its bar adds no menu of hidden tabs", () => {
  const dock = renderDock([item("file:a.md")], null, () => {}, "file:a.md", [])
  const strip = dock.container.querySelector(".dv-tabs-container")
  const tab = dock.container.querySelector(".dv-tab")
  if (!strip || !tab) throw new Error("the dock drew no tab")
  strip.getBoundingClientRect = () => new DOMRect(0, 0, 400, 28)
  tab.getBoundingClientRect = () => new DOMRect(0, 0, 100, 29)
  act(() => {
    strip.dispatchEvent(new Event("scroll"))
  })
  expect(dock.container.querySelector("[class*='dv-tabs-overflow-dropdown']")).toBeNull()
})
