import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import type { PiLabTrpcClient } from "../trpc/client"
import { ChatView } from "./ChatView"
import { StructuredView } from "./StructuredView"

const plot = {
  workspaceId: "workspace",
  relPath: "plots/chart 1.png",
  dataUrl: "data:image/png;base64,AA==",
}
const resolveImage = vi.fn((_input: unknown) => ({ data: plot }))
const actions = { run: vi.fn(), remote: false, error: null }
vi.mock("./usePlotActions", () => ({ usePlotActions: () => actions }))
vi.mock("./ChatDraft", () => ({ ChatDraft: () => null }))
vi.mock("../trpc/react", () => ({
  useTRPC: () => ({
    settings: { get: { queryOptions: () => ({ data: { editor: { chatPromptStyle: "bar" } } }) } },
    files: { artefactImage: { queryOptions: resolveImage } },
  }),
}))
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: unknown) => options,
  useQueryClient: () => ({}),
}))

/** Stream one assistant reply through a stub terminal or structured subscription. */
function mount(sessionId: string, text: string) {
  const item = { id: "a", kind: "assistant", text }
  const subscribe = (_: unknown, { onData }: { onData: (value: unknown) => void }) => {
    onData({
      agentId: "codex",
      supported: true,
      items: [item],
      controls: { current: {} },
      queued: [],
      prompts: [],
      interrupted: [],
      page: {
        cursor: 1,
        reset: true,
        items: [{ id: "a", position: 0, events: [{ ...item, type: "assistant", at: 1 }] }],
      },
    })
    return { unsubscribe: vi.fn() }
  }
  const client = {
    chat: { view: { subscribe }, structuredView: { subscribe } },
  } as unknown as PiLabTrpcClient
  const View = sessionId.startsWith("structured:") ? StructuredView : ChatView
  render(<View sessionId={sessionId} client={client} projectId="demo" visible />)
}

afterEach(() => {
  vi.restoreAllMocks()
})

test.each([
  ["terminal", "plots/chart%201.png"],
  ["structured:example", "/work/plots/chart%201.png"],
  ["structured:example", "file:///work/plots/chart%201.png"],
])("a %s reply resolves %s in the session and offers the five plot actions", (sessionId, src) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel")
  actions.remote = false
  mount(sessionId, `![Fit](${src})`)
  const image = screen.getByRole("img", { name: "Fit" })
  expect(image.getAttribute("src")).toBe(plot.dataUrl)
  expect(resolveImage.mock.calls.at(-1)?.[0]).toEqual({ sessionId, projectId: "demo", src })
  for (const [name, action] of Object.entries({
    "Copy Image": "copy",
    "Save As…": "save",
    "Reveal in Finder": "reveal",
    "Copy Path": "path",
    "Open in Preview": "preview",
  })) {
    fireEvent.contextMenu(image)
    fireEvent.click(screen.getByRole("menuitem", { name }))
    expect(actions.run).toHaveBeenLastCalledWith(action, plot)
    expect(screen.queryByRole("menu")).toBeNull()
  }
})

test("remote plots omit native open actions and web images stay outside project file handling", () => {
  actions.remote = true
  resolveImage.mockClear()
  mount("terminal", "![Fit](<plots/chart 1.png>) ![Web](https://example.org/a.png)")
  expect(screen.getByRole("img", { name: "Web" }).getAttribute("src")).toBe(
    "https://example.org/a.png",
  )
  expect(
    resolveImage.mock.calls.every(([input]) =>
      JSON.stringify(input).includes("plots/chart%201.png"),
    ),
  ).toBe(true)
  fireEvent.contextMenu(screen.getByRole("img", { name: "Fit" }))
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Copy Image",
    "Save As…",
    "Copy Path",
  ])
  fireEvent.keyDown(window, { key: "Escape" })
  expect(screen.queryByRole("menu")).toBeNull()
})

test("a local chat on Linux omits Preview", () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux")
  actions.remote = false
  mount("terminal", "![Fit](plots/chart.png)")
  fireEvent.contextMenu(screen.getByRole("img", { name: "Fit" }))
  expect(screen.queryByRole("menuitem", { name: "Open in Preview" })).toBeNull()
})
