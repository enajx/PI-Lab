import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../providers/AppProviders"
import { createFakeTrpcClient } from "../test/fakeTrpcClient"
import { AgentStart, rememberedChoice } from "./AgentStart"

/** Fake the launch and server while exercising the real form and local storage. */
test("keeps project choices local after successful starts and respects earlier shared defaults", async () => {
  localStorage.clear()
  const client = createFakeTrpcClient({
    "agents.startOptions": () => ({
      gitAvailable: true,
      workspaceMode: "main",
      model: "usual",
      effort: null,
      branches: ["topic"],
      currentBranch: "main",
      models: ["usual", "other"],
    }),
  })
  const launch = vi.fn(async () => {})
  const picker = (projectId: string) => (
    <AppProviders client={client}>
      <AgentStart
        key={projectId}
        projectId={projectId}
        agentId="claude-code"
        dialog
        gitAvailable
        autonomous={false}
        onStart={launch}
      >
        {(start, disabled) => (
          <button type="button" disabled={disabled} onClick={start}>
            Start
          </button>
        )}
      </AgentStart>
    </AppProviders>
  )
  const { rerender } = render(picker("first"))
  const value = (field: string) => screen.getByTestId<HTMLSelectElement>(`start-${field}`).value
  const change = (field: string, value: string) =>
    fireEvent.change(screen.getByTestId(`start-${field}`), { target: { value } })
  await screen.findByTestId("start-branch")
  const permission = value("permission")
  change("effort", "high")
  change("permission", "plan")
  change("branch", "topic")
  fireEvent.click(screen.getByTestId("start-worktree"))
  launch.mockRejectedValueOnce(new Error("failed"))
  fireEvent.click(screen.getByText("Start"))
  await waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
  rerender(picker("second"))
  await screen.findByTestId("start-branch")
  expect(value("effort")).toBe("")
  change("effort", "low")
  fireEvent.click(screen.getByText("Start"))
  await waitFor(() => expect(launch).toHaveBeenCalledTimes(2))
  rerender(picker("first"))
  await screen.findByTestId("start-branch")
  expect(value("effort")).toBe("")
  change("effort", "high")
  change("permission", "plan")
  change("branch", "topic")
  fireEvent.click(screen.getByTestId("start-worktree"))
  fireEvent.click(screen.getByText("Start"))
  await waitFor(() => expect(launch).toHaveBeenCalledTimes(3))
  rerender(picker("third"))
  await screen.findByTestId("start-branch")
  expect(value("effort")).toBe("")
  expect(value("permission")).toBe(permission)
  expect(screen.getByTestId<HTMLInputElement>("start-main").checked).toBe(true)
  localStorage.setItem("pi-lab.agentDefaults.local", "worktree")
  localStorage.setItem("pi-lab.agentDefaults.local.claude-code", JSON.stringify({ effort: "high" }))
  rerender(picker("fourth"))
  await screen.findByTestId("start-branch")
  expect(value("effort")).toBe("high")
  expect(value("branch")).toBe("")
  expect(screen.getByTestId<HTMLInputElement>("start-worktree").checked).toBe(true)
  rerender(picker("second"))
  await screen.findByTestId("start-branch")
  expect(value("effort")).toBe("low")
  expect(screen.getByTestId<HTMLInputElement>("start-main").checked).toBe(true)
})

test("saved session choices retain a read-only sandbox but never replay automatic or full access", () => {
  const readOnly = { permissionMode: "default", sandbox: "read-only", approvalPolicy: "on-request" }
  expect(rememberedChoice(rememberedChoice(readOnly))).toMatchObject({ sandbox: "read-only" })
  for (const permissionMode of ["full", "auto", "approve-for-me"])
    expect(rememberedChoice({ permissionMode, model: "example" })).toEqual({ model: "example" })
  expect(
    rememberedChoice({
      permissionMode: "default",
      sandbox: "danger-full-access",
      approvalPolicy: "never",
    }),
  ).toEqual({})
})

/** The old project preference applies only to the model it was saved with. */
test("permissions stay with their model when changing the launch selection", async () => {
  localStorage.clear()
  localStorage.setItem(
    "pi-lab.agentStart.local.project.claude-code",
    JSON.stringify({ model: "first", permissionMode: "plan" }),
  )
  const client = createFakeTrpcClient({
    "agents.startOptions": () => ({
      gitAvailable: true,
      workspaceMode: "main",
      model: "usual",
      effort: null,
      branches: [],
      currentBranch: "main",
      models: ["usual", "first", "second"],
      modelPermissions: { second: "manual" },
    }),
  })
  render(
    <AppProviders client={client}>
      <AgentStart
        projectId="project"
        agentId="claude-code"
        dialog
        gitAvailable
        autonomous={false}
        onStart={vi.fn()}
      >
        {() => null}
      </AgentStart>
    </AppProviders>,
  )
  await screen.findByTestId("start-branch")
  const mode = screen.getByTestId<HTMLSelectElement>("start-permission")
  expect(mode.value).toBe("plan")
  fireEvent.change(mode, { target: { value: "full" } })
  fireEvent.change(screen.getByTestId("start-model"), { target: { value: "usual" } })
  expect(mode.value).toBe("auto")
  fireEvent.change(screen.getByTestId("start-model"), { target: { value: "second" } })
  expect(mode.value).toBe("manual")
})
