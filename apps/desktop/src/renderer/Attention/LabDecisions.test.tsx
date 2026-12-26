import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { LabDecisions } from "./LabDecisions"

vi.mock("../i18n/language", () => ({ useTranslate: () => (label: string) => label }))
vi.mock("./useAttentionItems", () => ({
  useAttentionItems: () => ({
    sources: [],
    items: [
      { id: "here" },
      { id: "structured:one", projectId: "structured" },
      { id: "own" },
      { id: "there", projectId: "other" },
      { id: "remote", machineId: "elsewhere" },
      { id: "done", detail: "turn-complete" },
      { id: "later", triage: { snoozedUntil: 1000 } },
    ].map(({ id, ...fields }) => ({
      key: id,
      projectId: "p",
      machineId: null,
      kind: "agent-waiting",
      detail: "question",
      title: id,
      link: { to: "agent", sessionId: id },
      triage: null,
      ...fields,
    })),
  }),
}))
const choose = vi.fn()
vi.mock("./useDecisionOptions", () => ({
  useDecisionOptions: () => ({
    prompt: {
      title: "Select a topic",
      menu: { id: "one", options: [{ key: "1", freeText: true }] },
    },
    options: ["Other"],
    choose,
    loading: false,
    error: null,
  }),
}))

test("Lab decisions exclude other projects, machines, the orchestrator and triaged or completed turns (mock inbox)", async () => {
  choose.mockRejectedValueOnce(new Error("Menu changed")).mockResolvedValue(true)
  render(<LabDecisions projectId="p" sessionId="own" />)
  expect(screen.getAllByTestId("lab-decision")).toHaveLength(1)
  expect(screen.getByTestId("lab-decision").textContent).toContain("here")
  fireEvent.click(screen.getByRole("button", { name: "Other" }))
  fireEvent.change(screen.getByLabelText("Answer"), { target: { value: "Selected topic" } })
  fireEvent.click(screen.getByRole("button", { name: "Submit" }))
  expect((await screen.findByRole("alert")).textContent).toContain("Menu changed")
  expect(choose).toHaveBeenCalledWith(0, "Selected topic")
})

const structured = vi.hoisted(() => ({
  subscribe: vi.fn((_input: unknown, _handlers: { onData: (data: unknown) => void }) => ({
    unsubscribe: vi.fn(),
  })),
  mutate: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("../trpc/react", () => ({
  useTRPCClient: () => ({
    chat: {
      structuredView: { subscribe: structured.subscribe },
      structuredCommand: { mutate: structured.mutate },
    },
  }),
}))
test("Lab decisions answer a structured prompt by its request and session IDs and clear after the next snapshot (mock tRPC)", async () => {
  render(<LabDecisions projectId="structured" sessionId="own" />)
  const push = (prompts: unknown[]) =>
    act(() => structured.subscribe.mock.calls.at(-1)?.[1].onData({ prompts }))
  push([
    {
      type: "prompt",
      kind: "permission",
      id: "new",
      title: "Allow read?",
      childConversationId: "blue",
      detail: null,
      options: [{ id: "allow", label: "Allow" }],
    },
  ])
  const open = vi.fn()
  window.addEventListener("pi-lab:open-thread", open, { once: true })
  fireEvent.click(screen.getByRole("button", { name: "Open thread" }))
  expect(open.mock.calls[0]?.[0].detail).toEqual({
    projectId: "structured",
    sessionId: "structured:one",
    childId: "structured:one:blue",
  })
  fireEvent.click(screen.getByText("Allow"))
  await waitFor(() =>
    expect(structured.mutate).toHaveBeenCalledWith({
      sessionId: "structured:one",
      command: { type: "answer", id: "new", answer: { choice: "allow" } },
    }),
  )
  push([])
  expect(screen.queryByTestId("lab-decision")).toBeNull()
})
