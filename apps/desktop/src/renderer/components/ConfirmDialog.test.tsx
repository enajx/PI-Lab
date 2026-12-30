import { act, fireEvent, render, screen } from "@testing-library/react"
import { useRef, useState } from "react"
import { afterEach, expect, test, vi } from "vitest"
import { ConfirmDialog } from "./ConfirmDialog"
import { keepTabInside } from "./windowFocus"

/** An opener button behind the window, as in the app. */
function Harness({
  onConfirm,
  withField,
  pending,
}: {
  onConfirm: () => void
  withField: boolean
  pending: boolean
}) {
  const [open, setOpen] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {open ? (
        <ConfirmDialog
          testId="window"
          title="Stop agent?"
          body="Closing this tab stops {name}."
          name="Codex $&"
          confirmLabel="Stop agent"
          destructive
          pending={pending}
          field={withField ? field : undefined}
          onCancel={() => setOpen(false)}
          onConfirm={onConfirm}
        >
          {withField ? <input ref={field} aria-label="Name" /> : null}
        </ConfirmDialog>
      ) : null}
    </>
  )
}

function open(options: { withField: boolean; pending: boolean }) {
  const onConfirm = vi.fn()
  const view = render(<Harness onConfirm={onConfirm} {...options} />)
  fireEvent.click(screen.getByText("Open"))
  return { onConfirm, view }
}

const confirmButton = () => screen.getByRole("button", { name: "Stop agent" })

afterEach(() => vi.useRealTimers())

test("it says what happens with the name in the sentence and focuses the confirm button", () => {
  const { onConfirm } = open({ withField: false, pending: false })
  expect(screen.getByRole("alertdialog", { name: "Stop agent?" }).textContent).toContain(
    "Closing this tab stops Codex $&.",
  )
  expect(document.activeElement).toBe(confirmButton())
  fireEvent.click(confirmButton())
  fireEvent.click(confirmButton())
  expect(onConfirm).toHaveBeenCalledOnce()
})

test("after a failed action the window can be answered again", () => {
  vi.useFakeTimers()
  const { onConfirm } = open({ withField: false, pending: false })
  // The action fails and changes nothing, so the window is not drawn again.
  fireEvent.click(confirmButton())
  act(() => vi.advanceTimersByTime(1000))
  fireEvent.click(confirmButton())
  expect(onConfirm).toHaveBeenCalledTimes(2)
  act(() => vi.advanceTimersByTime(1000))
  fireEvent.keyDown(confirmButton(), { key: "Escape" })
  expect(screen.queryByRole("alertdialog")).toBeNull()
})

test("a press outside closes it, but does not run a Cancel with its own meaning", () => {
  open({ withField: false, pending: false })
  fireEvent.mouseDown(screen.getByRole("alertdialog"))
  expect(screen.queryByRole("alertdialog")).toBeNull()

  const onReject = vi.fn()
  render(
    <ConfirmDialog
      testId="merge"
      title="Agent merge"
      confirmLabel="Accept"
      cancelLabel="Reject"
      pending={false}
      onCancel={onReject}
      onConfirm={vi.fn()}
    />,
  )
  fireEvent.mouseDown(screen.getByRole("alertdialog"))
  expect(onReject).not.toHaveBeenCalled()
})

test("the Enter that opened it and a held Enter do not confirm", () => {
  open({ withField: false, pending: false })
  // The browser sends the rest of the opening key press to the newly focused button.
  expect(fireEvent.keyPress(confirmButton(), { key: "Enter", charCode: 13 })).toBe(false)
  expect(fireEvent.keyDown(confirmButton(), { key: "Enter", repeat: true })).toBe(false)
  expect(fireEvent.keyDown(confirmButton(), { key: "Enter" })).toBe(true)
  expect(fireEvent.keyPress(confirmButton(), { key: "Enter", charCode: 13 })).toBe(true)
})

test("Escape cancels, unless the action is running", () => {
  const { view, onConfirm } = open({ withField: false, pending: false })
  view.rerender(<Harness onConfirm={onConfirm} withField={false} pending />)
  fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" })
  expect(screen.getByRole("alertdialog")).toBeTruthy()
  view.rerender(<Harness onConfirm={onConfirm} withField={false} pending={false} />)
  expect(document.activeElement).toBe(confirmButton())
  fireEvent.keyDown(confirmButton(), { key: "Escape" })
  expect(screen.queryByRole("alertdialog")).toBeNull()
})

test("Tab goes from the last button to the first and back", () => {
  open({ withField: false, pending: false })
  const cancel = screen.getByRole("button", { name: "Cancel" })
  fireEvent.keyDown(confirmButton(), { key: "Tab" })
  expect(document.activeElement).toBe(cancel)
  fireEvent.keyDown(cancel, { key: "Tab", shiftKey: true })
  expect(document.activeElement).toBe(confirmButton())
})

test("a window with a field focuses it and Enter in it confirms", () => {
  const { onConfirm } = open({ withField: true, pending: false })
  const field = screen.getByLabelText("Name")
  expect(document.activeElement).toBe(field)
  fireEvent.submit(field)
  expect(onConfirm).toHaveBeenCalledOnce()
})

test("Tab in a larger form skips unchecked choices at its ends", () => {
  render(
    // biome-ignore lint/a11y/noStaticElementInteractions: stands in for a form's dialog element
    <div onKeyDown={keepTabInside}>
      <input type="radio" name="place" aria-label="First" />
      <input type="radio" name="place" aria-label="Second" defaultChecked />
      <button type="button">Save</button>
    </div>,
  )
  const second = screen.getByLabelText("Second")
  act(() => second.focus())
  fireEvent.keyDown(second, { key: "Tab", shiftKey: true })
  expect(document.activeElement).toBe(screen.getByText("Save"))
})
