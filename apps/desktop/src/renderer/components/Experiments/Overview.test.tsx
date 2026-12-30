import { QueryClient } from "@tanstack/react-query"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { fireEvent, render, screen, within } from "../../test/render"
import { Overview } from "./Overview"

test("experiment overview searches, filters, sorts and restores project experiments (fixture IPC)", async () => {
  const onOpen = vi.fn()
  const onClose = vi.fn()
  const setArchived = vi.fn()
  const row = {
    projectId: "p",
    project: "Weather",
    id: "a",
    title: "A model",
    status: "RUNNING",
    server: "local",
    runs: 1,
    latest: 1000,
    archived: false,
  }
  const client = createFakeTrpcClient({
    "science.experiments.overview": () => ({
      rows: [
        row,
        {
          ...row,
          id: "b",
          title: "B model",
          projectId: "q",
          project: "Climate",
          latest: 2000,
          status: "FAILED",
        },
        { ...row, id: "c", title: "C model", archived: true },
      ],
      warnings: [],
    }),
    "science.experiments.setExperimentArchived": setArchived,
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <Overview projectId="p" onOpen={onOpen} onClose={onClose} />
    </AppProviders>,
  )
  const table = within(await screen.findByRole("table"))
  const rows = () =>
    table
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.textContent)
  expect(rows()).toHaveLength(2)
  expect(rows()[0]).toContain("B model")
  fireEvent.change(screen.getByLabelText("Sort experiments"), { target: { value: "title" } })
  expect(rows()[0]).toContain("A model")
  const search = screen.getByRole("searchbox")
  fireEvent.change(search, { target: { value: "climate" } })
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toContain("B model")
  fireEvent.change(search, { target: { value: "" } })
  fireEvent.change(screen.getByLabelText("Filter by status"), { target: { value: "RUNNING" } })
  expect(rows()).toHaveLength(1)
  fireEvent.click(table.getByRole("button", { name: "A model" }))
  expect(onOpen).toHaveBeenCalledWith("a")
  expect(onClose).toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Archived" }))
  expect(rows()[0]).toContain("C model")
  fireEvent.click(table.getByRole("button", { name: "Restore C model" }))
  await vi.waitFor(() =>
    expect(setArchived).toHaveBeenCalledWith({ projectId: "p", id: "c", archived: false }),
  )
})
