import { expect, test } from "vitest"
import { waveformForLook } from "./Waveform"

test("the visual look brings its own waveform, and Default keeps the chosen style", () => {
  expect(waveformForLook("default", "lines")).toBe("lines")
  expect(waveformForLook("ascii", "lines")).toBe("ascii-art")
  expect(waveformForLook("halfdots", "lines")).toBe("halfdots")
  expect(waveformForLook("terminal", "lines")).toBe("terminal")
})
