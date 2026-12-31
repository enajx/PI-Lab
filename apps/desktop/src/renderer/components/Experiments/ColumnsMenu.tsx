import { cn } from "@pi-lab/ui"
import { Check, Pin } from "lucide-react"
import { type ReactNode, useRef, useState } from "react"
import { useTranslate } from "../../i18n/language"
import { usePopupDismiss } from "../usePopupDismiss"
import { type ColumnId, HIDEABLE_COLUMNS } from "./experimentTable"

/**
 * The pin button of the table header and its list of columns to show, like the right panel's
 * pin menu. `children` draws the table around the button, so the list is not cut off by it.
 */
export function ColumnsMenu({
  hidden,
  onChange,
  children,
}: {
  hidden: readonly ColumnId[]
  onChange: (hidden: ColumnId[]) => void
  children: (button: ReactNode) => ReactNode
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  usePopupDismiss(open, [button, menu], () => setOpen(false))
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the list, not the window around it.
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") event.preventDefault()
      }}
    >
      {children(
        <button
          ref={button}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t("Columns")}
          title={t("Columns")}
          className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-expanded:text-foreground"
          onClick={() => setOpen(!open)}
        >
          <Pin className="size-3.5" aria-hidden />
        </button>,
      )}
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={t("Columns")}
          className="absolute top-9 right-1 z-30 w-44 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl"
        >
          {HIDEABLE_COLUMNS.map(({ id, label }) => {
            const shown = !hidden.includes(id)
            return (
              <button
                key={id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={shown}
                className="flex w-full items-center gap-2 rounded px-2 py-1 text-start text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground"
                onClick={() =>
                  onChange(shown ? [...hidden, id] : hidden.filter((column) => column !== id))
                }
              >
                <span
                  className={cn(
                    "flex size-3.5 shrink-0 items-center justify-center rounded border",
                    shown ? "border-primary bg-primary text-primary-foreground" : "border-border",
                  )}
                >
                  {shown && <Check className="size-2.5" aria-hidden />}
                </span>
                <span className="min-w-0 truncate">{t(label)}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
