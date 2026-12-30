import { QueryClient } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { TRPCClientError } from "@trpc/client"
import { afterEach, expect, test, vi } from "vitest"
import type { AppRouter } from "../../../../../main/trpc/appRouter"
import * as runtime from "../../../../machines/machineRuntime"
import {
  type MachineSummary,
  setDeviceSettingsSourceForTests,
  setMachinesSourceForTests,
} from "../../../../machines/machines"
import { AppProviders } from "../../../../providers/AppProviders"
import { createFakeTrpcClient } from "../../../../test/fakeTrpcClient"
import { ConnectionStatus } from "../../../../trpc/connectionStatus"
import { AddMachineForm, MachinesSection } from "./MachinesSection"

const addMachine = vi.hoisted(() => vi.fn())

vi.mock("../../../../trpc/client", () => ({
  desktopIpc: () => ({
    desktop: {
      machines: {
        behindPolicy: { query: () => Promise.resolve("ask") },
        sshHosts: { query: () => Promise.reject(new Error("EACCES: permission denied")) },
        addProgress: { query: () => Promise.resolve(null) },
        add: { mutate: addMachine },
      },
    },
  }),
}))

afterEach(() =>
  setDeviceSettingsSourceForTests(async () => ({
    localServer: "always",
    defaultMachine: null,
    multiMachine: false,
  })),
)

/** Mocked IPC: a failed read of ~/.ssh/config shows a notice and leaves the SSH host field usable. */
test("a failed read of the ssh config hosts shows an error notice", async () => {
  setDeviceSettingsSourceForTests(async () => ({
    localServer: "always",
    defaultMachine: null,
    multiMachine: true,
  }))
  const client = createFakeTrpcClient({ "server.devices.list": () => [] })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      <MachinesSection />
    </AppProviders>,
  )
  const error = await screen.findByTestId("settings-add-machine-hosts-error")
  expect(error.getAttribute("role")).toBe("alert")
  expect(error.textContent).toBe("Could not read ~/.ssh/config: EACCES: permission denied")
  expect(screen.getByTestId("settings-add-machine-host").hasAttribute("disabled")).toBe(false)
  queryClient.clear()
})

const GPU: MachineSummary = {
  machineId: "gpu",
  name: "Gpu",
  sshHost: "gpu",
  addedAt: 0,
  state: "connected",
  error: null,
  version: "0.9.0",
  startAtBootCommand: null,
  updateAvailable: false,
  updating: false,
  updateError: null,
  updateProgress: null,
}

/** Fill in and submit the Add machine form for a cluster's login node (mocked IPC and server). */
async function addLoginNode(addToCluster: (input: unknown) => unknown, unsupported: string | null) {
  addMachine.mockReset()
  addMachine.mockResolvedValueOnce({ kind: "login-node", unsupported })
  const onAdded = vi.fn()
  const client = createFakeTrpcClient({ "science.cluster.addMachine": addToCluster })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      <AddMachineForm initialHost="hpc" onAdded={onAdded} />
    </AppProviders>,
  )
  fireEvent.click(screen.getByTestId("settings-add-machine-submit"))
  const choice = await screen.findByTestId("settings-login-node")
  expect(addMachine).toHaveBeenCalledWith({
    sshHost: "hpc",
    name: "hpc",
    installOnLoginNode: false,
  })
  expect(choice.textContent).toContain("do not allow programs that keep running")
  expect(choice.textContent).toContain("cannot control the session from your phone")
  expect(onAdded).not.toHaveBeenCalled()
  return { onAdded }
}

test("a cluster's login node can be used for experiments only: it goes to the Cluster page", async () => {
  const addToCluster = vi.fn((_input: unknown) => ({}))
  const { onAdded } = await addLoginNode(addToCluster, null)
  fireEvent.click(screen.getByTestId("settings-login-node-experiments"))
  const done = await screen.findByTestId("settings-login-node-added")
  expect(done.textContent).toContain("hpc")
  expect(addToCluster).toHaveBeenCalledWith({ host: "hpc", label: "hpc" })
  expect(addMachine).toHaveBeenCalledTimes(1)
  expect(onAdded).not.toHaveBeenCalled()
})

test("a login node that is on the Cluster page already is fine; other errors show", async () => {
  const message = "Machine already exists: hpc"
  const conflict = new TRPCClientError<AppRouter>(message, {
    result: { error: { code: -32009, message, data: { code: "CONFLICT", httpStatus: 409 } } },
  })
  const addToCluster = vi.fn<(input: unknown) => unknown>()
  addToCluster.mockRejectedValueOnce(new Error("The database is locked"))
  addToCluster.mockRejectedValueOnce(conflict)
  await addLoginNode(addToCluster, null)
  fireEvent.click(screen.getByTestId("settings-login-node-experiments"))
  expect((await screen.findByTestId("settings-login-node-error")).textContent).toContain(
    "The database is locked",
  )
  fireEvent.click(screen.getByTestId("settings-login-node-experiments"))
  expect(await screen.findByTestId("settings-login-node-added")).toBeTruthy()
})

test("Install anyway installs the server on a login node", async () => {
  const { onAdded } = await addLoginNode(() => ({}), null)
  addMachine.mockResolvedValueOnce({ kind: "added", machine: GPU })
  fireEvent.click(screen.getByTestId("settings-login-node-install"))
  await waitFor(() => expect(onAdded).toHaveBeenCalledWith(GPU))
  expect(addMachine).toHaveBeenLastCalledWith({
    sshHost: "hpc",
    name: "hpc",
    installOnLoginNode: true,
  })
  expect(screen.queryByTestId("settings-login-node")).toBeNull()
})

test("a Linux machine that will not start the server at boot shows the command to run", async ({
  onTestFinished,
}) => {
  const command = "sudo loginctl enable-linger ada"
  setDeviceSettingsSourceForTests(async () => ({
    localServer: "always",
    defaultMachine: null,
    multiMachine: true,
  }))
  setMachinesSourceForTests(async () => [{ ...GPU, startAtBootCommand: command }])
  onTestFinished(() => setMachinesSourceForTests(async () => []))
  // A connected machine whose server answers nothing.
  const connection = vi.spyOn(runtime, "machineRuntime").mockReturnValue({
    machineId: GPU.machineId,
    status: new ConnectionStatus(),
    client: createFakeTrpcClient({}),
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    close: async () => undefined,
  })
  onTestFinished(() => connection.mockRestore())
  const client = createFakeTrpcClient({ "server.devices.list": () => [] })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders client={client} queryClient={queryClient}>
      <MachinesSection />
    </AppProviders>,
  )
  const warning = await screen.findByTestId("settings-machine-boot-warning")
  expect(warning.textContent).toContain("stops when you log out")
  expect(warning.querySelector("code")?.textContent).toBe(command)
  queryClient.clear()
})

test("a login node the server cannot run on offers experiments only, with the reason", async () => {
  await addLoginNode(() => ({}), "it has glibc 2.28")
  expect(screen.getByTestId("settings-login-node").textContent).toContain("it has glibc 2.28")
  expect(screen.queryByTestId("settings-login-node-install")).toBeNull()
  expect(screen.getByTestId("settings-login-node-experiments")).toBeTruthy()
})
