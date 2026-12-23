import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import type { MachineItem } from "./attentionList"
import { Decision } from "./Decision"

vi.mock("../i18n/language", () => ({ useTranslate: () => (label: string) => label }))
vi.mock("./useDecisionOptions", () => ({
  useDecisionOptions: () => ({ options: [], prompt: null, loading: false, error: null }),
}))

test("Decisions keeps a failed action in focus and only advances on success (mock triage)", async () => {
  const item: MachineItem = {
    key: "a",
    projectId: "p",
    projectName: "Alpha",
    machineId: null,
    machineName: null,
    kind: "task-review",
    title: "Review",
    detail: null,
    priority: null,
    since: null,
    link: { to: "project" },
    fingerprint: "a",
    triage: null,
  }
  const act = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(undefined)
  const advance = vi.fn()
  render(
    <Decision
      item={item}
      title="Review"
      detail="Ready"
      position={1}
      total={2}
      open={vi.fn()}
      act={act}
      advance={advance}
    />,
  )
  const card = screen.getByTestId("decision")
  fireEvent.keyDown(card, { key: "2" })
  expect((await screen.findByRole("alert")).textContent).toContain("Offline")
  expect(advance).not.toHaveBeenCalled()
  fireEvent.keyDown(card, { key: "Enter" })
  await waitFor(() => expect(advance).toHaveBeenCalledOnce())
  expect(act).toHaveBeenLastCalledWith({ action: "dismiss" })
})
