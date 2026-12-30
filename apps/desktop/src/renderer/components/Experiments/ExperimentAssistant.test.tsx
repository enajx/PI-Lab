import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { ExperimentAssistant } from "./ExperimentAssistant"

test("experiment assistant shows evidence and asks a follow-up with only this conversation (fixture IPC)", async () => {
  const answer = "Run 2 has the smallest loss."
  const ask = vi.fn(() => ({
    answer,
    agentId: "codex",
    metric: "loss",
    stat: "last",
    chart: null,
    evidence: [
      { name: "run2", value: 0.125, status: "COMPLETED", steps: [], values: [] },
      { name: "run1", value: null, hasNaN: true, status: "FAILED", steps: [], values: [] },
    ],
    included: 2,
    total: 2,
    truncated: false,
    warnings: [],
  }))
  const client = createFakeTrpcClient({ "science.experiments.askExperiment": ask })
  const item = {
    id: "trial",
    title: "Trial",
    status: "RUNNING",
    description: "",
    parents: [],
    runs: [],
    server: "",
    branch: "",
    commit: "",
    parentBranch: "",
    created: "",
    command: "",
    code: "",
  }
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <ExperimentAssistant projectId="project" item={item} />
    </AppProviders>,
  )
  const input = screen.getByLabelText("Ask about this experiment")
  const submit = screen.getByRole("button", { name: "Ask" })
  function send(question: string) {
    fireEvent.change(input, { target: { value: question } })
    fireEvent.click(submit)
  }
  send("Lowest loss?")
  await screen.findByText(answer)
  expect(screen.getByText("0.125")).toBeTruthy()
  expect(screen.getByText("NaN")).toBeTruthy()
  send("What about accuracy?")
  await waitFor(() =>
    expect(ask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: "trial",
        projectId: "project",
        history: [{ question: "Lowest loss?", answer }],
      }),
    ),
  )
})
