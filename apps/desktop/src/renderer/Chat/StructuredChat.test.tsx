import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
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

test("Structured chat splits models that name their effort into Model and Reasoning effort", async () => {
  const props = { ...fixture(), agentId: "gemini", working: false }
  props.controls = {
    ...props.controls,
    current: { ...props.controls.current, model: "neon-high" },
    models: [
      { id: "neon-high", label: "Neon (High)" },
      { id: "neon-low", label: "Neon (Low)" },
      { id: "carbon-medium", label: "Carbon (Medium)" },
      { id: "carbon-high", label: "Carbon (High)" },
      { id: "plain", label: "Plain" },
    ],
  }
  const { rerender } = render(<StructuredComposer {...props} />)
  const menu = (name: string) => screen.getByRole<HTMLSelectElement>("combobox", { name })
  const texts = (name: string) => Array.from(menu(name).options, (option) => option.text)
  expect(texts("Model")).toEqual(["Neon", "Carbon", "Plain"])
  expect(menu("Model").selectedOptions[0]?.text).toBe("Neon")
  expect(texts("Reasoning effort")).toEqual(["low", "high"])
  expect(menu("Reasoning effort").selectedOptions[0]?.text).toBe("high")
  fireEvent.change(menu("Reasoning effort"), { target: { value: "neon-low" } })
  await waitFor(() => expect(props.onConfigure).toHaveBeenLastCalledWith({ model: "neon-low" }))
  const carbon = Array.from(menu("Model").options).find((option) => option.text === "Carbon")
  await waitFor(() => expect(menu("Model").disabled).toBe(false))
  fireEvent.change(menu("Model"), { target: { value: carbon?.value } })
  await waitFor(() => expect(props.onConfigure).toHaveBeenLastCalledWith({ model: "carbon-high" }))
  props.controls = { ...props.controls, current: { ...props.controls.current, model: "plain" } }
  rerender(<StructuredComposer {...props} />)
  expect(menu("Model").value).toBe("plain")
  expect(screen.queryByRole("combobox", { name: "Reasoning effort" })).toBeNull()
})

test("Structured chat offers Goal as a mode, and the next message sets it", async () => {
  const props = { ...fixture(), agentId: "codex" }
  props.controls.current = { ...props.controls.current, mode: "plan" }
  const onGoal = vi.fn(async () => {})
  const { rerender } = render(<StructuredComposer {...props} />)
  const mode = () => screen.getByLabelText<HTMLSelectElement>("Mode")
  const choices = () => [...mode().options].map((o) => o.text)
  expect(choices()).toEqual(["Default", "Plan"])
  rerender(<StructuredComposer {...props} goal={null} onGoal={onGoal} />)
  expect(choices()).toEqual(["Default", "Plan", "Goal"])
  expect(screen.queryByLabelText("Token budget")).toBeNull()

  // Choosing Goal changes only the message box. The agent gets nothing yet.
  fireEvent.change(mode(), { target: { value: "goal" } })
  expect(mode().value).toBe("goal")
  expect(props.onConfigure).not.toHaveBeenCalled()
  expect(screen.queryByLabelText("Message delivery")).toBeNull()
  const box = screen.getByTestId<HTMLTextAreaElement>("chat-input")
  expect(box.placeholder).toBe("Describe the goal. The agent works until it is met.")
  fireEvent.change(box, { target: { value: "Add tests" } })
  fireEvent.change(screen.getByLabelText("Token budget"), { target: { value: "2000" } })
  onGoal.mockRejectedValueOnce(Error("Disconnected"))
  fireEvent.keyDown(box, { key: "Enter" })
  expect((await screen.findByRole("alert")).textContent).toBe("Disconnected")
  expect([mode().value, box.value]).toEqual(["goal", "Add tests"])
  fireEvent.click(screen.getByRole("button", { name: "Set goal" }))
  await waitFor(() =>
    expect(onGoal).toHaveBeenLastCalledWith({
      action: "set",
      objective: "Add tests",
      tokenBudget: 2000,
    }),
  )
  // A goal needs to act, so planning ends first.
  expect(props.onConfigure).toHaveBeenCalledWith({ mode: "default" })
  expect(props.onSend).not.toHaveBeenCalled()
  await waitFor(() => expect(box.value).toBe(""))
  expect(mode().value).toBe("plan")
  expect(box.placeholder).toBe("Message the agent")
})

test("Structured chat shows the goal with the actions its state allows", async () => {
  const props = fixture()
  const onGoal = vi.fn(async () => {})
  const { rerender } = render(<StructuredComposer {...props} onGoal={onGoal} />)
  fireEvent.change(screen.getByLabelText("Mode"), { target: { value: "goal" } })
  expect(screen.queryByLabelText("Token budget")).toBeNull()
  const goalOption = () => screen.getByRole<HTMLOptionElement>("option", { name: "Goal" })
  for (const [status, actions, taken] of [
    ["active", ["Pause", "Clear"], true],
    ["paused", ["Resume", "Clear"], true],
    ["blocked", ["Resume", "Clear"], true],
    ["usageLimited", ["Resume", "Clear"], true],
    ["budgetLimited", ["Clear"], true],
    ["complete", ["Clear"], false],
  ] as const) {
    rerender(
      <StructuredComposer {...props} onGoal={onGoal} goal={{ status, objective: "Add tests" }} />,
    )
    const row = within(screen.getByTestId("chat-goal"))
    const names: Record<string, string> = {
      usageLimited: "usage limit reached",
      budgetLimited: "token budget used",
    }
    expect(row.getByText(names[status] ?? status)).toBeTruthy()
    expect(row.getAllByRole("button").map((b) => b.textContent)).toEqual(actions)
    expect(goalOption().disabled).toBe(taken)
    for (const name of actions) {
      fireEvent.click(row.getByText(name))
      await waitFor(() => expect(onGoal).toHaveBeenLastCalledWith({ action: name.toLowerCase() }))
      await waitFor(() => expect(row.getByText(name).matches(":disabled")).toBe(false))
    }
  }
  rerender(
    <StructuredComposer
      {...props}
      onGoal={onGoal}
      goal={{ status: "active", objective: "Add tests", tokensUsed: 42, timeUsedSeconds: 8 }}
    />,
  )
  expect(screen.getByText("active · 42 tokens · 8s")).toBeTruthy()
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

test("Structured chat can pause a goal while an in-flight steer awaits the provider", async () => {
  const props = fixture()
  const onGoal = vi.fn(async () => {})
  render(
    <StructuredComposer
      {...props}
      onSend={() => new Promise(() => {})}
      onGoal={onGoal}
      goal={{ status: "active", objective: "Add tests" }}
    />,
  )
  const box = screen.getByRole("textbox")
  fireEvent.change(box, { target: { value: "Change" } })
  fireEvent.keyDown(box, { key: "Enter", metaKey: true })
  expect(box.matches(":read-only")).toBe(true)
  expect(screen.getByText("Pause").matches(":disabled")).toBe(false)
  fireEvent.click(screen.getByText("Pause"))
  await waitFor(() => expect(onGoal).toHaveBeenCalledWith({ action: "pause" }))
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
