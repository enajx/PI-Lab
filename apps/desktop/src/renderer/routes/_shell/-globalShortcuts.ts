import { useNavigate } from "@tanstack/react-router"
import { useLayoutEffect, useRef } from "react"
import { isProjectPath } from "../../machines/projectRoute"
import { notesActionSearch } from "../../Notes/noteState"
import { escapeIsFree } from "../../shortcuts/keyGuards"
import { eventMatchesShortcut, matchesBinding, paletteForKeydown } from "../../shortcuts/shortcuts"
import { rememberSettingsReturnRoute } from "./-settingsReturnRoute"

/**
 * Tab opens Decisions mode, Next decision advances, and Shift+Tab restores the previous route.
 * These keys use the same focus rules as the Dashboard shortcut.
 * App-global keyboard shortcuts. ⌘, (rebindable) opens Settings; ⇧⌘P (rebindable) opens the
 * command palette, and so does ⌘P outside a project view (inside one, ⌘P opens the project
 * palette). ⌘Escape (rebindable) opens the Projects Dashboard, but only when Escape is free
 * (see {@link escapeIsFree}): focus in an editor, terminal or text field, or an open dialog,
 * menu or popover, keeps the key. ⇧⌘N (rebindable) opens Notes with a new note. Handlers read the *current* binding at event time, so a
 * rebind in Settings takes effect with no listener re-subscription.
 */
export function useGlobalShortcuts(
  pathname: string,
  search: object,
  onCommandPalette: () => void,
): void {
  const navigate = useNavigate()
  const paletteRef = useRef(onCommandPalette)
  paletteRef.current = onCommandPalette
  const routeRef = useRef({ pathname, search })
  const beforeDecisions = useRef<typeof routeRef.current>({ pathname: "/", search: {} })
  routeRef.current = { pathname, search }
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[data-shortcut-recording="true"]')) return
      const route = routeRef.current
      const inDecisions =
        route.pathname === "/attention" &&
        "decisions" in route.search &&
        route.search.decisions === true
      if (inDecisions && eventMatchesShortcut(event, "leave-decisions")) {
        if (!escapeIsFree(event)) return
        event.preventDefault()
        const previous = beforeDecisions.current
        void navigate({ to: previous.pathname as never, search: previous.search as never })
        return
      }
      if (
        inDecisions ? eventMatchesShortcut(event, "next-decision") : matchesBinding(event, "Tab")
      ) {
        if (!escapeIsFree(event)) return
        event.preventDefault()
        if (inDecisions) {
          window.dispatchEvent(new Event("next-decision"))
        } else {
          beforeDecisions.current = route
          void navigate({ to: "/attention", search: { decisions: true } })
        }
        return
      }
      const palette = paletteForKeydown(event)
      if (palette === "global") {
        event.preventDefault()
        paletteRef.current()
        return
      }
      // The mounted project palette answers this key in its own listener.
      if (palette === "project") return
      if (eventMatchesShortcut(event, "go-to-dashboard")) {
        if (!escapeIsFree(event)) return
        // Stop here so the plain-Escape handlers (project view, Settings) do not also act.
        event.preventDefault()
        event.stopPropagation()
        void navigate({ to: "/" })
        return
      }
      if (routeRef.current.pathname.startsWith("/settings")) return
      if (eventMatchesShortcut(event, "new-note")) {
        event.preventDefault()
        void navigate({
          to: "/notes",
          search: notesActionSearch(routeRef.current.pathname, routeRef.current.search, "new"),
        })
        return
      }
      if (eventMatchesShortcut(event, "open-settings")) {
        event.preventDefault()
        rememberSettingsReturnRoute(routeRef.current)
        void navigate({ to: "/settings" })
      } else if (
        eventMatchesShortcut(event, "quick-open") &&
        isProjectPath(routeRef.current.pathname)
      ) {
        // This listener is installed before transient Settings listeners, so it prevents a
        // just-closed shortcut recorder from swallowing ⌘F during navigation back to a project.
        event.preventDefault()
        window.dispatchEvent(new Event("pi-lab:open-project-file-finder"))
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [navigate])
}
