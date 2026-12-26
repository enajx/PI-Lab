import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../providers/AppProviders"
import { overlayIsOpen } from "../shortcuts/keyGuards"
import { createFakeTrpcClient } from "../test/fakeTrpcClient"
import { ContinueWithDialog } from "./ContinueWithDialog"

// jsdom has no native modal behavior. The Electron tests cover the real dialog.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = function () {
  this.open = false
}

const source = {
  chatId: "source",
  projectId: "example",
  title: "Saved conversation",
  agentId: "claude-code",
  agentLabel: "Claude Code",
  lastActivity: 1,
  savedSize: 20,
}
const agents = [
  { id: "claude-code", label: "Claude Code", available: true },
  { id: "other", label: "Other", available: true },
  { id: "opencode", label: "OpenCode", available: false },
  { id: "codex", label: "Codex", available: true },
  { id: "gemini", label: "Gemini", available: true },
  { id: "pi", label: "Pi", available: true },
  { id: "omp", label: "Oh My Pi", available: true },
]

/** Fake machine-scoped tRPC with the real picker, its saved machine and the project's settings. */
test("Continue with keeps edits across agent and model changes and applies the new byte limit", async () => {
  localStorage.setItem("pi-lab.agentStart.local.example.machine", "remote")
  const preview = vi.fn((input: unknown) => ({
    text: "Saved request",
    truncated: true,
    maxBytes: (input as { model: string }).model === "small" ? 14 : 50,
  }))
  const start = vi.fn(() => ({ sessionId: "next" }))
  const client = createFakeTrpcClient({
    "agents.startOptions": () => ({
      gitAvailable: true,
      workspaceMode: "main",
      terminalBypass: true,
      model: "usual",
      effort: null,
      branches: ["topic"],
      currentBranch: "main",
      models: ["usual", "small"],
    }),
    "chat.handoffPreview": preview,
    "chat.continueWith": start,
  })
  const onStarted = vi.fn()
  render(
    <AppProviders client={client}>
      <ContinueWithDialog
        source={source}
        agents={agents}
        gitAvailable
        onClose={vi.fn()}
        onStarted={onStarted}
      />
    </AppProviders>,
  )
  expect(screen.queryByTestId("start-machine")).toBeNull()
  expect(screen.queryByLabelText("Claude Code")).toBeNull()
  expect(screen.queryByLabelText("Other")).toBeNull()
  expect(screen.getByLabelText<HTMLInputElement>("OpenCode").disabled).toBe(true)
  expect(screen.getByLabelText<HTMLInputElement>("Pi").disabled).toBe(false)
  expect(screen.getByLabelText<HTMLInputElement>("Oh My Pi").disabled).toBe(false)
  expect(screen.getByLabelText<HTMLInputElement>("Codex").checked).toBe(true)
  const text = await screen.findByTestId<HTMLTextAreaElement>("continue-with-text")
  await waitFor(() => expect(text.value).toBe("Saved request"))
  expect(preview).toHaveBeenCalledWith({ chatId: "source", agentId: "codex", model: "usual" })
  expect(screen.getByRole("dialog").textContent).toMatch(/provider.*tool output.*edit/i)
  const mode = screen.getByTestId<HTMLSelectElement>("start-permission")
  expect(mode.value).toBe("full")
  fireEvent.change(mode, { target: { value: "workspace-write" } })
  expect(mode.value).toBe("workspace-write")
  const edit = "Private πππππ"
  fireEvent.change(text, { target: { value: edit } })
  fireEvent.change(screen.getByTestId("start-model"), { target: { value: "small" } })
  expect((await screen.findByRole("alert")).textContent).toMatch(/4 bytes/)
  expect(text.value).toBe(edit)
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start Codex" }).disabled).toBe(true)
  fireEvent.click(screen.getByLabelText("Gemini"))
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Start Gemini" })
  await waitFor(() => expect(button.disabled).toBe(false))
  expect(text.value).toBe(edit)
  expect(preview).toHaveBeenCalledWith({ chatId: "source", agentId: "gemini", model: "usual" })
  fireEvent.click(screen.getByTestId("start-worktree"))
  fireEvent.change(screen.getByTestId("start-branch"), { target: { value: "topic" } })
  fireEvent.click(button)
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith("gemini", { sessionId: "next" }))
  expect(start).toHaveBeenCalledWith({
    chatId: "source",
    agentId: "gemini",
    workspaceMode: "worktree",
    branch: "topic",
    model: "usual",
    permissionMode: "default",
    approvalPolicy: null,
    sandbox: null,
    effort: null,
    text: edit,
    launchId: expect.any(String),
  })
  expect(localStorage.getItem("pi-lab.agentStart.local.example.machine")).toBe("remote")
  const stored = Array.from({ length: localStorage.length }, (_, i) =>
    localStorage.getItem(localStorage.key(i) ?? ""),
  )
  expect(stored.join("")).not.toMatch(/Saved request|Private/)
})

test("Continue with shows preview errors and cannot send a stale preview", async () => {
  const client = createFakeTrpcClient({
    "agents.startOptions": () => ({ model: null, effort: null, models: [], gitAvailable: false }),
    "chat.handoffPreview": async () => {
      throw new Error("Could not read this chat")
    },
  })
  const onClose = vi.fn()
  render(
    <AppProviders client={client}>
      <ContinueWithDialog
        source={source}
        agents={agents}
        gitAvailable={false}
        onClose={onClose}
        onStarted={vi.fn()}
      />
    </AppProviders>,
  )
  expect((await screen.findByRole("alert")).textContent).toMatch(/Could not read this chat/)
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start Codex" }).disabled).toBe(true)
  expect(overlayIsOpen()).toBe(true)
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }))
  expect(onClose).toHaveBeenCalledOnce()
})
