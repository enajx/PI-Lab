/**
 * Places dictated text can go. Terminal and editor panes register themselves here while
 * mounted; the dictation shortcut picks the one that holds keyboard focus. The kind list
 * includes agent chat composers.
 */

export type DictationTargetKind = "terminal" | "editor" | "composer"

export interface DictationTarget {
  kind: DictationTargetKind
  /** The pane: focus inside it makes this the target, and the overlay sits at its bottom. */
  element: HTMLElement
  /** Insert text at the cursor as typed input (a terminal never gets Enter). */
  insert: (text: string) => void
  /** Give keyboard focus back to the pane. */
  focus: () => void
}

const targets = new Set<DictationTarget>()
let lastFocused: DictationTarget | null = null

/** Register a target while its pane is mounted. Returns the function that removes it. */
export function registerDictationTarget(target: DictationTarget): () => void {
  targets.add(target)
  const onFocusIn = (): void => {
    lastFocused = target
  }
  target.element.addEventListener("focusin", onFocusIn)
  if (target.element.contains(document.activeElement)) lastFocused = target
  return () => {
    targets.delete(target)
    target.element.removeEventListener("focusin", onFocusIn)
    if (lastFocused === target) lastFocused = null
  }
}

/** The target whose pane holds keyboard focus now, or null. */
export function focusedDictationTarget(): DictationTarget | null {
  const active = document.activeElement
  if (!active) return null
  for (const target of targets) if (target.element.contains(active)) return target
  return null
}

/**
 * The target that last held keyboard focus, or null. Used when focus has moved away on
 * purpose, as in the command palette's dictation history picker.
 */
export function lastFocusedDictationTarget(): DictationTarget | null {
  return lastFocused
}

/** Resolve the visible pane for a clicked shortcut. A session shortcut stays in its own pane. */
export function clickedDictationTarget(scope: HTMLElement | null): DictationTarget | null {
  const visible = (target: DictationTarget | null): target is DictationTarget =>
    target?.element.isConnected === true &&
    target.element.checkVisibility({ visibilityProperty: true }) &&
    (scope === null || scope.contains(target.element))
  const focused = focusedDictationTarget()
  if (visible(focused)) return focused
  if (visible(lastFocused)) return lastFocused
  if (scope) {
    for (const target of targets) if (visible(target)) return target
  }
  return null
}
