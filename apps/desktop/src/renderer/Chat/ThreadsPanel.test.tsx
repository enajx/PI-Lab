import { QueryClient } from "@tanstack/react-query"
import { render, screen, within } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../providers/AppProviders"
import { createFakeTrpcClient } from "../test/fakeTrpcClient"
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

test("Threads groups live project sessions like the inbox and excludes the orchestrator", async () => {
  const client = createFakeTrpcClient({ "sessions.subagents": () => [], "agents.list": () => [] })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <ThreadsPanel projectId="p" sessionId="center" />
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
