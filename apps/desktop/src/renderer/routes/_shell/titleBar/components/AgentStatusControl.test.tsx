import { QueryClient } from "@tanstack/react-query"
import { type Observer, observable } from "@trpc/server/observable"
import { describe, expect, test, vi } from "vitest"
import type { LiveAgentStatus } from "../../../../../shared/agentStatus"
import { AppProviders } from "../../../../providers/AppProviders"
import { createFakeTrpcClient } from "../../../../test/fakeTrpcClient"
import { act, fireEvent, render, screen } from "../../../../test/render"
import { ProjectActivityProvider } from "../../-ProjectActivity"
import { AgentStatusControl } from "./AgentStatusControl"

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}))

describe("AgentStatusControl", () => {
  test("shows agent authentication and current sessions when opened", async () => {
    const client = createFakeTrpcClient({
      "setup.environment": () => ({
        harnesses: [
          {
            id: "claude-code",
            label: "Claude Code",
            executable: "claude",
            state: "unauthenticated",
          },
          {
            id: "codex",
            label: "Codex",
            executable: "codex",
            state: "authenticated",
            method: "ChatGPT",
          },
        ],
        github: { executable: "gh", state: "missing", connectivity: "unchecked" },
        zotero: "not-running",
        apiConfigured: { "claude-code": false, codex: false },
      }),
      "sessions.onStatus": () => [
        {
          sessionId: "s1",
          projectId: "p1",
          projectName: "Photon Drift",
          agentId: "codex",
          workspaceId: "w1",
          origin: "latex",
          state: "working",
        },
        {
          sessionId: "s2",
          projectId: "p2",
          projectName: "Solar wind",
          agentId: "codex",
          workspaceId: "w2",
          origin: "project",
          state: "waiting",
          waitingReason: "turn-complete",
          lastActiveAt: Date.now() - 5 * 60_000,
        },
      ],
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <AppProviders client={client} queryClient={queryClient}>
        <ProjectActivityProvider>
          <AgentStatusControl />
        </ProjectActivityProvider>
      </AppProviders>,
    )

    const control = screen.getByRole("button", { name: "Agents status" })
    // Hovering shows "Agents status", like the other header buttons.
    expect(control.getAttribute("title")).toBe("Agents status")
    expect(control.getAttribute("data-feature-label")).toBe("Agents status")
    expect(control.getAttribute("data-feature-help")).toBeTruthy()
    fireEvent.click(control)
    const panel = screen.getByRole("dialog", { name: "Agents status" })
    await screen.findByText("Signed in · ChatGPT")
    await screen.findByText("Photon Drift")
    expect(panel.textContent).not.toContain("Claude Code")
    expect(panel.textContent).not.toContain("Sign in needed")
    expect(panel.textContent).toContain("Codex")
    expect(panel.textContent).toContain("Photon Drift")
    expect(panel.textContent).toContain("Working")
    const idle = screen.getByRole("button", { name: /Solar wind Codex Idle/ })
    expect(idle.querySelector("time")?.textContent).toBe("5m")
    const session = screen.getByText("Photon Drift").closest("li")
    expect(session?.querySelector("strong")?.textContent).toBe("Photon Drift")
    expect(session?.querySelector("small")?.textContent).toBe("Codex")
    fireEvent.click(screen.getByRole("button", { name: /Photon Drift Codex Working/ }))
    expect(screen.queryByRole("dialog", { name: "Agents status" })).toBeNull()
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/projects/$projectId",
        params: { projectId: "p1" },
        search: expect.objectContaining({
          notificationSessionId: "s1",
          notificationWorkspaceId: "w1",
        }),
      }),
    )
  })

  test("only new waiting sessions turn on the dot after acknowledgment", async () => {
    let emit: Observer<LiveAgentStatus[], unknown> | undefined
    const waiting: LiveAgentStatus = {
      sessionId: "s1",
      projectId: "p1",
      projectName: "Fixture",
      agentId: "codex",
      workspaceId: "w1",
      origin: "project",
      state: "waiting",
    }
    const client = createFakeTrpcClient({
      "setup.environment": () => ({
        harnesses: [{ id: "codex", label: "Codex", state: "missing" }],
      }),
      "sessions.onStatus": () =>
        observable<LiveAgentStatus[]>((observer) => {
          emit = observer
          observer.next([waiting])
        }),
    })
    render(
      <AppProviders client={client}>
        <ProjectActivityProvider>
          <AgentStatusControl />
        </ProjectActivityProvider>
      </AppProviders>,
    )
    const control = screen.getByRole("button", { name: "Agents status" })
    fireEvent.click(control)
    await screen.findByText("Waiting")
    fireEvent.click(control)
    expect(control.getAttribute("data-attention")).toBe("false")
    act(() => emit?.next([waiting, { ...waiting, sessionId: "s2" }]))
    expect(control.getAttribute("data-attention")).toBe("true")
    fireEvent.click(control)
    // Same project and agent, identified the same way as in the graph and Threads.
    expect(screen.getByRole("button", { name: /Fixture.*s1.*codex/i })).toBeTruthy()
    expect(screen.getByRole("button", { name: /Fixture.*s2.*codex/i })).toBeTruthy()
    expect(control.getAttribute("data-attention")).toBe("false")
    fireEvent.click(control)
    act(() => emit?.next([waiting, { ...waiting, sessionId: "s2" }]))
    expect(control.getAttribute("data-attention")).toBe("false")
    act(() => emit?.next([{ ...waiting, state: "working" }]))
    act(() => emit?.next([waiting]))
    expect(control.getAttribute("data-attention")).toBe("true")
    act(() => emit?.next([]))
    expect(control.getAttribute("data-attention")).toBe("false")
    act(() => emit?.next([{ ...waiting, waitingReason: "initial-prompt" }]))
    expect(control.getAttribute("data-attention")).toBe("false")
    act(() => emit?.next([{ ...waiting, waitingReason: "question" }]))
    expect(control.getAttribute("data-attention")).toBe("true")
    act(() => emit?.next([{ ...waiting, waitingReason: "turn-complete" }]))
    expect(control.getAttribute("data-attention")).toBe("false")
  })

  test("shows configured alternatives to subscriptions and keeps setup under the wrench", async () => {
    const client = createFakeTrpcClient({
      "setup.environment": () => ({
        harnesses: [
          { id: "claude-code", label: "Claude Code", state: "unauthenticated" },
          { id: "codex", label: "Codex", state: "missing", desktopApp: "ChatGPT" },
          {
            id: "gemini",
            label: "Gemini",
            state: "unauthenticated",
            configured: true,
            shellConfigured: false,
          },
          { id: "opencode", label: "OpenCode", state: "unauthenticated" },
        ],
        apiConfigured: { "claude-code": true },
      }),
      "settings.get": () => ({
        agents: {
          launchDefaults: {
            "claude-code": { authMethod: "api-key" },
            gemini: { authMethod: "shell-key" },
            opencode: { authMethod: "api-key", provider: "ollama", model: "test" },
          },
        },
      }),
      "providers.keys": () => ({}),
      "sessions.onStatus": () => [],
    })
    render(
      <AppProviders client={client} queryClient={new QueryClient()}>
        <ProjectActivityProvider>
          <AgentStatusControl />
        </ProjectActivityProvider>
      </AppProviders>,
    )
    fireEvent.click(screen.getByTestId("agent-status-control"))
    await screen.findByText("OpenCode")
    expect(screen.getByText("Claude Code")).toBeTruthy()
    expect(screen.getByText("API key")).toBeTruthy()
    expect(screen.getByText("Provider")).toBeTruthy()
    expect(screen.queryByText("Codex")).toBeNull()
    expect(screen.queryByText("Gemini")).toBeNull()
    expect(screen.queryByText("Set up new agents")).toBeNull()
    expect(screen.queryByText("Sign in")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Agents & worktrees" }))
    expect(navigate).toHaveBeenCalledWith({ to: "/settings", search: { section: "agents" } })
  })
})
