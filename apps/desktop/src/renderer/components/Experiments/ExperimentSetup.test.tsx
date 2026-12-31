import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../test/fakeTrpcClient"
import { ExperimentSetup } from "./ExperimentSetup"

const defaults = { runsFile: null, resultsFolder: null, structure: null }

/** Open project settings against a fake IPC server. */
async function openSetup(handlers: FakeHandlers): Promise<void> {
  const client = createFakeTrpcClient({
    "science.experiments.setup": () => defaults,
    ...handlers,
  })
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: 30_000, retry: false } },
  })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      <ExperimentSetup projectId="p1" />
    </AppProviders>,
  )
  fireEvent.click(screen.getByRole("button", { name: "Experiment settings" }))
  await screen.findByLabelText("Experiments file")
}

test("reviews discovered paths before applying them, and keeps the structure the user chose", async () => {
  const save = vi.fn(() => defaults)
  await openSetup({
    "science.experiments.setup": () => ({ ...defaults, structure: "flat" }),
    "science.experiments.discoverSetup": () => ({
      runsFile: "notes/runs.md",
      resultsFolder: "outputs",
      details: "TSV files with step and loss",
    }),
    "science.experiments.saveSetup": save,
  })
  fireEvent.click(screen.getByRole("button", { name: "Find with agent" }))
  await screen.findByText("TSV files with step and loss")
  expect(screen.getByDisplayValue("notes/runs.md")).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText("Results folder"), { target: { value: "outputs/new" } })
  fireEvent.click(screen.getByRole("button", { name: "Apply suggestion" }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      projectId: "p1",
      runsFile: "notes/runs.md",
      resultsFolder: "outputs/new",
      structure: "flat",
    }),
  )
})

test("keeps manual project paths editable if the experiment template already exists", async () => {
  const save = vi.fn(() => defaults)
  await openSetup({
    "science.experiments.createTemplate": async () => {
      throw new Error("EXPERIMENTS.md exists")
    },
    "science.experiments.saveSetup": save,
  })
  fireEvent.click(screen.getByRole("button", { name: "Create template" }))
  await screen.findByText("EXPERIMENTS.md exists")
  expect(save).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText("Experiments file"), { target: { value: "local.md" } })
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({ ...defaults, projectId: "p1", runsFile: "local.md" }),
  )
})

test("reopening experiment settings shows paths just changed in Analysis", async () => {
  let folder = "measurements"
  await openSetup({
    "science.experiments.setup": () => ({ ...defaults, resultsFolder: folder }),
  })
  expect(screen.getByDisplayValue(folder)).toBeTruthy()
  const toggle = screen.getByRole("button", { name: "Experiment settings" })
  fireEvent.click(toggle)
  folder = "latest"
  fireEvent.click(toggle)
  await screen.findByDisplayValue(folder)
})

test("project wrapper choices survive agent discovery without being set by the agent (fixture IPC)", async () => {
  const save = vi.fn(() => defaults)
  await openSetup({
    "science.experiments.setup": () => ({ ...defaults, experimentWrapper: false }),
    "science.experiments.discoverSetup": () => ({
      runsFile: null,
      resultsFolder: null,
      details: "CSV data",
      experimentWrapper: false,
    }),
    "science.experiments.saveSetup": save,
  })
  const wrapper = screen.getByLabelText<HTMLSelectElement>("Experiment wrapper")
  expect(wrapper.value).toBe("disabled")
  expect([...wrapper.options].map((option) => option.textContent)).toEqual([
    "Use global setting",
    "Enabled",
    "Disabled",
  ])
  fireEvent.change(wrapper, { target: { value: "enabled" } })
  fireEvent.click(screen.getByRole("button", { name: "Find with agent" }))
  await screen.findByText("CSV data")
  expect(wrapper.value).toBe("enabled")
  fireEvent.click(screen.getByRole("button", { name: "Apply suggestion" }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({ ...defaults, experimentWrapper: true, projectId: "p1" }),
  )
})

test("project wrapper applies when creating a template and optional enhancements show a copyable agent prompt (fixture IPC)", async () => {
  const create = vi.fn(() => defaults)
  await openSetup({
    "science.experiments.setup": () => ({
      ...defaults,
      enhancementSkillPath: "skills/enhancement/SKILL.md",
    }),
    "science.experiments.createTemplate": create,
  })
  fireEvent.click(screen.getByText("Optional code changes"))
  expect(screen.getByLabelText<HTMLTextAreaElement>("Agent prompt").value).toContain(
    "skills/enhancement/SKILL.md",
  )
  fireEvent.change(screen.getByLabelText("Experiment wrapper"), { target: { value: "enabled" } })
  fireEvent.click(screen.getByRole("button", { name: "Create template" }))
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith({ projectId: "p1", experimentWrapper: true }),
  )
})
