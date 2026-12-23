import { QueryClient } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../providers/AppProviders"
import { createFakeTrpcClient } from "../test/fakeTrpcClient"
import { ChatSearch } from "./ChatSearch"
import { SavedChatView } from "./PastSessions"
import { type SearchServer, useChatResults } from "./useChatResults"

const hit = {
  chatId: "text",
  projectId: "p",
  projectName: "Example",
  title: "Notes",
  agentId: "codex",
  agentLabel: "Codex",
  itemId: "u1",
  kind: "user",
  snippet: "Cloud samples",
  at: 100,
}

/** Fake tRPC server with the same transcript and search open in adjacent splits. */
test("chat search drops a deleted chat while the search split is still visible", async () => {
  let deleted = false
  const client = createFakeTrpcClient({
    "chat.search": () => (deleted ? [] : [hit]),
    "chat.saved": () => ({
      ...hit,
      items: [{ kind: "user", id: "u1", at: 100, text: "Cloud samples" }],
      running: false,
    }),
    "chat.deleteSaved": () => {
      deleted = true
    },
  })
  render(
    <AppProviders client={client}>
      <ChatSearch projectId="p" visible />
      <SavedChatView chatId={hit.chatId} visible onDelete={vi.fn()} onContinue={vi.fn()} />
    </AppProviders>,
  )
  fireEvent.change(screen.getByTestId("chat-search-input"), { target: { value: "cloud" } })
  expect(await screen.findByTestId("chat-search-hit")).toBeTruthy()
  fireEvent.click(screen.getByTestId("past-chat-delete"))
  fireEvent.click(screen.getByTestId("past-chat-confirm"))
  expect(await screen.findByTestId("chat-search-empty")).toBeTruthy()
  expect(screen.queryByTestId("chat-search-hit")).toBeNull()
})

/** Fake servers: a new hit can be read without waiting for an older server or a stalled response. */
test("chat search names missing servers and never sends the term to unsupported ones", async () => {
  const unsupported = vi.fn()
  const servers: SearchServer[] = [
    {
      machineId: null,
      name: "Local",
      client: createFakeTrpcClient({
        "server.hello": () => ({ capabilities: ["chat-search"] }),
        "chat.search": () => [hit],
      }),
    },
    {
      machineId: "remote",
      name: "Remote",
      client: createFakeTrpcClient({
        "server.hello": () => ({ capabilities: ["chat-search"] }),
        "chat.search": () => [{ ...hit, at: 200 }],
      }),
    },
    {
      machineId: "old",
      name: "Old",
      client: createFakeTrpcClient({
        "server.hello": () => ({ capabilities: [] }),
        "chat.search": unsupported,
      }),
    },
    { machineId: "missing", name: "Missing", client: null },
    {
      machineId: "slow",
      name: "Slow",
      client: createFakeTrpcClient({
        "server.hello": () => new Promise(() => {}),
      }),
    },
  ]
  function Results() {
    const { hits, errors, pending } = useChatResults(servers, "sample", undefined)
    return (
      <div>
        {hits.map((entry) => entry.server.name).join(",")}
        {[...errors.values()].join(",")}
        {pending ? "pending" : "done"}
      </div>
    )
  }
  const queryClient = new QueryClient()
  vi.useFakeTimers()
  try {
    const view = render(
      <AppProviders client={servers[0]?.client ?? undefined} queryClient={queryClient}>
        <Results />
      </AppProviders>,
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20)
    })
    expect(view.container.textContent).toContain("Remote,Local")
    expect(view.container.textContent).toContain("Missing: Disconnected")
    expect(view.container.textContent).toContain("Old: This server")
    expect(unsupported).not.toHaveBeenCalled()
    expect(view.container.textContent).toContain("pending")
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20)
    })
    expect(view.container.textContent).toContain("Slow: Search timed out.")
    expect(view.container.textContent).toContain("done")
    view.unmount()
    await vi.advanceTimersByTimeAsync(1)
    expect(queryClient.getQueryCache().findAll({ queryKey: ["chat-search"] })).toHaveLength(0)
  } finally {
    vi.useRealTimers()
  }
})

test("chat search focuses the box each time the project palette opens it", async () => {
  const client = createFakeTrpcClient({})
  const search = (focusSearch: number) => (
    <AppProviders client={client}>
      <ChatSearch projectId="p" visible focusSearch={focusSearch} />
    </AppProviders>
  )
  const view = render(search(1))
  const input = screen.getByTestId("chat-search-input")
  await waitFor(() => expect(document.activeElement).toBe(input))
  fireEvent.click(screen.getByTestId("chat-search-all"))
  input.blur()
  view.rerender(search(2))
  await waitFor(() => expect(document.activeElement).toBe(input))
  expect(screen.getByTestId("chat-search-project").getAttribute("aria-pressed")).toBe("true")
})
