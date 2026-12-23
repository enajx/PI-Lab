import { act, renderHook } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import type { ChatPrompt } from "../../shared/clientApi"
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
    (_input: unknown, _callbacks: { onData: (view: { prompt: ChatPrompt }) => void }) => ({
      unsubscribe,
    }),
  )
  const mutate = vi.fn().mockResolvedValue({ status: "sent", finished: true })
  return {
    chat: { view: { subscribe } },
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
  act(() => local.subscribe.mock.calls[0]?.[1].onData({ prompt }))
  expect(result.current.options).toEqual(["Blue", "Other"])
  await expect(result.current.choose(0)).resolves.toBe(true)
  expect(local.mutate).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: "abc",
      menuId: "menu",
      action: { kind: "choose", option: "a" },
    }),
  )
  rerender({ ...item, machineId: "other" })
  expect(local.unsubscribe).toHaveBeenCalled()
  expect(result.current.options).toEqual([])
  expect(result.current.loading).toBe(true)
  act(() => remote.subscribe.mock.calls[0]?.[1].onData({ prompt }))
  remote.mutate.mockResolvedValueOnce({ status: "menu-changed" })
  await expect(result.current.choose(1, "Red")).rejects.toThrow("menu changed")
  expect(remote.mutate).toHaveBeenCalledWith(
    expect.objectContaining({ action: { kind: "text", option: "b", text: "Red" } }),
  )
})
