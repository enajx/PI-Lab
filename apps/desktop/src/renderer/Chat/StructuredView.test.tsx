import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import type { PiLabTrpcClient } from "../trpc/client"
import { AgentSessionView } from "./AgentSessionView"

vi.mock("../Terminal", () => ({ Terminal: () => <div>Mounted terminal</div> }))
vi.mock("../trpc/serverCapabilities", () => ({ useServerCapability: () => true }))
vi.mock("../trpc/react", () => ({
  useTRPC: () => ({ settings: { get: { queryOptions: () => ({}) } } }),
}))
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({}),
  useQuery: () => ({ data: { editor: { chatPromptStyle: "bar" } } }),
}))

const snapshot = {
  controls: { type: "controls", current: {} },
  goal: null,
  agentId: "codex",
  working: true,
  closed: false,
  queued: [],
  prompts: [],
  interrupted: [],
  error: null,
  uncertain: null,
}
const sessionId = "structured:demo"
function mount() {
  const unsubscribe = vi.fn()
  const subscribe = vi.fn(
    (
      _input: unknown,
      _handlers: {
        onData: (value: unknown) => void
        onConnectionStateChange: (state: unknown) => void
      },
    ) => ({
      unsubscribe,
    }),
  )
  const mutate = vi.fn(async () => {})
  const client = {
    chat: { structuredView: { subscribe }, structuredCommand: { mutate } },
  } as unknown as PiLabTrpcClient
  const view = (visible: boolean) => (
    <AgentSessionView
      client={client}
      sessionId={sessionId}
      visible={visible}
      actions={<button type="button">Show in Tasks</button>}
    />
  )
  const { rerender } = render(view(true))
  return {
    mutate,
    subscribe,
    unsubscribe,
    visible: (value: boolean) => rerender(view(value)),
    push: (value: unknown) => act(() => subscribe.mock.calls.at(-1)?.[1].onData(value)),
  }
}

test("Structured view replaces streamed items across reconnects, retaining history through compaction without mounting a terminal", () => {
  const { subscribe, unsubscribe, visible, push } = mount()
  expect(screen.queryByText("Mounted terminal")).toBeNull()
  expect(screen.getByText("Show in Tasks")).toBeTruthy()
  expect(subscribe.mock.calls[0]?.[0]).toEqual({ sessionId, cursor: null })
  const reply = (text: string) => ({
    id: "a",
    position: 3,
    events: [{ type: "assistant", id: "a", at: 4, text }],
  })
  push({
    ...snapshot,
    page: {
      cursor: 4,
      reset: true,
      items: [
        { id: "u", position: 0, events: [{ type: "user", id: "u", text: "Hello", at: 1 }] },
        {
          id: "tool",
          position: 1,
          events: [
            { type: "tool-call", id: "tool", name: "Read", input: { path: "test.ts" }, at: 2 },
            { type: "tool-result", id: "tool", text: "A result", failed: false, at: 3 },
          ],
        },
        { id: "c", position: 2, events: [{ type: "compact", id: "c", at: 3 }] },
        reply("par"),
      ],
    },
  })
  fireEvent.click(screen.getByRole("button", { name: /Worked for/ }))
  expect(screen.getByText("A result")).toBeTruthy()
  visible(false)
  expect(unsubscribe).toHaveBeenCalled()
  visible(true)
  expect(subscribe.mock.calls[1]?.[0]).toEqual({ sessionId, cursor: 4 })
  const delta = {
    ...snapshot,
    limits: {
      session: { used: 4, resetsAt: Date.now() + 60_000 },
      weekly: { used: 0 },
    },
    page: {
      cursor: 6,
      reset: false,
      items: [
        reply("partial"),
        {
          id: "usage",
          position: 4,
          events: [{ type: "usage", input: 5, output: 7, context: 22, limit: 100 }],
        },
      ],
    },
  }
  push(delta)
  push(delta)
  expect(screen.getAllByTestId("chat-assistant")).toHaveLength(1)
  expect(screen.getByText("partial")).toBeTruthy()
  expect(screen.getByText("Hello")).toBeTruthy()
  expect(screen.getByText("Context compacted")).toBeTruthy()
  expect(screen.getByText(/Context 22% used/)).toBeTruthy()
  expect(screen.getByText(/session 96% left/)).toBeTruthy()
  expect(screen.getByText(/weekly 100% left/)).toBeTruthy()
  expect(screen.getByTestId("chat-usage").title).toMatch(/resets \d\d:\d\d/)
  expect(screen.queryByText(/Input 5/)).toBeNull()
  push({ ...snapshot, page: { cursor: 9, reset: true, items: [reply("final")] } })
  expect(screen.queryByText("Hello")).toBeNull()
  expect(screen.getByText("final")).toBeTruthy()
  expect(screen.queryByTestId("chat-usage")).toBeNull()
})

test("Structured view only answers fresh requests, acknowledges uncertain delivery and sends structured commands", async () => {
  const { push, mutate } = mount()
  const page = { cursor: 1, reset: true, items: [] }
  const prompt = {
    type: "prompt",
    kind: "permission",
    id: "new",
    title: "Allow read?",
    detail: null,
    options: [{ id: "allow", label: "Allow" }],
  }
  push({
    ...snapshot,
    page,
    interrupted: [{ ...prompt, id: "old", title: "Old question" }],
    prompts: [prompt],
  })
  expect(screen.getByText("Old question")).toBeTruthy()
  expect(screen.getByTestId("chat-prompt-bar")).toBeTruthy()
  fireEvent.click(screen.getByText("Allow"))
  await waitFor(() =>
    expect(mutate).toHaveBeenCalledWith({
      sessionId,
      command: { type: "answer", id: "new", answer: { choice: "allow" } },
    }),
  )
  push({ ...snapshot, page, uncertain: "m", queued: [{ id: "m", text: "Check this" }] })
  fireEvent.click(screen.getByText("Continue without resending"))
  await waitFor(() =>
    expect(mutate).toHaveBeenCalledWith({ sessionId, command: { type: "acknowledge", id: "m" } }),
  )
  push({ ...snapshot, page })
  fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "Go" } })
  fireEvent.keyDown(screen.getByTestId("chat-input"), { key: "Enter", metaKey: true })
  await waitFor(() =>
    expect(mutate).toHaveBeenCalledWith({
      sessionId,
      command: { type: "send", delivery: "steer", message: { id: expect.any(String), text: "Go" } },
    }),
  )
})

test("Structured view retires a dropped socket before it can replay the full chat", () => {
  const { subscribe, push, unsubscribe } = mount()
  push({ ...snapshot, page: { cursor: 8, reset: true, items: [] } })
  const original = subscribe.mock.calls[0]?.[1]
  act(() =>
    original?.onConnectionStateChange({ state: "connecting", error: Error("Socket closed") }),
  )
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(subscribe.mock.calls[1]?.[0]).toEqual({ sessionId, cursor: 8 })
  act(() =>
    original?.onData({
      ...snapshot,
      error: "stale error",
      page: { cursor: 1, reset: true, items: [] },
    }),
  )
  expect(screen.queryByText("stale error")).toBeNull()
})

test("Terminal chat and switching are off by default even on a capable server", () => {
  const client = {} as PiLabTrpcClient
  render(
    <AgentSessionView
      client={client}
      sessionId="demo"
      visible
      actions={null}
      onSwitchMode={vi.fn()}
    />,
  )
  expect(screen.queryByTestId("session-view-chat")).toBeNull()
  expect(screen.queryByText("Switch to structured chat")).toBeNull()
})

test("Structured view routing keeps terminal-backed chat attached to its existing terminal", () => {
  const subscribe = vi.fn((_input: unknown) => ({ unsubscribe: vi.fn() }))
  localStorage.setItem("pi-lab.terminalChat", "true")
  const client = { chat: { view: { subscribe } } } as unknown as PiLabTrpcClient
  render(<AgentSessionView client={client} sessionId="terminal-demo" visible actions={null} />)
  expect(screen.getByText("Mounted terminal")).toBeTruthy()
  fireEvent.click(screen.getByTestId("session-view-chat"))
  expect(screen.getByText("Mounted terminal")).toBeTruthy()
  expect(subscribe.mock.calls[0]?.[0]).toEqual({ sessionId: "terminal-demo" })
  fireEvent.click(screen.getByTestId("session-view-terminal"))
  expect(screen.queryByTestId("chat-view")).toBeNull()
})

test("Chat displays a readable name for the current model even outside the catalog", () => {
  const { push } = mount()
  push({
    ...snapshot,
    agentId: "claude-code",
    working: false,
    controls: {
      type: "controls",
      current: { model: "claude-opus-5-6" },
      models: [{ id: "claude-sonnet-5-4", label: "claude-sonnet-5-4" }],
    },
    page: { cursor: 1, reset: true, items: [] },
  })
  expect(screen.getByRole("option", { selected: true }).textContent).toBe("Opus 5.6")
  expect(screen.getByRole("option", { name: "Sonnet 5.4" })).toBeTruthy()
})
