import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { Media } from "./Media"

test("experiment media follows run output, streams media and closes stale grants (fixture IPC)", async () => {
  const run = {
    name: "one",
    status: "RUNNING",
    server: "",
    startedAt: 1,
    finishedAt: null,
    mtime: 1,
    duration: null,
    phases: [],
    result: "",
    metrics: [],
    branch: "",
    commit: "",
    command: "",
    code: "",
  }
  const item: ExperimentItem = {
    id: "trial",
    title: "Trial",
    status: "RUNNING",
    description: "",
    parents: [],
    runs: [run, { ...run, name: "two" }],
    server: "local",
    branch: "",
    commit: "",
    parentBranch: "",
    created: "",
    command: "",
    code: "",
  }
  const close = vi.fn()
  const client = createFakeTrpcClient({
    "science.experiments.media": (input) => ({
      files: [
        {
          name: (input as { run: string }).run === "one" ? "first.png" : "second.mp4",
          mtime: 123,
          video: (input as { run: string }).run === "two",
        },
      ],
      truncated: false,
    }),
    "science.experiments.runGpus": () => ({
      active: true,
      samples: [
        {
          at: 123,
          gpus: [{ index: 0, name: "Test GPU", utilization: 45, memUsed: 512, memTotal: 1024 }],
        },
      ],
    }),
    "science.experiments.openRunMedia": (input) => ({
      url: `pi-lab-media://token/${(input as { name: string }).name}`,
    }),
    "science.analysis.closeMedia": close,
    "science.experiments.inspect": (input) => `terminal output ${(input as { run: string }).run}`,
  })
  const { unmount } = render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <Media projectId="p" item={item} />
    </AppProviders>,
  )
  expect((await screen.findByTestId("experiment-media-preview")).getAttribute("src")).toBe(
    "pi-lab-media://token/first.png",
  )
  expect(screen.getByTestId("experiment-run-logs").textContent).toContain("terminal output one")
  expect(await screen.findByText(/Test GPU/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Media run"), { target: { value: "two" } })
  await waitFor(() => expect(screen.getByTestId("experiment-media-preview").tagName).toBe("VIDEO"))
  expect(screen.getByTestId("experiment-run-logs").textContent).toContain("terminal output two")
  expect(close).toHaveBeenCalledWith({ url: "pi-lab-media://token/first.png" })
  unmount()
  await waitFor(() =>
    expect(close).toHaveBeenCalledWith({ url: "pi-lab-media://token/second.mp4" }),
  )
})
