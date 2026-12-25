import { act, renderHook } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import type { ChatPrompt, ChatView } from "../../shared/clientApi"
import type { MachineItem } from "./attentionList"
import { useDecisionOptions } from "./useDecisionOptions"

const local = mockClient()
const remote = mockClient()
vi.mock("../trpc/react", () => ({ useTRPCClient: () => local }))
vi.mock("../machines/machineRuntime", () => ({ machineRuntime: () => ({ client: remote }) }))

/** Fake the two tRPC calls while exercising the hook's subscription and answer flow. */
function mockClient() {
  const unsubscribe = vi.fn()
  const subscribe = vi.fn(
    (
      _input: unknown,
      _callbacks: { onData: (view: Pick<ChatView, "prompt" | "state" | "items">) => void },
    ) => ({
      unsubscribe,
    }),
  )
  const mutate = vi.fn().mockResolvedValue({ status: "sent", finished: true })
  return {
    chat: { view: { subscribe }, send: { mutate: vi.fn().mockResolvedValue({ status: "sent" }) } },
    terminal: { chooseOption: { mutate } },
    subscribe,
    unsubscribe,
    mutate,
  }
}

test("Decisions uses the current machine's prompt and rejects a changed menu (mock tRPC)", async () => {
  const item: MachineItem = {
    key: "agent",
    projectId: "alpha",
    projectName: "Alpha",
    kind: "agent-waiting",
    title: "Question",
    detail: null,
    priority: null,
    since: null,
    fingerprint: "f",
    triage: null,
    machineId: null,
    machineName: null,
    link: {
      to: "agent",
      sessionId: "abc",
      workspaceId: null,
      agentId: "claude",
      origin: "project",
    },
  }
  const prompt: ChatPrompt = {
    kind: "question",
    title: "Which?",
    detail: null,
    menu: {
      id: "menu",
      question: "Which?",
      tabs: null,
      multiSelect: false,
      options: [
        { key: "a", label: "Blue", detail: null, freeText: false, cursor: true, checked: null },
        { key: "b", label: "Other", detail: null, freeText: true, cursor: false, checked: null },
      ],
    },
  }
  const { result, rerender } = renderHook(useDecisionOptions, { initialProps: item })
  act(() => local.subscribe.mock.calls[0]?.[1].onData({ prompt, state: "waiting", items: [] }))
  expect(result.current.options).toEqual(["Blue", "Other"])
  await expect(result.current.choose(0)).resolves.toBe(true)
  expect(local.mutate).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: "abc",
      menuId: "menu",
      action: { kind: "choose", option: "a" },
    }),
  )
  rerender({ ...item, detail: "question" })
  const question = { kind: "assistant", text: "Which test?", id: "q1", at: 100 } as const
  act(() =>
    local.subscribe.mock.calls[0]?.[1].onData({
      prompt: null,
      state: "waiting",
      items: [question],
    }),
  )
  expect(result.current.question?.text).toBe("Which test?")
  await expect(result.current.reply("Integration")).resolves.toBe(true)
  expect(local.chat.send.mutate).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: "abc", text: "Integration" }),
  )
  act(() =>
    local.subscribe.mock.calls[0]?.[1].onData({
      prompt: null,
      state: "working",
      items: [question],
    }),
  )
  expect(result.current.inactive).toBe(true)
  await expect(result.current.reply("Late")).rejects.toThrow("No active prompt")
  expect(local.chat.send.mutate).toHaveBeenCalledTimes(1)
  rerender({ ...item, machineId: "other" })
  expect(local.unsubscribe).toHaveBeenCalled()
  expect(result.current.options).toEqual([])
  expect(result.current.loading).toBe(true)
  act(() => remote.subscribe.mock.calls[0]?.[1].onData({ prompt, state: "waiting", items: [] }))
  remote.mutate.mockResolvedValueOnce({ status: "menu-changed" })
  await expect(result.current.choose(1, "Red")).rejects.toThrow("menu changed")
  expect(remote.mutate).toHaveBeenCalledWith(
    expect.objectContaining({ action: { kind: "text", option: "b", text: "Red" } }),
  )
})
