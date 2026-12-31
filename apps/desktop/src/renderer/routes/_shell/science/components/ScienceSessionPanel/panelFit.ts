/** The gap between cards. A collapsed right panel takes no width and no gap. */
export const CARD_GAP = 12

/** The narrowest the right panel, the Analysis file list and the Tasks board are drawn. */
export const PANEL_DRAWN_MIN_WIDTH = 200
export const ANALYSIS_FILES_DRAWN_MIN_WIDTH = 200
export const ANALYSIS_PREVIEW_PREFERRED_WIDTH = 256
export const TASKS_BOARD_MIN_WIDTH = 320
/** The LaTeX Editor's editor card: the diary narrows before it goes below the preferred width. */
export const LATEX_EDITOR_PREFERRED_WIDTH = 480
export const LATEX_EDITOR_MIN_WIDTH = 360

/**
 * The width the Analysis file list is drawn at: its saved width, or less when the preview
 * beside it would go below its preferred width. `available` is the row's width in px.
 */
export function fitAnalysisFiles(available: number, wanted: number): number {
  const room = available - CARD_GAP - ANALYSIS_PREVIEW_PREFERRED_WIDTH
  return Math.max(ANALYSIS_FILES_DRAWN_MIN_WIDTH, Math.min(wanted, room))
}

/** A row of cards: the main card (flexible) and the right panel. */
export interface PanelRowInput {
  /** Width of the row in px; `Infinity` while it is not measured yet. */
  available: number
  /** The main card: it gives up space down to `preferred` before the panel shrinks, and to `min` last. */
  main: { preferred: number; min: number }
  /** The right panel at its saved width. */
  panel: { wanted: number; min: number }
  /** The user's collapsed choice. */
  userCollapsed: boolean
  /** The user opened the panel while it was collapsed for lack of room. */
  squeezeOpen: boolean
}

/** Drawn widths: `panel` is 0 while the panel is drawn collapsed. */
export interface PanelRowFit {
  open: boolean
  /** Drawn collapsed only because there is no room (the saved choice is open). */
  forcedCollapsed: boolean
  panel: number
}

/**
 * Fit the row in its width without horizontal scrolling. While space runs short
 * the main card first gives up its slack down to its preferred width, then the
 * right panel shrinks to its minimum, then the main card to its minimum. If it
 * still does not fit, the panel is drawn collapsed (its saved choice is kept),
 * unless the user opened it then: the panel is drawn at its own minimum (the main
 * card then goes below its minimum). Saved widths are never changed here.
 */
export function fitPanelRow(input: PanelRowInput): PanelRowFit {
  const { main, panel } = input
  if (input.userCollapsed) return { open: false, forcedCollapsed: false, panel: 0 }

  const room = input.available - CARD_GAP
  const width = Math.max(panel.min, Math.min(panel.wanted, room - main.preferred))
  if (room - width >= main.min) return { open: true, forcedCollapsed: false, panel: width }
  // There is less than the panel's minimum left for it, so a panel the user opened keeps
  // its minimum and its toolbar stays whole; the main card gets what is left.
  if (input.squeezeOpen) return { open: true, forcedCollapsed: false, panel: panel.min }
  return { open: false, forcedCollapsed: true, panel: 0 }
}
