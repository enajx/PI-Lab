import { QueryClient } from "@tanstack/react-query"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { LiveAgentStatus } from "../../shared/agentStatus"
import { AppProviders } from "../providers/AppProviders"
import { createFakeTrpcClient } from "../test/fakeTrpcClient"
import { AgentGraphPreview } from "./AgentGraphPreview"
import { AgentGraphView } from "./AgentGraphView"
import { stubCanvas } from "./testCanvas"

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  openAgent: vi.fn(),
  openChat: vi.fn(),
  live: [] as LiveAgentStatus[],
}))
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}))
vi.mock("../notifications/agentNavigation", () => ({ navigateToProjectAgent: mocks.openAgent }))
vi.mock("../Chat/ChatSearch", () => ({ useOpenSavedChat: () => mocks.openChat }))
vi.mock("../routes/_shell/-ProjectActivity", () => {
  const status = { data: mocks.live, error: null }
  return { useAgentStatus: () => status }
})

const session = {
  sessionId: "one",
  projectId: "p",
  projectName: "Sample",
  agentId: "codex",
  workspaceId: null,
  origin: "project",
  state: "working",
} satisfies LiveAgentStatus
const chat = {
  chatId: "old",
  projectId: "p",
  title: "Earlier work",
  agentId: "codex",
  agentLabel: "Codex",
  savedSize: 1,
}

let requests: string[]
let canvas: ReturnType<typeof stubCanvas>

/** Show one part of the graph over a fake server that notes each request. */
function show(part: React.ReactNode) {
  const reply = (path: string, rows: (input: unknown) => unknown) => ({
    [path]: (input: unknown) => {
      requests.push(path)
      return rows(input)
    },
  })
  const client = createFakeTrpcClient({
    ...reply("projects.list", () => [
      { id: "p", name: "Sample", path: "/sample" },
      { id: "quiet", name: "Quiet", path: "/quiet" },
    ]),
    ...reply("agents.list", () => [{ id: "codex", label: "Codex" }]),
    ...reply("chat.graphSessions", () => [
      { sessionId: "one", title: "Fit the model", taskRelPath: null, taskId: null, branch: "fit" },
    ]),
    ...reply("sessions.subagents", () => [
      { id: "b", parentId: "one", sessionId: "one", name: "Blue", depth: 1, status: "working" },
    ]),
    ...reply("chat.pastSessions", (input) =>
      (input as { projectId: string }).projectId === "p"
        ? [{ ...chat, lastActivity: Date.now() }]
        : [],
    ),
  })
  return render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      {part}
    </AppProviders>,
  )
}
/** Let requests, animation and timers run. */
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const nodes = () =>
  within(screen.getByRole("list", { name: "Agents" }))
    .getAllByRole("button")
    .map((node) => node.textContent)
const drawn = () =>
  [...document.querySelectorAll("canvas")].reduce((sum, one) => sum + canvas.of(one).frames, 0)

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
      "Date",
    ],
  })
  localStorage.clear()
  requests = []
  mocks.live.splice(0, mocks.live.length, session)
  for (const spy of [mocks.navigate, mocks.openAgent, mocks.openChat]) spy.mockReset()
  canvas = stubCanvas()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test("lists live agents with their state, and a choice opens the session", async () => {
  show(<AgentGraphView />)
  await wait(100)
  expect(nodes()).toEqual([
    "Sample, 1 agent",
    "Fit the model, Working · Codex, Sample",
    "Blue, Working · Codex · Subagent, Sample",
  ])
  fireEvent.click(screen.getByRole("button", { name: /Fit the model/ }))
  const card = screen.getByTestId("agent-graph-card")
  expect(card.textContent).toContain("Fit the model")
  fireEvent.click(within(card).getByRole("button", { name: "Open" }))
  expect(mocks.openAgent.mock.calls[0]?.[1]).toMatchObject({ sessionId: "one", projectId: "p" })
  fireEvent.keyDown(window, { key: "Escape" })
  expect(screen.queryByTestId("agent-graph-card")).toBeNull()
})

test("each toggle changes what is shown and is remembered", async () => {
  const view = show(<AgentGraphView />)
  await wait(100)
  fireEvent.click(screen.getByRole("button", { name: "Subagents" }))
  fireEvent.click(screen.getByRole("button", { name: "Tasks and branches" }))
  await wait(100)
  expect(nodes().join("\n")).not.toContain("Blue")
  expect(nodes()).toContain("fit, Git branch, Sample")
  requests = []
  await wait(6000)
  expect(requests).not.toContain("sessions.subagents")
  view.unmount()
  show(<AgentGraphView />)
  await wait(100)
  expect(nodes()).toContain("fit, Git branch, Sample")
  expect(nodes().join("\n")).not.toContain("Blue")
})

function pointer(type: string, x: number, y: number): void {
  const moving = [...document.querySelectorAll("canvas")].at(-1)
  if (!moving) throw new Error("No canvas")
  moving.setPointerCapture = () => {}
  fireEvent(moving, new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }))
}

test("choosing a project shows it in the middle, also after an agent was chosen", async () => {
  show(<AgentGraphView />)
  await wait(2000)
  fireEvent.click(screen.getByRole("button", { name: /Fit the model/ }))
  await wait(2000)
  fireEvent.click(screen.getByRole("button", { name: "Projects" }))
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Quiet" }))
  await wait(2000)
  expect(screen.queryByTestId("agent-graph-card")).toBeNull()
  pointer("pointermove", 500, 350)
  expect(screen.getByTestId("agent-graph-tip").textContent).toContain("Quiet")
})

test("Escape closes an open menu first, then clears every highlight", async () => {
  show(<AgentGraphView />)
  await wait(2000)
  fireEvent.click(screen.getByRole("button", { name: /Fit the model/ }))
  await wait(2000)
  pointer("pointermove", 500, 350)
  fireEvent.click(screen.getByRole("button", { name: "Projects" }))
  fireEvent.keyDown(window, { key: "Escape" })
  expect(screen.queryByRole("menu")).toBeNull()
  expect(screen.getByTestId("agent-graph-card")).toBeTruthy()
  await wait(100)
  fireEvent.keyDown(window, { key: "Escape" })
  expect(screen.queryByTestId("agent-graph-card")).toBeNull()
  expect(screen.queryByTestId("agent-graph-tip")).toBeNull()
})

test("the card lets the second click of a double click through", async () => {
  show(<AgentGraphView />)
  await wait(2000)
  fireEvent.click(screen.getByRole("button", { name: /Fit the model/ }))
  await wait(2000)
  fireEvent.keyDown(window, { key: "Escape" })
  fireEvent.click(screen.getByRole("button", { name: /Fit the model/ }))
  await wait(2000)
  // A keyboard choice has no second click to wait for.
  expect(screen.getByTestId("agent-graph-card").style.pointerEvents).toBe("")
  pointer("pointerdown", 20, 20)
  pointer("pointerup", 20, 20)
  await wait(1000)
  pointer("pointerdown", 500, 350)
  pointer("pointerup", 500, 350)
  expect(screen.getByTestId("agent-graph-card").style.pointerEvents).toBe("none")
  await wait(1000)
  expect(screen.getByTestId("agent-graph-card").style.pointerEvents).toBe("")
})

test("past sessions are requested only after they are turned on", async () => {
  show(<AgentGraphView />)
  await wait(12_000)
  expect(requests).not.toContain("chat.pastSessions")
  fireEvent.click(screen.getByRole("button", { name: "Past sessions" }))
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Today" }))
  await wait(100)
  expect(requests).toContain("chat.pastSessions")
  expect(nodes()[0]).toContain("1 past session")
})

test("closing the graph stops its requests, timers and drawing", async () => {
  const view = show(<AgentGraphView />)
  await wait(3000)
  const before = { requests: requests.length, drawn: drawn() }
  await wait(6000)
  // It does ask and draw while it is open.
  expect(requests.length).toBeGreaterThan(before.requests)
  expect(drawn()).toBeGreaterThan(before.drawn)
  const canvases = [...document.querySelectorAll("canvas")]
  view.unmount()
  const total = () => canvases.reduce((sum, one) => sum + canvas.of(one).frames, 0)
  const after = { requests: requests.length, drawn: total() }
  await wait(60_000)
  expect({ requests: requests.length, drawn: total() }).toEqual(after)
})

test("a failed request is shown", async () => {
  render(
    <AppProviders
      client={createFakeTrpcClient({ "agents.list": () => [] })}
      queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AgentGraphView />
    </AppProviders>,
  )
  await wait(100)
  expect(screen.getByTestId("agent-graph-error").textContent).toContain("no handler")
})

test("the preview opens the full graph", async () => {
  show(<AgentGraphPreview />)
  await wait(100)
  fireEvent.click(screen.getByRole("button", { name: "Open agent graph" }))
  expect(mocks.navigate).toHaveBeenCalledWith({ to: "/agent-graph" })
})
