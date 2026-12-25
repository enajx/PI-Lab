import { QueryClient } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, test, vi } from "vitest"
import { setInterfaceLanguage } from "../../../../../i18n/language"
import { WindowNoticeArea } from "../../../../../notifications/WindowNotice"
import { AppProviders } from "../../../../../providers/AppProviders"
import { createFakeTrpcClient, type FakeHandlers } from "../../../../../test/fakeTrpcClient"
import { AutomationsView } from "./AutomationsView"

/**
 * Component tests for the Workflows view: jsdom + a fake tRPC
 * client. The view renders plain DOM and the hand-authored UI primitives, so we
 * assert structure and the wiring of the enable toggle / create flow — never
 * copy text or shadcn classes.
 */

function renderView(handlers: FakeHandlers, activation?: { workflowId: string; runId: string }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client = createFakeTrpcClient({
    "caffeine.status": () => ({ mode: "off", scope: "system-only", held: false }),
    ...handlers,
  })
  return render(
    <AppProviders client={client} queryClient={queryClient}>
      <WindowNoticeArea>
        <AutomationsView activation={activation} />
      </WindowNoticeArea>
    </AppProviders>,
  )
}

function automation(overrides: Record<string, unknown> = {}) {
  return {
    id: "a1",
    name: "Nightly",
    agentId: "claude-code",
    executionMode: "interactive",
    projectId: "p1",
    recurrenceRule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
    scheduleSummary: "Daily at 9:00 AM",
    timezone: "UTC",
    enabled: true,
    nextRunAt: Date.now() + 3_600_000,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

const baseHandlers: FakeHandlers = {
  "projects.list": () => [{ id: "p1", name: "Repo", repoPath: "/tmp/repo" }],
  "agents.list": () => [{ id: "claude-code", label: "Claude Code" }],
  "automations.listRuns": () => [],
}

describe("AutomationsView", () => {
  test("translates the routine empty state after a language change", async () => {
    renderView({ ...baseHandlers, "automations.list": () => [] })
    await screen.findByTestId("automations-empty")
    act(() => setInterfaceLanguage("es"))
    expect(screen.getByText("Todavía no hay rutinas")).toBeTruthy()
    act(() => setInterfaceLanguage("en"))
  })

  test("renders the empty state when there are no automations", async () => {
    renderView({ ...baseHandlers, "automations.list": () => [] })
    await waitFor(() => {
      expect(screen.getByTestId("automations-empty")).toBeTruthy()
    })
    const caffeine = screen.getByTestId("caffeine-control")
    expect(caffeine).toBeTruthy()
    expect(caffeine.parentElement?.lastElementChild).toBe(caffeine)
    const title = screen.getByRole("heading", { level: 1, name: "Routines" })
    expect(title.className).not.toMatch(/font-(semibold|bold|medium)/)
    expect(title.className).toContain("text-sm")
  })

  test("renders a row per automation with its schedule summary and next run", async () => {
    renderView({
      ...baseHandlers,
      "automations.list": () => [
        automation({ id: "a1", name: "Nightly" }),
        automation({ id: "a2", name: "Hourly sweep", scheduleSummary: "Hourly" }),
      ],
    })

    await waitFor(() => {
      expect(screen.getAllByTestId("automation-row")).toHaveLength(2)
    })
    const names = screen.getAllByTestId("automation-name").map((el) => el.textContent)
    expect(names).toEqual(["Nightly", "Hourly sweep"])
    const summaries = screen.getAllByTestId("schedule-summary").map((el) => el.textContent)
    expect(summaries).toEqual(["Daily at 9:00 AM", "Hourly"])
  })

  test("the enable toggle calls setEnabled with the inverted state", async () => {
    const setEnabled = vi.fn(() => ({ ...automation(), enabled: false }))
    renderView({
      ...baseHandlers,
      "automations.list": () => [automation({ enabled: true })],
      "automations.setEnabled": setEnabled,
    })

    await waitFor(() => {
      expect(screen.getByTestId("enabled-checkbox")).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId("enabled-checkbox"))

    await waitFor(() => {
      expect(setEnabled).toHaveBeenCalledWith({ id: "a1", enabled: false })
    })
  })

  test("failed routine reads show a notice and retry instead of empty results", async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error("Cannot list routines"))
      .mockResolvedValue([automation()])
    renderView({
      ...baseHandlers,
      "automations.list": list,
      "automations.triggerState": () => [],
      "automations.listRuns": (input) => {
        if ((input as { limit: number }).limit === 20) throw new Error("Cannot list runs")
        return []
      },
    })
    await screen.findByText("Cannot list routines")
    expect(screen.queryByTestId("automations-empty")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    fireEvent.click(await screen.findByTestId("toggle-runs"))
    await screen.findByText("Cannot list runs")
    expect(screen.queryByTestId("runs-empty")).toBeNull()
  })

  test("reports each failed routine action in a window notice, including retries", async () => {
    renderView({
      ...baseHandlers,
      "automations.list": () => [automation()],
      "automations.triggerState": () => [],
      "automations.setEnabled": () => {
        throw new Error("Could not pause")
      },
      "automations.runNow": () => {
        throw new Error("Could not run")
      },
    })
    const toggle = await screen.findByTestId("enabled-checkbox")
    const run = screen.getByTestId("run-now")
    for (const [button, reason] of [
      [toggle, "Could not pause"],
      [run, "Could not run"],
      [run, "Could not run"],
    ] as const) {
      fireEvent.click(button)
      const alert = await screen.findByRole("alert")
      expect(alert.textContent).toContain(reason)
      expect(screen.getByTestId("automations-view").contains(alert)).toBe(false)
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
      expect(screen.queryByRole("alert")).toBeNull()
    }
  })

  test("run-now fires the runNow mutation", async () => {
    const runNow = vi.fn(() => ({ runId: "r1" }))
    renderView({
      ...baseHandlers,
      "automations.list": () => [automation()],
      "automations.runNow": runNow,
    })

    await waitFor(() => {
      expect(screen.getByTestId("run-now")).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId("run-now"))
    await waitFor(() => {
      expect(runNow).toHaveBeenCalledWith({ id: "a1" })
    })
  })

  test("the row execution control persists a run-to-completion selection", async () => {
    const update = vi.fn(() => automation({ executionMode: "noninteractive" }))
    renderView({
      ...baseHandlers,
      "automations.list": () => [automation()],
      "automations.update": update,
    })

    const mode = await screen.findByTestId("automation-row-execution-mode")
    fireEvent.change(mode, { target: { value: "noninteractive" } })

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        id: "a1",
        executionMode: "noninteractive",
      }),
    )
  })

  test("an exact notification target expands, scrolls to, and highlights its run", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView")
    const listRuns = vi.fn(() => [
      {
        id: "run-target",
        automationId: "a1",
        scheduledFor: Date.now(),
        startedAt: Date.now(),
        completedAt: Date.now(),
        state: "completed",
        workspaceId: "ws-1",
        sessionId: "session-1",
        error: null,
        createdAt: Date.now(),
      },
    ])
    renderView(
      {
        ...baseHandlers,
        "automations.list": () => [automation()],
        "automations.listRuns": listRuns,
      },
      { workflowId: "a1", runId: "run-target" },
    )

    const row = await screen.findByTestId("automation-row")
    await waitFor(() => expect(row.getAttribute("data-highlighted")).toBe("true"))
    const run = await screen.findByTestId("run-item")
    await waitFor(() => expect(run.getAttribute("data-highlighted")).toBe("true"))
    expect(document.activeElement).toBe(run)
    expect(scrollIntoView).toHaveBeenCalled()
    expect(listRuns).toHaveBeenCalledWith({
      automationId: "a1",
      limit: 20,
      targetRunId: "run-target",
    })
    scrollIntoView.mockRestore()
  })

  test("the New routine button reveals the create form", async () => {
    renderView({
      ...baseHandlers,
      "automations.list": () => [],
      "automations.previewSchedule": () => ({ valid: true, summary: "Daily", upcoming: [] }),
    })
    // Wait until projects + agents have loaded so the create button is enabled.
    await waitFor(() => {
      expect((screen.getByTestId("new-automation") as HTMLButtonElement).disabled).toBe(false)
    })
    fireEvent.click(screen.getByTestId("new-automation"))
    await waitFor(() => {
      expect(screen.getByTestId("create-automation-form")).toBeTruthy()
    })
  })
})

test("asks once about the missed group and saves conditional consent", async () => {
  const decide = vi.fn(() => ({ ok: true }))
  renderView({
    ...baseHandlers,
    "automations.list": () => [automation({ trigger: { source: "file", action: "notification" } })],
    "automations.triggerState": () => [
      { id: "a1", missed: [{ title: "a" }, { title: "b" }], rule: null },
    ],
    "automations.decide": decide,
  })
  fireEvent.click(await screen.findByTestId("missed-remember"))
  fireEvent.change(screen.getByLabelText("Maximum events"), { target: { value: "4" } })
  fireEvent.click(screen.getByTestId("missed-run"))
  await waitFor(() =>
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a1", run: true, remember: true, maxEvents: 4 }),
    ),
  )
})

test("edits a routine's check interval without changing its action", async () => {
  const update = vi.fn(() => ({ ok: true }))
  const item = automation({
    trigger: {
      source: "file",
      action: "notification",
      intervalMinutes: 10,
      watch: "inputs",
      pattern: "*.json",
      maxRuns: 5,
      group: true,
      target: "",
      contains: "",
      exclude: "",
      cwd: "main",
    },
  })
  renderView({
    ...baseHandlers,
    "automations.list": () => [item],
    "automations.get": () => ({ ...item, prompt: "New data" }),
    "automations.update": update,
  })
  fireEvent.click(await screen.findByTestId("edit-automation"))
  fireEvent.change(await screen.findByLabelText("Check every (minutes)"), {
    target: { value: "15" },
  })
  fireEvent.click(screen.getByTestId("create-automation-submit"))
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "a1",
        trigger: expect.objectContaining({ intervalMinutes: 15, action: "notification" }),
      }),
    ),
  )
})

test("uses the default agent even when the project loads first", async () => {
  let resolveAgents: (value: unknown) => void = () => {}
  const delayed = new Promise((resolve) => {
    resolveAgents = resolve
  })
  const create = vi.fn(() => ({ ok: true }))
  renderView({
    ...baseHandlers,
    "agents.list": () => delayed,
    "automations.list": () => [],
    "automations.create": create,
    "automations.previewSchedule": () => ({ valid: true, summary: "Daily", upcoming: [] }),
  })
  fireEvent.click(await screen.findByTestId("empty-create"))
  fireEvent.change(screen.getByTestId("automation-name-input"), { target: { value: "Daily" } })
  resolveAgents([{ id: "claude-code", label: "Claude Code" }])
  await screen.findByRole("option", { name: "Claude Code" })
  fireEvent.click(screen.getByTestId("create-automation-submit"))
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ agentId: "claude-code" })),
  )
})
