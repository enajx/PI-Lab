import { Circle } from "lucide-react"
import { expect, test } from "vitest"
import { useVisualLook } from "../preferences/preferences"
import { act, render, screen } from "../test/render"
import { LookMark } from "./LookMark"
import { VisualLookRoot } from "./VisualLookRoot"

const KEY = "pi-lab.visualLook"

/** One marker and a button per look, as Settings offers them. */
function Harness() {
  const [look, setLook] = useVisualLook()
  return (
    <>
      <VisualLookRoot />
      <output>{look}</output>
      <button type="button" onClick={() => setLook("ascii")}>
        ASCII
      </button>
      <button type="button" onClick={() => setLook("default")}>
        Default
      </button>
      <LookMark kind="busy" className="size-3">
        <Circle data-testid="usual-icon" />
      </LookMark>
    </>
  )
}

test("Default keeps the usual icon, and a look replaces it at once and is saved", () => {
  render(<Harness />)
  expect(screen.getByTestId("usual-icon")).toBeTruthy()
  expect(document.documentElement.dataset.visualLook).toBeUndefined()

  act(() => screen.getByRole("button", { name: "ASCII" }).click())
  expect(screen.queryByTestId("usual-icon")).toBeNull()
  expect(screen.getByTestId("look-mark").dataset).toMatchObject({ look: "ascii", mark: "busy" })
  expect(document.documentElement.dataset.visualLook).toBe("ascii")
  expect(localStorage.getItem(KEY)).toBe("ascii")

  act(() => screen.getByRole("button", { name: "Default" }).click())
  expect(screen.getByTestId("usual-icon")).toBeTruthy()
  expect(document.documentElement.dataset.visualLook).toBeUndefined()
})

test("an unknown saved look uses Default", () => {
  localStorage.setItem(KEY, "neon")
  render(<Harness />)
  expect(screen.getByRole("status").textContent).toBe("default")
})

test("a look chosen in another window, such as for the tray, is followed", () => {
  render(<Harness />)
  localStorage.setItem(KEY, "halfdots")
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }))
  })
  expect(document.documentElement.dataset.visualLook).toBe("halfdots")
  expect(screen.getByTestId("look-mark").dataset.look).toBe("halfdots")
})
