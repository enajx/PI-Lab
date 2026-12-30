import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { UpdateNotice } from "./UpdateNotice"

afterEach(() => vi.useRealTimers())

test("a ready-update notice closes after four seconds or on dismissal", () => {
  vi.useFakeTimers()
  const { rerender } = render(
    <UpdateNotice
      message="PI Lab 1.2 is ready to install on restart."
      isError={false}
      download={null}
    />,
  )
  expect(screen.getByRole("status").textContent).toContain("ready to install on restart")
  act(() => vi.advanceTimersByTime(3999))
  expect(screen.queryByRole("status")).not.toBeNull()
  act(() => vi.advanceTimersByTime(1))
  expect(screen.queryByRole("status")).toBeNull()
  rerender(<UpdateNotice message="Updated to PI Lab 1.2" isError={false} download={null} />)
  fireEvent.click(screen.getByRole("button", { name: "Dismiss update notification" }))
  expect(screen.queryByRole("status")).toBeNull()
})

test("a download notice shows the downloaded share, has no time limit and stays dismissed", () => {
  vi.useFakeTimers()
  const notice = (percent: number | null) => (
    <UpdateNotice message="Downloading PI Lab 1.2" isError={false} download={{ percent }} />
  )
  const { rerender } = render(notice(null))
  const bar = () => screen.getByRole("progressbar", { name: "Download progress" })
  expect(bar().getAttribute("aria-valuenow")).toBeNull()
  expect(screen.queryByTestId("notice-countdown")).toBeNull()
  rerender(notice(42.4))
  expect(bar().getAttribute("aria-valuenow")).toBe("42")
  expect((bar().firstElementChild as HTMLElement).style.width).toBe("42.4%")
  act(() => vi.advanceTimersByTime(60_000))
  fireEvent.click(screen.getByRole("button", { name: "Dismiss update notification" }))
  rerender(notice(80))
  expect(screen.queryByRole("progressbar")).toBeNull()
})
