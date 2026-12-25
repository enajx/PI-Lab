import { Bot, Plus } from "lucide-react"
import { useRef, useState } from "react"
import { useTranslate } from "../i18n/language"
import { usePopupDismiss } from "./usePopupDismiss"

/** Project and Analysis open the same agent chooser from the plus menu. */
export function StartAgentMenu({
  panel,
  onStart,
}: {
  panel: "central" | "analysis"
  onStart: () => void
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  usePopupDismiss(open, [menu], () => setOpen(false))
  return (
    <div ref={menu} className="relative @max-[360px]/controls:static">
      <button
        type="button"
        data-testid={`${panel}-add-menu`}
        title={t("Add pane")}
        aria-label={t("Add pane")}
        data-feature-help={t("Start a coding agent in this project workspace.")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Plus className="size-4" aria-hidden />
      </button>
      {open && (
        <div
          data-testid={`${panel}-add-menu-options`}
          role="menu"
          className="absolute top-8 end-0 z-30 w-max min-w-36 rounded-md border border-border bg-popover p-1 shadow-lg @max-[360px]/controls:top-full @max-[360px]/controls:end-auto @max-[360px]/controls:start-1"
        >
          <button
            type="button"
            role="menuitem"
            data-testid={`${panel}-add-agent`}
            onClick={() => {
              setOpen(false)
              onStart()
            }}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent"
          >
            <Bot className="size-3.5" aria-hidden />
            {t("Start agent")}
          </button>
        </div>
      )}
    </div>
  )
}
