import { QueryClient } from "@tanstack/react-query"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { fireEvent, render, screen, within } from "../../test/render"
import { ExperimentDetail, ExperimentsList } from "./Experiments"

const run = {
  name: "new",
  status: "RUNNING",
  server: "worker",
  duration: 76,
  phases: ["train", "evaluate"],
  metrics: [{ name: "loss", steps: [1, 2], values: [4, 1.5] }],
  commit: "abc1234",
  command: "train --steps 4",
}
const trial = {
  title: "Trial with more steps",
  id: "trial",
  status: "RUNNING",
  server: "worker",
  description: "Longer training",
  parents: ["base"],
  runs: [run, { ...run, name: "previous", status: "COMPLETED", result: "score 0.9" }],
  branch: "four-steps",
  parentBranch: "main",
}
const panel = {
  experiments: [trial, { ...trial, title: "Baseline", id: "base", parents: [] }],
  warnings: [],
  resultsFolder: "results",
}

test("experiment list opens the selected experiment and reports incomplete results (fixture IPC)", async () => {
  const onOpen = vi.fn()
  const client = createFakeTrpcClient({
    "science.experiments.panel": () => ({ ...panel, warnings: ["Snapshot unavailable"] }),
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <ExperimentsList projectId="project" onOpen={onOpen} />
    </AppProviders>,
  )
  fireEvent.click(await screen.findByRole("button", { name: /^trial/ }))
  expect(onOpen).toHaveBeenCalledWith("trial")
  expect(screen.queryByText("Trial with more steps")).toBeNull()
  expect(screen.getByTestId("experiment-warnings").textContent).toContain("Snapshot unavailable")
  fireEvent.contextMenu(screen.getByTestId("experiment-row-trial"))
  fireEvent.click(screen.getByRole("menuitem", { name: "Open" }))
  expect(onOpen).toHaveBeenCalledTimes(2)
})

test("experiment detail shows latest values, history and lineage and requests logs on demand (fixture IPC)", async () => {
  const onOpen = vi.fn()
  const inspect = vi.fn(() => "training started")
  const client = createFakeTrpcClient({
    "science.experiments.panel": () => ({
      ...panel,
      experiments: [{ ...trial, status: "PLANNED", server: "Local Codex and worker" }],
    }),
    "science.experiments.inspect": inspect,
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <ExperimentDetail projectId="project" id="trial" onOpen={onOpen} />
    </AppProviders>,
  )
  const detail = within(await screen.findByTestId("experiment-detail"))
  expect(await detail.findByText("Longer training")).toBeTruthy()
  expect(detail.getByRole("heading", { name: "trial" })).toBeTruthy()
  expect(detail.getByText("Trial with more steps")).toBeTruthy()
  expect(detail.getByTestId("experiment-value-loss").textContent).toBe("1.5")
  expect(detail.getByText("PLANNED")).toBeTruthy()
  expect(within(detail.getByTestId("experiment-history")).getByText("RUNNING")).toBeTruthy()
  expect(detail.getByText("worker")).toBeTruthy()
  expect(detail.getByText("evaluate")).toBeTruthy()
  expect(detail.getByText("train --steps 4")).toBeTruthy()
  expect(within(detail.getByTestId("experiment-history")).getByText("score 0.9")).toBeTruthy()
  expect(inspect).not.toHaveBeenCalled()
  fireEvent.click(detail.getByRole("button", { name: "Logs" }))
  expect(await detail.findByText("training started")).toBeTruthy()
  expect(inspect).toHaveBeenCalledWith(
    expect.objectContaining({ id: "trial", run: "new", kind: "Logs" }),
  )
  fireEvent.click(detail.getByRole("button", { name: /base/i }))
  expect(onOpen).toHaveBeenCalledWith("base")
})

test("a NaN reading does not leave a previous good value beside the live curve", async () => {
  const client = createFakeTrpcClient({
    "science.experiments.panel": () => ({
      ...panel,
      experiments: [
        { ...trial, runs: [{ ...run, metrics: [{ ...run.metrics[0], hasNaN: true }] }] },
      ],
    }),
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <ExperimentDetail projectId="project" id="trial" onOpen={vi.fn()} />
    </AppProviders>,
  )
  expect((await screen.findByTestId("experiment-value-loss")).textContent).toBe("NaN")
})
