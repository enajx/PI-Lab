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

test.each([
  "pi",
  "omp",
])("%s Chat offers thinking and only supported permission modes", async (agentId) => {
  const launch = vi.fn(async () => {})
  const client = createFakeTrpcClient({
    "agents.startOptions": () => ({
      gitAvailable: false,
      workspaceMode: "main",
      chatModes: agentId === "pi" ? ["default"] : ["default", "manual"],
      model: "custom",
      effort: null,
      models: [],
      modelPermissions: {},
    }),
  })
  render(
    <AppProviders client={client}>
      <AgentStart
        projectId="example"
        agentId={agentId}
        dialog
        gitAvailable={false}
        autonomous={false}
        onStart={launch}
      >
        {(start, disabled) => (
          <button type="button" disabled={disabled} onClick={start}>
            Start
          </button>
        )}
      </AgentStart>
    </AppProviders>,
  )
  fireEvent.click(await screen.findByText("Chat"))
  expect(screen.getByTestId<HTMLInputElement>("start-model").value).toBe("custom")
  const permissions = screen.queryByTestId<HTMLSelectElement>("start-permission")
  if (agentId === "pi") {
    expect(permissions).toBeNull()
    expect(screen.getByText(/may run commands without asking/)).toBeTruthy()
  } else {
    expect(Array.from(permissions?.options ?? [], (option) => option.text)).toEqual([
      "CLI default",
      "Manual",
      "Bypass permissions",
    ])
    expect(permissions?.value).toBe("default")
    fireEvent.change(screen.getByTestId("start-permission"), { target: { value: "manual" } })
  }
  fireEvent.change(screen.getByTestId("start-effort"), { target: { value: "high" } })
  fireEvent.click(screen.getByText("Start"))
  await waitFor(() =>
    expect(launch).toHaveBeenCalledWith(
      "main",
      expect.objectContaining({
        effort: "high",
        sessionMode: "chat",
        permissionMode: agentId === "pi" ? "default" : "manual",
      }),
    ),
  )
})

test.each([
  { agentId: "pi", dialog: true },
  { agentId: "omp", dialog: false },
])("$agentId hides and omits saved effort for a provider without reasoning", async ({
  agentId,
  dialog,
}) => {
  const launch = vi.fn(async () => {})
  const client = createFakeTrpcClient({
    "agents.startOptions": () => ({
      gitAvailable: false,
      model: "custom",
      models: [],
      effort: "high",
      effortSupported: false,
      chatModes: ["default"],
    }),
  })
  render(
    <AppProviders client={client}>
      <AgentStart
        projectId="provider"
        agentId={agentId}
        dialog={dialog}
        gitAvailable={false}
        autonomous={false}
        onStart={launch}
      >
        {(start, disabled) => (
          <button type="button" disabled={disabled} onClick={start}>
            Start
          </button>
        )}
      </AgentStart>
    </AppProviders>,
  )
  await waitFor(() =>
    expect(screen.getByTestId<HTMLInputElement>("start-model").value).toBe("custom"),
  )
  expect(screen.queryByTestId("start-effort")).toBeNull()
  if (dialog) {
    fireEvent.click(screen.getByText("Chat"))
    expect(screen.queryByTestId("start-effort")).toBeNull()
  }
  fireEvent.click(screen.getByText("Start"))
  await waitFor(() =>
    expect(launch).toHaveBeenCalledWith("main", expect.objectContaining({ effort: null })),
  )
})

/** Render the New session fields for one agent, with synthetic start options. */
async function openPicker(agentId: string, options: Record<string, unknown>) {
  const launch = vi.fn(async () => {})
  const client = createFakeTrpcClient({
    "agents.startOptions": () => ({
      gitAvailable: true,
      workspaceMode: "main",
      model: null,
      effort: null,
      branches: ["main"],
      currentBranch: "main",
      models: [],
      modelsError: null,
      modelPermissions: {},
      ...options,
    }),
  })
  render(
    <AppProviders client={client}>
      <AgentStart
        projectId="project"
        agentId={agentId}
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
    </AppProviders>,
  )
  await screen.findByTestId("start-branch")
  const field = (name: string) => screen.getByTestId<HTMLSelectElement>(`start-${name}`)
  return {
    launch,
    field,
    texts: (name: string) => Array.from(field(name).options, (option) => option.text),
    choose: (name: string, text: string) => {
      const option = Array.from(field(name).options).find((item) => item.text === text)
      if (!option) throw new Error(`No option ${text}`)
      fireEvent.change(field(name), { target: { value: option.value } })
    },
    start: () => fireEvent.click(screen.getByText("Start")),
  }
}

test("the model is always a list, with saved models and a visible note when the list fails", async () => {
  localStorage.clear()
  localStorage.setItem(
    "pi-lab.agentStart.local.project.claude-code",
    JSON.stringify({ model: "claude-opus-4-8", effort: null }),
  )
  const picker = await openPicker("claude-code", { modelsError: "timed out" })
  expect(picker.field("model").tagName).toBe("SELECT")
  expect(picker.texts("model")).toEqual(["Settings default", "Opus 4.8", "Custom"])
  expect(picker.field("model").value).toBe("claude-opus-4-8")
  expect(screen.queryByTestId("start-custom-model")).toBeNull()
  expect(screen.getByText(/Could not read this agent's model list/).title).toBe("timed out")
  picker.choose("model", "Settings default")
  expect(picker.texts("model")).toContain("Opus 4.8")
  picker.choose("model", "Custom")
  fireEvent.change(screen.getByTestId("start-custom-model"), { target: { value: "typed" } })
  picker.start()
  await waitFor(() =>
    expect(picker.launch).toHaveBeenCalledWith("main", expect.objectContaining({ model: "typed" })),
  )
})

test("the current branch is listed once", async () => {
  localStorage.clear()
  localStorage.setItem("pi-lab.agentStart.local.project.branch", "main")
  const picker = await openPicker("claude-code", {})
  expect(picker.texts("branch")).toEqual(["Current branch main"])
  expect(picker.field("branch").value).toBe("")
})

test("models that name their effort are split into model and effort", async () => {
  localStorage.clear()
  // Saved before the split: the model says medium while the effort says high.
  localStorage.setItem(
    "pi-lab.agentStart.local.project.gemini",
    JSON.stringify({ model: "neon-medium", effort: "high" }),
  )
  const picker = await openPicker("gemini", {
    models: ["neon-high", "neon-medium", "carbon-low", "carbon-high", "plain"],
    modelLabels: {
      "neon-high": "Neon (High)",
      "neon-medium": "Neon (Medium)",
      "carbon-low": "Carbon (Low)",
      "carbon-high": "Carbon (High)",
      plain: "Plain",
    },
  })
  expect(picker.texts("model")).toEqual(["Settings default", "Neon", "Carbon", "Plain", "Custom"])
  expect(picker.field("model").selectedOptions[0]?.text).toBe("Neon")
  expect(picker.texts("effort")).toEqual(["medium", "high"])
  expect(picker.field("effort").value).toBe("medium")
  const started = async (count: number, choice: { model: string; effort: string | null }) => {
    picker.start()
    await waitFor(() => expect(picker.launch).toHaveBeenCalledTimes(count))
    expect(picker.launch).toHaveBeenLastCalledWith("main", expect.objectContaining(choice))
  }
  await started(1, { model: "neon-medium", effort: null })
  fireEvent.change(picker.field("permission"), { target: { value: "plan" } })
  picker.choose("effort", "high")
  expect(picker.field("permission").value).toBe("plan")
  await started(2, { model: "neon-high", effort: null })
  picker.choose("model", "Carbon")
  expect(picker.texts("effort")).toEqual(["low", "high"])
  await started(3, { model: "carbon-high", effort: null })
  picker.choose("model", "Plain")
  picker.choose("effort", "max")
  await started(4, { model: "plain", effort: "max" })
})
