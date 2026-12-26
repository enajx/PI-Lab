import { QueryClient } from "@tanstack/react-query"
import { render, screen, within } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AttentionProvider, useWaitingAgents } from "../Attention/useAttentionItems"
import * as runtime from "../machines/machineRuntime"
import { MachineScope, type MachineSummary, setMachinesSourceForTests } from "../machines/machines"
import { AppProviders } from "../providers/AppProviders"
import { createFakeTrpcClient } from "../test/fakeTrpcClient"
import { ConnectionStatus } from "../trpc/connectionStatus"
import { ThreadsPanel } from "./ThreadsPanel"

vi.mock("../routes/_shell/-ProjectActivity", () => ({
  useAgentStatus: () => ({
    data: [
      { sessionId: "center", projectId: "p", agentId: "a", state: "working" },
      { sessionId: "hidden", projectId: "q", agentId: "a", state: "working" },
      {
        sessionId: "asking",
        projectId: "p",
        agentId: "a",
        state: "waiting",
        waitingReason: "permission",
      },
      { sessionId: "active", projectId: "p", agentId: "a", state: "working" },
      {
        sessionId: "paused",
        projectId: "p",
        agentId: "a",
        state: "waiting",
        waitingReason: "turn-complete",
      },
    ],
  }),
}))

function permission(sessionId: string) {
  return {
    projectId: "p",
    kind: "agent-waiting",
    link: { to: "agent", sessionId },
    detail: "permission",
    triage: null,
  }
}

test("Threads groups live project sessions like the inbox and excludes the orchestrator", async () => {
  const client = createFakeTrpcClient({
    "attention.list": () => [permission("asking")],
    "sessions.subagents": () => [],
    "agents.list": () => [],
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <AttentionProvider>
        <ThreadsPanel projectId="p" sessionId="center" />
      </AttentionProvider>
    </AppProviders>,
  )
  for (const [name, id] of [
    ["Needs you", /asking/],
    ["Working", /active/],
    ["Idle", /paused/],
  ] as const) {
    expect(
      within(await screen.findByRole("group", { name })).getByRole("button", { name: id }),
    ).toBeTruthy()
  }
  expect(screen.queryByText(/hidden|center/)).toBeNull()
})

const remote = {
  status: new ConnectionStatus(),
  close: async () => {},
  machineId: "remote",
  queryClient: new QueryClient(),
  client: createFakeTrpcClient({
    "attention.list": () => [
      permission("asking"),
      { ...permission("paused"), detail: "turn-complete" },
    ],
    "sessions.subagents": () => [],
    "agents.list": () => [],
  }),
}

/** Read the same list as the footer. */
function Waiting() {
  const waiting = useWaitingAgents()
  return <span>{waiting.length} waiting</span>
}

test("a remote prompt counts once and does not reopen a dismissed local thread with the same IDs (fake tRPC)", async ({
  onTestFinished,
}) => {
  const mock = vi.spyOn(runtime, "machineRuntime").mockReturnValue(remote)
  onTestFinished(() => {
    mock.mockRestore()
  })
  setMachinesSourceForTests(async () => [{ machineId: "remote", name: "Remote" } as MachineSummary])
  onTestFinished(() => setMachinesSourceForTests(async () => []))
  const client = createFakeTrpcClient({
    "attention.list": () => [
      { ...permission("asking"), triage: { dismissed: true, snoozedUntil: null } },
      { ...permission("later"), triage: { dismissed: false, snoozedUntil: Date.now() + 60000 } },
      { kind: "task-review", triage: null },
    ],
    "sessions.subagents": () => [],
    "agents.list": () => [],
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <AttentionProvider>
        <Waiting />
        <div data-testid="local">
          <ThreadsPanel projectId="p" sessionId="center" />
        </div>
        <MachineScope machineId="remote">
          <div data-testid="remote">
            <ThreadsPanel projectId="p" sessionId="center" />
          </div>
        </MachineScope>
      </AttentionProvider>
    </AppProviders>,
  )
  await screen.findByText("1 waiting")
  expect(
    within(screen.getByTestId("remote")).getByRole("group", { name: "Needs you" }).textContent,
  ).toContain("asking")
  expect(within(screen.getByTestId("local")).queryByRole("group", { name: "Needs you" })).toBeNull()
  expect(within(screen.getByTestId("local")).getByRole("button", { name: /asking/ })).toBeTruthy()
})
