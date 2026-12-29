import { createContext } from "react"

/**
 * The space in the window's footer for the focused session's usage.
 * Null while the footer is hidden: the session then shows its own row.
 */
export const WindowFooterSlot = createContext<HTMLElement | null>(null)
