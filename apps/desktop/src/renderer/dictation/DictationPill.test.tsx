import { fireEvent, render, screen } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { DictationPill } from "./DictationPill"

test("the listening pill's Enter button transcribes without opening settings", () => {
  const transcribe = vi.fn()
  const openSettings = vi.fn()
  const unused = () => undefined
  const props = {
    state: { phase: "listening" } as const,
    anchor: document.body,
    waveformStyle: "ascii-art" as const,
    level: () => 0,
    bands: () => [],
    download: null,
    promptModel: null,
    onTranscribe: transcribe,
    onDownload: unused,
    onChooseModel: unused,
    onCancelDownload: unused,
    onInsert: unused,
    onCopy: unused,
    onCloseReview: unused,
    onErrorAction: unused,
    onOpenSettings: openSettings,
  }
  render(<DictationPill {...props} />)
  fireEvent.click(screen.getByRole("button", { name: "Transcribe (Enter)" }))
  expect(transcribe).toHaveBeenCalledOnce()
  expect(openSettings).not.toHaveBeenCalled()
})
