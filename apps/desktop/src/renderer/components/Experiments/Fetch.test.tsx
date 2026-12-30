import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { Fetch } from "./Fetch"

const item: ExperimentItem = {
  id: "trial",
  title: "Trial",
  status: "RUNNING",
  description: "",
  parents: [],
  runs: [],
  server: "box",
  branch: "",
  commit: "",
  parentBranch: "",
  created: "",
  command: "",
  code: "",
}

test("experiment fetch shows a preview and confirms selected files only (fixture IPC)", async () => {
  const fetchFiles = vi.fn(() => ({ copied: 1, bytes: 9 }))
  const client = createFakeTrpcClient({
    "science.experiments.fetchPreview": () => ({
      sourceKey: "fixture",
      destination: "results/trial",
      skipped: 2,
      files: [
        { path: "run/run.log", bytes: 9 },
        { path: "run/plot.png", bytes: 100 },
      ],
    }),
    "science.experiments.fetchFiles": fetchFiles,
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <Fetch projectId="p" item={item} />
    </AppProviders>,
  )
  fireEvent.click(screen.getByRole("button", { name: "Preview remote files" }))
  await screen.findByText("results/trial")
  expect(fetchFiles).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("checkbox", { name: "run/run.log" }))
  fireEvent.click(screen.getByRole("button", { name: "Fetch selected" }))
  await screen.findByText(/Fetched 1 file/)
  expect(fetchFiles).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "p",
      id: "trial",
      files: ["run/run.log"],
      sourceKey: "fixture",
    }),
  )
})
