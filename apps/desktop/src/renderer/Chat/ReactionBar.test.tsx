import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { AppProviders } from "../providers/AppProviders"
import { createFakeTrpcClient } from "../test/fakeTrpcClient"
import { ReactionBar } from "./ReactionBar"

const save = vi.fn((_input: unknown) => ({}))

/** Exercise the real picker with a stub settings server. */
function mount() {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  const onReact = vi.fn(async (_emoji: string) => {})
  render(
    <AppProviders client={createFakeTrpcClient({ "settings.updateEditor": save })}>
      <ReactionBar onReact={onReact} />
    </AppProviders>,
  )
  return onReact
}

test("Reaction bar sends a shortcut immediately and finds non-shortcut emoji offline", async () => {
  const onReact = mount()
  expect(
    screen.getAllByRole("button", { name: /^React with/ }).map((node) => node.textContent),
  ).toEqual(["👍", "👎", "❓", "🫣", "👀"])
  fireEvent.click(screen.getByLabelText("React with ❓"))
  expect(onReact).toHaveBeenCalledWith("❓")
  await waitFor(() =>
    expect(screen.getByLabelText("More reactions")).toHaveProperty("disabled", false),
  )
  fireEvent.click(screen.getByLabelText("More reactions"))
  fireEvent.change(screen.getByLabelText("Search emoji"), { target: { value: "astronaut" } })
  fireEvent.click(await screen.findByText("👩🏽‍🚀"))
  expect(onReact).toHaveBeenLastCalledWith("👩🏽‍🚀")
  expect(onReact).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("Editing a shortcut saves the five global choices without sending a reaction", async () => {
  const onReact = mount()
  fireEvent.click(screen.getByLabelText("Edit shortcuts"))
  fireEvent.click(screen.getByLabelText("Replace 👎"))
  fireEvent.change(screen.getByLabelText("Search emoji"), { target: { value: "octopus" } })
  fireEvent.click(await screen.findByText("🐙"))
  await waitFor(() =>
    expect(save.mock.calls[0]?.[0]).toEqual({
      chatReactionShortcuts: ["👍", "🐙", "❓", "🫣", "👀"],
    }),
  )
  expect(onReact).not.toHaveBeenCalled()
})
