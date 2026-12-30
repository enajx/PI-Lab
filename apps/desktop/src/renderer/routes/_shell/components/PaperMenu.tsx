import type { LucideIcon } from "lucide-react"
import { type KeyboardEvent, type MouseEvent, useEffect, useRef } from "react"
import { createPortal } from "react-dom"
import { usePopupDismiss } from "../../../components/usePopupDismiss"

/** Open the menu at the pointer, or below the row for the keyboard. Returns the row's handlers. */
export function menuHandlers(open: (place: PaperMenuPlace) => void) {
  return {
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
      open({ trigger: event.currentTarget, x: event.clientX, y: event.clientY })
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return
      event.preventDefault()
      const { left, bottom } = event.currentTarget.getBoundingClientRect()
      open({ trigger: event.currentTarget, x: left, y: bottom })
    },
  }
}

/** Where the menu opens, and the element that gets the focus back on Escape. */
export interface PaperMenuPlace {
  x: number
  y: number
  trigger: HTMLElement
}

/** The right-click menu of a paper or an experiment. */
export function PaperMenu({
  label,
  place,
  items,
  onClose,
}: {
  label: string
  place: PaperMenuPlace
  items: { label: string; icon: LucideIcon; disabled: boolean; run: () => void }[]
  onClose: () => void
}) {
  const popup = useRef<HTMLDivElement>(null)
  usePopupDismiss(true, [popup], onClose)
  useEffect(() => popup.current?.querySelector("button")?.focus(), [])
  return createPortal(
    <div
      role="menu"
      aria-label={label}
      ref={popup}
      className="app-no-drag fixed z-50 w-48 rounded-lg border border-border bg-popover p-1 text-popover-foreground text-sm shadow-xl"
      style={{
        left: Math.max(0, Math.min(place.x, window.innerWidth - 200)),
        top: Math.max(0, Math.min(place.y, window.innerHeight - 20 - items.length * 36)),
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // Close the menu only, not the window it opened from.
          event.preventDefault()
          place.trigger.focus()
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
        event.preventDefault()
        const buttons = Array.from(event.currentTarget.querySelectorAll("button"))
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const offset = event.key === "ArrowDown" ? 1 : -1
        buttons[(index + buttons.length + offset) % buttons.length]?.focus()
      }}
    >
      {items.map(({ label: text, icon: Icon, disabled, run }) => (
        <button
          key={text}
          type="button"
          role="menuitem"
          disabled={disabled}
          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent focus-visible:bg-accent disabled:opacity-50"
          onClick={() => {
            onClose()
            run()
          }}
        >
          <Icon aria-hidden className="size-4 shrink-0" />
          {text}
        </button>
      ))}
    </div>,
    // The page behind an open window cannot be clicked, so the menu goes in that window.
    place.trigger.closest("dialog") ?? document.body,
  )
}
