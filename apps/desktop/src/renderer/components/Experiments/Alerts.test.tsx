import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { Alerts } from "./Alerts"

test("project alerts opt in and save thresholds only for this project (fixture IPC)", async () => {
  const defaults = { completed: false, failed: false, stalled: false, rules: [] }
  const save = vi.fn((input: unknown) => (input as { settings: unknown }).settings)
  const client = createFakeTrpcClient({
    "science.experiments.alerts": () => defaults,
    "science.experiments.saveAlerts": save,
  })
  const item = {
    id: "trial",
    title: "Trial",
    status: "RUNNING",
    description: "",
    server: "",
    parents: [],
    branch: "",
    commit: "",
    parentBranch: "",
    created: "",
    command: "",
    code: "",
    runs: [],
  }
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <Alerts projectId="sample" item={item} />
    </AppProviders>,
  )
  const failed = await screen.findByRole("checkbox", { name: "Run failed" })
  fireEvent.click(failed)
  fireEvent.click(screen.getByRole("button", { name: "Add threshold" }))
  fireEvent.change(screen.getByLabelText("Metric"), { target: { value: "loss" } })
  fireEvent.change(screen.getByLabelText("Condition"), { target: { value: "below" } })
  fireEvent.change(screen.getByLabelText("Threshold"), { target: { value: "0.3" } })
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Save alerts" }))
  await screen.findByText("Alerts saved")
  expect(save).toHaveBeenCalledWith({
    projectId: "sample",
    settings: { ...defaults, failed: true, rules: [{ metric: "loss", op: "below", value: 0.3 }] },
  })
})
