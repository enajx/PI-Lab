import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import type { Prompt } from "../../main/chat/structured/protocol"
import { focusedDictationTarget } from "../dictation/targets"
import {
  StructuredComposer,
  type StructuredComposerProps,
  StructuredPrompt,
} from "./StructuredChat"

const prompt: Prompt = {
  type: "prompt",
  kind: "question",
  id: "q",
  title: "Decide",
  detail: null,
  options: [],
  questions: [
    {
      id: "colors",
      text: "Colors",
      multiple: true,
      options: [
        { id: "r", label: "Red" },
        { id: "b", label: "Blue" },
      ],
    },
    { id: "size", text: "Size", options: [{ id: "s", label: "Small" }] },
    { id: "word", text: "Passphrase", secret: true, options: [] },
  ],
}

test("Structured chat answers all fields by id, masks secret input and resets on the next prompt", async () => {
  const onAnswer = vi.fn(async () => {})
  const { rerender } = render(
    <StructuredPrompt prompt={prompt} style="cards" onAnswer={onAnswer} />,
  )
  for (const name of ["Red", "Blue", "Small"]) fireEvent.click(screen.getByLabelText(name))
  const secret = screen.getByLabelText("Passphrase")
  expect(secret.getAttribute("type")).toBe("password")
  fireEvent.change(secret, { target: { value: "synthetic" } })
  fireEvent.click(screen.getByText("Send"))
  await waitFor(() =>
    expect(onAnswer).toHaveBeenCalledWith("q", {
      answers: { colors: ["r", "b"], size: ["s"], word: ["synthetic"] },
    }),
  )
  rerender(<StructuredPrompt prompt={{ ...prompt, id: "new" }} style="bar" onAnswer={onAnswer} />)
  expect(screen.getByTestId("chat-prompt-bar")).toBeTruthy()
  expect((screen.getByLabelText("Passphrase") as HTMLInputElement).value).toBe("")
})

test("Structured chat submits provider choices, shows failed answers and sends plan feedback", async () => {
  const onAnswer = vi.fn(async () => {}).mockRejectedValueOnce(Error("Disconnected"))
  const { rerender } = render(
    <StructuredPrompt
      prompt={{
        type: "prompt",
        kind: "permission",
        id: "p",
        title: "Edit?",
        detail: "example.ts",
        options: [{ id: "allow_once", label: "Allow once" }],
      }}
      style="cards"
      onAnswer={onAnswer}
    />,
  )
  fireEvent.click(screen.getByText("Allow once"))
  expect((await screen.findByRole("alert")).textContent).toBe("Disconnected")
  expect(onAnswer).toHaveBeenCalledWith("p", { choice: "allow_once" })
  rerender(
    <StructuredPrompt
      prompt={{
        type: "prompt",
        kind: "plan",
        id: "plan",
        title: "Proposed plan",
        detail: "**First**",
        options: [
          { id: "approve", label: "Approve" },
          { id: "keep", label: "Keep planning" },
        ],
      }}
      style="bar"
      onAnswer={onAnswer}
    />,
  )
  expect(screen.getByText("First")).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Feedback"), { target: { value: "Add a test" } })
  fireEvent.click(screen.getByText("Keep planning"))
  await waitFor(() =>
    expect(onAnswer).toHaveBeenCalledWith("plan", { choice: "keep", feedback: "Add a test" }),
  )
})

function fixture(): StructuredComposerProps {
  return {
    agentId: "claude-code",
    working: true,
    queued: [{ id: "queue", text: "Waiting" }],
    controls: {
      type: "controls",
      current: { mode: "default", model: "m", permission: "ask" },
      models: [{ id: "m", label: "Fast" }],
      modes: [
        { id: "default", label: "Default" },
        { id: "plan", label: "Plan" },
      ],
      permissions: [{ id: "ask", label: "Ask" }],
    },
    onConfigure: vi.fn(async () => {}),
    onInterrupt: vi.fn(async () => {}),
    onSend: vi.fn(async () => {}),
  }
}

test("Structured chat changes modes, queues on Enter, steers and interrupts an active turn", async () => {
  const props = fixture()
  render(<StructuredComposer {...props} />)
  expect(screen.getByText("Waiting")).toBeTruthy()
  expect(screen.getAllByRole("combobox").map((s) => s.getAttribute("aria-label"))).toEqual([
    "Model",
    "Mode",
    "Permissions",
    "Message delivery",
  ])
  fireEvent.change(screen.getByLabelText("Mode"), { target: { value: "plan" } })
  await waitFor(() => expect(props.onConfigure).toHaveBeenCalledWith({ mode: "plan" }))
  const box = screen.getByRole("textbox")
  fireEvent.change(box, { target: { value: "Later" } })
  fireEvent.keyDown(box, { key: "Enter", shiftKey: true })
  expect(props.onSend).not.toHaveBeenCalled()
  fireEvent.keyDown(box, { key: "Enter" })
  await waitFor(() =>
    expect(props.onSend).toHaveBeenCalledWith({ id: expect.any(String), text: "Later" }, "queue"),
  )
  fireEvent.change(box, { target: { value: "Now" } })
  fireEvent.change(screen.getByLabelText("Message delivery"), { target: { value: "steer" } })
  fireEvent.keyDown(box, { key: "Enter" })
  await waitFor(() =>
    expect(props.onSend).toHaveBeenCalledWith({ id: expect.any(String), text: "Now" }, "steer"),
  )
  await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(""))
  fireEvent.click(screen.getByText("Interrupt"))
  await waitFor(() => expect(props.onInterrupt).toHaveBeenCalledTimes(1))
})

test("Structured chat exposes native Goal Mode only when supported", async () => {
  const props = fixture()
  const onGoal = vi.fn(async () => {})
  const { rerender } = render(<StructuredComposer {...props} />)
  expect(screen.queryByText("Goal Mode")).toBeNull()
  rerender(<StructuredComposer {...props} goal={null} onGoal={onGoal} />)
  fireEvent.click(screen.getByText("Goal Mode"))
  fireEvent.change(screen.getByLabelText("Objective"), { target: { value: "Add tests" } })
  fireEvent.change(screen.getByLabelText("Token budget"), { target: { value: "2000" } })
  fireEvent.click(screen.getByText("Set goal"))
  await waitFor(() =>
    expect(onGoal).toHaveBeenCalledWith({
      action: "set",
      objective: "Add tests",
      tokenBudget: 2000,
    }),
  )
  for (const [status, label, action] of [
    ["active", "Pause", "pause"],
    ["paused", "Resume", "resume"],
    ["active", "Clear", "clear"],
  ] as const) {
    rerender(
      <StructuredComposer
        {...props}
        onGoal={onGoal}
        goal={{ status, objective: "Add tests", tokensUsed: 42, timeUsedSeconds: 8 }}
      />,
    )
    fireEvent.click(screen.getByText(label))
    await waitFor(() => expect(onGoal).toHaveBeenCalledWith({ action }))
  }
})

test("Structured chat can interrupt while an in-flight steer awaits the provider", async () => {
  const props = fixture()
  render(<StructuredComposer {...props} onSend={() => new Promise(() => {})} />)
  const box = screen.getByRole("textbox")
  fireEvent.change(box, { target: { value: "Change" } })
  fireEvent.keyDown(box, { key: "Enter", metaKey: true })
  expect(box.matches(":read-only")).toBe(true)
  const stop = screen.getByText("Interrupt")
  expect(stop.matches(":disabled")).toBe(false)
  fireEvent.click(stop)
  await waitFor(() => expect(props.onInterrupt).toHaveBeenCalledTimes(1))
})

test("dictated text replaces the selected part of the agent draft without submitting", () => {
  const props = fixture()
  render(<StructuredComposer {...props} />)
  const box = screen.getByTestId<HTMLTextAreaElement>("chat-input")
  fireEvent.change(box, { target: { value: "Before replace after" } })
  box.focus()
  box.setSelectionRange(7, 14)
  const target = focusedDictationTarget()
  expect(target?.kind).toBe("composer")
  act(() => target?.insert("speech"))
  expect(box.value).toBe("Before speech after")
  expect(box.selectionStart).toBe(13)
  expect(props.onSend).not.toHaveBeenCalled()
})
