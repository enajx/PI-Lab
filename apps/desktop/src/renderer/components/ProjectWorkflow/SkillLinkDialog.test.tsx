import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../test/fakeTrpcClient"
import { ProjectWorkflowControl } from "./ProjectWorkflowControl"

/** Render the Plan research control with a fake client (mocked, not the real IPC boundary). */
function renderPlanResearch(planResearchSkill: string) {
  const run = vi.fn(() => ({ started: true }))
  let editor = { planResearchSkill, autoResearchSkill: "" }
  const updateEditor = vi.fn((input: unknown) => {
    editor = { ...editor, ...(input as typeof editor) }
    return editor
  })
  const handlers: FakeHandlers = {
    "settings.get": () => ({ editor }),
    "settings.updateEditor": updateEditor,
    "workflows.status": () => ({ summary: null, fetchExperiments: null, planResearch: null }),
    "workflows.run": run,
  }
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders client={createFakeTrpcClient(handlers)} queryClient={queryClient}>
      <ProjectWorkflowControl
        projectId="p1"
        projectName="Demo"
        task="plan-research"
        variant="labeled"
        testId="plan-research"
      />
    </AppProviders>,
  )
  /** Resolves once the settings query has data, so the control knows the linked skill. */
  const settingsLoaded = () =>
    waitFor(() =>
      expect(
        queryClient
          .getQueryCache()
          .findAll()
          .some((query) => JSON.stringify(query.queryKey).includes("settings") && query.state.data),
      ).toBe(true),
    )
  return { run, updateEditor, settingsLoaded }
}

test("Plan research with no skill linked asks for the skill in the popup, then runs", async () => {
  const { run, updateEditor, settingsLoaded } = renderPlanResearch("")
  await settingsLoaded()
  fireEvent.click(screen.getByTestId("plan-research"))
  const dialog = await screen.findByTestId("skill-link-dialog")
  expect(dialog.textContent).toContain("Plan research is not linked to a skill yet.")
  expect(dialog.textContent).not.toContain("Settings")
  expect(run).not.toHaveBeenCalled()

  const save = screen.getByTestId<HTMLButtonElement>("skill-link-save")
  expect(save.disabled).toBe(true)
  fireEvent.change(screen.getByTestId("skill-link-input"), { target: { value: " my-plan " } })
  fireEvent.click(save)
  await waitFor(() => expect(screen.queryByTestId("skill-link-dialog")).toBeNull())
  expect(updateEditor).toHaveBeenCalledWith({ planResearchSkill: "my-plan" })
  // Saving only links the skill; the next click runs it.
  expect(run).not.toHaveBeenCalled()
  await waitFor(() => {
    fireEvent.click(screen.getByTestId("plan-research"))
    expect(run).toHaveBeenCalled()
  })
})

test("Change skill… in the button's right-click menu opens the popup with the saved name", async () => {
  const { run, updateEditor, settingsLoaded } = renderPlanResearch("plan-research")
  await settingsLoaded()
  fireEvent.contextMenu(screen.getByTestId("plan-research"))
  fireEvent.click(screen.getByRole("menuitem", { name: "Change skill…" }))
  const input = await screen.findByTestId<HTMLInputElement>("skill-link-input")
  expect(input.value).toBe("plan-research")
  expect(screen.getByTestId("skill-link-dialog").textContent).not.toContain("is not linked")
  // An empty name unlinks the skill.
  fireEvent.change(input, { target: { value: "" } })
  fireEvent.submit(input)
  await waitFor(() => expect(updateEditor).toHaveBeenCalledWith({ planResearchSkill: "" }))
  expect(run).not.toHaveBeenCalled()
})

test("a name that cannot be a skill folder is explained in plain words and not saved", async () => {
  const { updateEditor, settingsLoaded } = renderPlanResearch("")
  await settingsLoaded()
  fireEvent.click(screen.getByTestId("plan-research"))
  const input = await screen.findByTestId<HTMLInputElement>("skill-link-input")
  fireEvent.change(input, { target: { value: "a/b" } })
  expect(screen.getByTestId("skill-link-error").textContent).toBe(
    "Use only letters, digits, dots, dashes and underscores, and do not start with a dot.",
  )
  expect(screen.getByTestId<HTMLButtonElement>("skill-link-save").disabled).toBe(true)
  fireEvent.submit(input)
  expect(updateEditor).not.toHaveBeenCalled()
})

test("a skill that could not be saved keeps the popup open and says why", async () => {
  const { updateEditor, settingsLoaded } = renderPlanResearch("")
  updateEditor.mockImplementation(() => {
    throw new Error("Disk is full")
  })
  await settingsLoaded()
  fireEvent.click(screen.getByTestId("plan-research"))
  fireEvent.change(await screen.findByTestId("skill-link-input"), { target: { value: "plan" } })
  fireEvent.click(screen.getByTestId("skill-link-save"))
  expect((await screen.findByTestId("skill-link-error")).textContent).toContain("Disk is full")
  expect(screen.getByTestId<HTMLInputElement>("skill-link-input").value).toBe("plan")
})

test("a button whose task has no skill to choose has no right-click menu", async () => {
  render(
    <AppProviders
      client={createFakeTrpcClient({
        "settings.get": () => ({ editor: {} }),
        "workflows.status": () => ({ summary: null }),
      })}
      queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ProjectWorkflowControl
        projectId="p1"
        projectName="Demo"
        task="summary"
        variant="labeled"
        testId="summary"
      />
    </AppProviders>,
  )
  fireEvent.contextMenu(screen.getByTestId("summary"))
  expect(screen.queryByRole("menu")).toBeNull()
})

test("Plan research with a linked skill starts the run", async () => {
  const { run, settingsLoaded } = renderPlanResearch("plan-research")
  await settingsLoaded()
  fireEvent.click(await screen.findByTestId("plan-research"))
  await waitFor(() => expect(run).toHaveBeenCalled())
  expect(screen.queryByTestId("skill-link-dialog")).toBeNull()
})

test("a status failure while watching a run shows the error and keeps the log", async () => {
  const status = vi
    .fn()
    .mockReturnValueOnce({ planResearch: { running: true } })
    .mockRejectedValue(new Error("Status disconnected"))
  const client = createFakeTrpcClient({
    "settings.get": () => ({ editor: { planResearchSkill: "plan-research" } }),
    "workflows.status": status,
    "workflows.onOutput": () => ({ kind: "chunk", text: "Reading data" }),
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      <ProjectWorkflowControl
        projectId="p1"
        projectName="Demo"
        task="plan-research"
        variant="labeled"
        testId="plan-research"
      />
    </AppProviders>,
  )
  const control = screen.getByTestId("plan-research")
  await waitFor(() => expect(control.dataset.state).toBe("running"))
  fireEvent.click(control)
  const log = await screen.findByTestId("workflow-activity-log")
  await queryClient.invalidateQueries()
  expect((await screen.findByRole("alert")).textContent).toContain("Status disconnected")
  expect(log.textContent).toContain("Reading data")
})
