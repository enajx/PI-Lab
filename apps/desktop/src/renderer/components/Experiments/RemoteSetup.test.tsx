import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../../providers/AppProviders"
import { createFakeTrpcClient } from "../../test/fakeTrpcClient"
import { RemoteSetup } from "./RemoteSetup"

test("PI Lab experiment hosts are only enabled after explicitly saving remote settings (fixture IPC)", async () => {
  const save = vi.fn(() => ({ hosts: [], aliases: [] }))
  const client = createFakeTrpcClient({
    "science.experiments.remoteSetup": () => ({
      hosts: [],
      aliases: ["training"],
      defaultRepo: "example",
    }),
    "science.experiments.saveRemoteSetup": save,
  })
  render(
    <AppProviders client={client} queryClient={new QueryClient()}>
      <RemoteSetup projectId="p1" />
    </AppProviders>,
  )
  fireEvent.click(screen.getByText("Remote monitoring"))
  fireEvent.click(await screen.findByRole("button", { name: "Add host" }))
  fireEvent.change(screen.getByLabelText("SSH host"), { target: { value: "training" } })
  fireEvent.change(screen.getByLabelText("Scheduler"), { target: { value: "slurm" } })
  fireEvent.change(screen.getByLabelText("Scratch project folder"), {
    target: { value: "/scratch/{job}/repo" },
  })
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Save hosts" }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      projectId: "p1",
      hosts: [
        {
          name: "training",
          ssh: "training",
          scheduler: "slurm",
          repo: "example",
          scratch: "/scratch/{job}/repo",
        },
      ],
    }),
  )
})
