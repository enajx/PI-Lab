import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import type { ExperimentItem, ExperimentRun } from "../../../shared/experimentPanel"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { RunComparison } from "./RunComparison"

function run(name: string, config: Record<string, string>): ExperimentRun {
  return {
    name,
    config,
    server: "local",
    status: "COMPLETED",
    startedAt: null,
    finishedAt: null,
    mtime: 0,
    duration: 23,
    phases: [],
    result: "",
    metrics: [{ name: "loss", steps: [1], values: [0.4] }],
    branch: "",
    commit: "",
    command: "",
    code: "",
  }
}
const item: ExperimentItem = {
  id: "trial",
  title: "One",
  status: "COMPLETED",
  description: "",
  parents: [],
  server: "local",
  branch: "",
  commit: "",
  parentBranch: "",
  created: "",
  command: "",
  code: "",
  runs: [
    run("run1", { batch: "16", rate: "0.01", method: "" }),
    run("run2", { batch: "16", rate: "0.02" }),
  ],
}
function comparison() {
  const save = vi.fn(() => [{ run: "run1", tags: ["good", "repeat"], note: "Best so far" }])
  const client = createFakeTrpcClient({
    "science.experiments.annotations": () => [],
    "science.experiments.saveAnnotation": save,
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <RunComparison projectId="project" item={item} />
    </AppProviders>,
  )
  return save
}
test("run comparison filters differing parameters across selected runs and distinguishes empty values from missing ones (fixture IPC)", async () => {
  comparison()
  const config = within(await screen.findByTestId("comparison-config"))
  expect(config.getByText("batch")).toBeTruthy()
  fireEvent.click(screen.getByLabelText("Differences only"))
  expect(config.queryByText("batch")).toBeNull()
  expect(config.getByText("method")).toBeTruthy()
  expect(config.getByText("rate")).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Filter parameters"), { target: { value: "rat" } })
  expect(config.queryByText("method")).toBeNull()
  expect(config.getByText("0.02")).toBeTruthy()
  fireEvent.click(screen.getByLabelText("Compare run2"))
  expect(config.queryByText("0.02")).toBeNull()
})
test("run comparison saves tags and notes for a single run and searches by tag (fixture IPC)", async () => {
  const save = comparison()
  const edit = await screen.findByRole("button", { name: "Edit tags and note for run1" })
  await waitFor(() => expect(edit.hasAttribute("disabled")).toBe(false))
  fireEvent.click(edit)
  fireEvent.change(screen.getByLabelText("Tags (comma-separated)"), {
    target: { value: "good, repeat" },
  })
  fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Best so far" } })
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await screen.findByText("Best so far")
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "project",
      id: "trial",
      run: "run1",
      tags: ["good", "repeat"],
      note: "Best so far",
    }),
  )
  fireEvent.change(screen.getByLabelText("Filter runs"), { target: { value: "repeat" } })
  expect(screen.queryByLabelText("Compare run2")).toBeNull()
  expect(screen.getByLabelText("Compare run1")).toBeTruthy()
})

test("run comparison selects new records after a planned experiment starts (fixture IPC)", async () => {
  const client = createFakeTrpcClient({ "science.experiments.annotations": () => [] })
  const queryClient = new QueryClient()
  function view(experiment: ExperimentItem) {
    return (
      <AppProviders client={client} queryClient={queryClient}>
        <RunComparison projectId="project" item={experiment} />
      </AppProviders>
    )
  }
  const { rerender } = render(view({ ...item, runs: [] }))
  expect(screen.getByText("No runs recorded yet.")).toBeTruthy()
  rerender(view(item))
  expect(within(screen.getByTestId("comparison-config")).getByText("0.02")).toBeTruthy()
})
