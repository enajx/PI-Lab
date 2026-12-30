import type { LucideIcon } from "lucide-react"
import { useEffect, useRef } from "react"
import { createPortal } from "react-dom"
import { usePopupDismiss } from "../../../components/usePopupDismiss"

/** Where the menu opens, and the element that gets the focus back on Escape. */
export interface PaperMenuPlace {
  x: number
  y: number
  trigger: HTMLElement
}

/** The right-click menu of a paper, in the Library and in a project's Zotero files. */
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
        if (event.key === "Escape") place.trigger.focus()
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
    document.body,
  )
}
