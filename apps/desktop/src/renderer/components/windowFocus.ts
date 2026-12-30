import { type KeyboardEvent, type RefObject, useLayoutEffect, useState } from "react"

const TABBABLE =
  'a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, summary, iframe, [tabindex]:not([tabindex="-1"])'

/** Tab from the last control of a window goes to its first one, and Shift+Tab back. */
export function keepTabInside(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "Tab" || event.defaultPrevented) return
  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(TABBABLE)).filter(
    (control) =>
      control.tabIndex >= 0 &&
      // The browser's Tab stops only at the checked choice of a group.
      !(control instanceof HTMLInputElement && control.type === "radio" && !control.checked),
  )
  const [from, to] = event.shiftKey
    ? [controls[0], controls.at(-1)]
    : [controls.at(-1), controls[0]]
  if (event.target !== from && event.target !== event.currentTarget) return
  event.preventDefault()
  to?.focus()
}

/** The last focused element outside every menu and window. */
let pageFocus: HTMLElement | null = null
document.addEventListener("focusin", ({ target }) => {
  if (!(target instanceof HTMLElement)) return
  if (!target.closest('dialog, [role="menu"], [role="dialog"], [role="alertdialog"]'))
    pageFocus = target
})

/**
 * Give focus back after a window closed, when `previous` is gone: the item of a menu that opened
 * the window closes with its menu, so focus goes to where it was before the menu.
 */
export function returnFocus(previous: Element | null): void {
  if (previous instanceof HTMLElement && previous.isConnected && previous !== document.body)
    previous.focus()
  else pageFocus?.focus()
}

/**
 * For a larger form in its own layout: focus its `first` control (a selector) when it opens,
 * unless one of its fields took the focus, and give the focus back when it closes.
 */
export function useWindowFocus(panel: RefObject<HTMLElement | null>, first: string): void {
  const [previous] = useState(() => document.activeElement)
  useLayoutEffect(() => {
    const node = panel.current
    if (node && !node.contains(document.activeElement))
      (node.querySelector<HTMLElement>(first) ?? node).focus()
    return () => returnFocus(previous)
  }, [panel, first, previous])
}
