import { describe, expect, test } from "vitest"
import { fitAnalysisFiles, fitPanelRow, type PanelRowInput } from "./panelFit"

/** Tasks: the board and the right panel, saved at 500. */
function tasks(available: number, squeezeOpen: boolean, userCollapsed: boolean): PanelRowInput {
  return {
    available,
    main: { preferred: 320, min: 320 },
    panel: { wanted: 500, min: 300 },
    userCollapsed,
    squeezeOpen,
  }
}

/** The LaTeX Editor: its editor card narrows below its preferred width before the panel collapses. */
function latex(available: number): PanelRowInput {
  return { ...tasks(available, false, false), main: { preferred: 480, min: 360 } }
}

describe("fitPanelRow", () => {
  test("with room the panel keeps its saved width, then shrinks to its minimum, then collapses", () => {
    expect(fitPanelRow(tasks(1400, false, false))).toEqual({
      open: true,
      forcedCollapsed: false,
      panel: 500,
    })
    expect(fitPanelRow(tasks(732, false, false))).toMatchObject({ open: true, panel: 400 })
    expect(fitPanelRow(tasks(632, false, false))).toMatchObject({ open: true, panel: 300 })
    expect(fitPanelRow(tasks(631, false, false))).toEqual({
      open: false,
      forcedCollapsed: true,
      panel: 0,
    })
  })

  test("the main card goes below its preferred width before the panel collapses", () => {
    // 480 + 12 + panel = 892 -> panel 400.
    expect(fitPanelRow(latex(892))).toMatchObject({ open: true, panel: 400 })
    // 360 + 12 + 300 = 672 is the smallest open layout.
    expect(fitPanelRow(latex(672))).toMatchObject({ open: true, panel: 300 })
    expect(fitPanelRow(latex(671))).toMatchObject({ open: false, forcedCollapsed: true })
  })

  test("a panel opened while short of room is drawn at its minimum", () => {
    expect(fitPanelRow(tasks(600, true, false))).toEqual({
      open: true,
      forcedCollapsed: false,
      panel: 300,
    })
  })

  test("a panel the user collapsed stays collapsed and is not counted as forced", () => {
    expect(fitPanelRow(tasks(1400, false, true))).toEqual({
      open: false,
      forcedCollapsed: false,
      panel: 0,
    })
  })

  test("an unmeasured row keeps the saved width", () => {
    expect(fitPanelRow(tasks(Number.POSITIVE_INFINITY, false, false))).toMatchObject({
      open: true,
      panel: 500,
    })
  })
})

test("the Analysis file list keeps its saved width until the preview needs the room", () => {
  expect(fitAnalysisFiles(Number.POSITIVE_INFINITY, 300)).toBe(300)
  // 300 + 12 + 256 = 568 is the narrowest row that fits both.
  expect(fitAnalysisFiles(568, 300)).toBe(300)
  expect(fitAnalysisFiles(500, 300)).toBe(232)
  expect(fitAnalysisFiles(400, 300)).toBe(200)
})
