import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { QueryClient } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { AppProviders } from "../../../../providers/AppProviders"
import { createFakeTrpcClient } from "../../../../test/fakeTrpcClient"
import { TasksSection } from "./TasksSection"

/** Settings > Tasks with a fake tRPC server (mocked); tests/e2e/tasks.spec.ts covers the real app. */
afterEach(() => cleanup())

test("Resources are written as saves the task resource style", async () => {
  const update = vi.fn(() => ({ ...DEFAULT_EDITOR_SETTINGS, taskResourceStyle: "tag" }))
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders
      client={createFakeTrpcClient({
        "settings.get": () => ({ editor: DEFAULT_EDITOR_SETTINGS }),
        "settings.updateEditor": update,
      })}
      queryClient={queryClient}
    >
      <TasksSection />
    </AppProviders>,
  )
  const select = (await screen.findByLabelText("Resources are written as")) as HTMLSelectElement
  expect(select.value).toBe("list")
  fireEvent.change(select, { target: { value: "tag" } })
  await waitFor(() => expect(update).toHaveBeenCalledWith({ taskResourceStyle: "tag" }))
})

test("Open tasks in shows the saved choice and saves a new one", async () => {
  let mode: "panel" | "popup" = "popup"
  const update = vi.fn((input: unknown) => {
    const patch = input as { taskViewMode?: "panel" | "popup" }
    if (patch.taskViewMode) mode = patch.taskViewMode
    return { ...DEFAULT_EDITOR_SETTINGS, taskViewMode: mode }
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders
      client={createFakeTrpcClient({
        "settings.get": () => ({ editor: { ...DEFAULT_EDITOR_SETTINGS, taskViewMode: mode } }),
        "settings.updateEditor": update,
      })}
      queryClient={queryClient}
    >
      <TasksSection />
    </AppProviders>,
  )
  const select = (await screen.findByLabelText("Open tasks in")) as HTMLSelectElement
  await waitFor(() => expect(select.value).toBe("popup"))
  fireEvent.change(select, { target: { value: "panel" } })
  await waitFor(() => expect(update).toHaveBeenCalledWith({ taskViewMode: "panel" }))
  await waitFor(() => expect(select.value).toBe("panel"))
})

test("Open Tasks in a new window shows the saved choice and saves a new one", async () => {
  let show = false
  const update = vi.fn((input: unknown) => {
    const patch = input as { showTasksWindowButton?: boolean }
    if (patch.showTasksWindowButton !== undefined) show = patch.showTasksWindowButton
    return { ...DEFAULT_EDITOR_SETTINGS, showTasksWindowButton: show }
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders
      client={createFakeTrpcClient({
        "settings.get": () => ({
          editor: { ...DEFAULT_EDITOR_SETTINGS, showTasksWindowButton: show },
        }),
        "settings.updateEditor": update,
      })}
      queryClient={queryClient}
    >
      <TasksSection />
    </AppProviders>,
  )
  const toggle = await screen.findByRole("switch", { name: "Show Open in new window in Tasks" })
  expect(toggle.getAttribute("aria-checked")).toBe("false")
  fireEvent.click(toggle)
  await waitFor(() => expect(update).toHaveBeenCalledWith({ showTasksWindowButton: true }))
})

test("Shown on rows and cards saves the default fields of every project", async () => {
  const update = vi.fn(() => DEFAULT_EDITOR_SETTINGS)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders
      client={createFakeTrpcClient({
        "settings.get": () => ({
          editor: { ...DEFAULT_EDITOR_SETTINGS, taskDisplayFields: ["id", "columnTodo"] },
        }),
        "settings.updateEditor": update,
      })}
      queryClient={queryClient}
    >
      <TasksSection />
    </AppProviders>,
  )
  const fields = await screen.findByTestId("settings-task-display")
  await waitFor(() => expect(fields.querySelector('[aria-pressed="true"]')?.textContent).toBe("ID"))
  expect(
    within(fields).getByRole("button", { name: "Git issue" }).getAttribute("aria-pressed"),
  ).toBe("false")
  fireEvent.click(screen.getByRole("button", { name: "Owner" }))
  // The board columns saved with the list are kept.
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith({ taskDisplayFields: ["id", "owner", "columnTodo"] }),
  )
})
