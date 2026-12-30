import { cn } from "@pi-lab/ui"
import { Bot, FileText, Plus, TerminalSquare } from "lucide-react"
import { useRef, useState } from "react"
import { useTranslate } from "../i18n/language"
import { usePopupDismiss } from "./usePopupDismiss"

/** The + menu of the central panel, the Analysis preview and the right panel. */
export function AddPaneMenu({
  panel,
  onAgent,
  onTerminal,
  onFile,
}: {
  panel: "central" | "analysis" | "right-sidebar"
  /** Open the agent chooser. */
  onAgent: () => void
  onTerminal: () => void
  /** Ask for the new file's name. */
  onFile: () => void
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  usePopupDismiss(open, [menu], () => setOpen(false))
  const inSidebar = panel === "right-sidebar"
  return (
    <div ref={menu} className="ux-add-pane relative @max-[360px]/controls:static">
      <button
        type="button"
        data-testid={`${panel}-add-menu`}
        title={t("Add pane")}
        aria-label={t("Add pane")}
        data-feature-help={t("Start an agent, open a terminal or create a file.")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
          inSidebar ? "size-6" : "size-7",
        )}
      >
        <Plus className={inSidebar ? "size-3.5" : "size-4"} aria-hidden />
      </button>
      {open && (
        <div
          data-testid={`${panel}-add-menu-options`}
          role="menu"
          className="absolute top-8 end-0 z-30 w-max min-w-36 rounded-md border border-border bg-popover p-1 shadow-lg @max-[360px]/controls:top-full @max-[360px]/controls:end-auto @max-[360px]/controls:start-1"
        >
          {[
            { id: "agent", label: t("Start agent"), Icon: Bot, run: onAgent },
            { id: "terminal", label: t("New terminal"), Icon: TerminalSquare, run: onTerminal },
            { id: "file", label: t("New file"), Icon: FileText, run: onFile },
          ].map(({ id, label, Icon, run }) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              data-testid={`${panel}-add-${id}`}
              onClick={() => {
                setOpen(false)
                run()
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-sm hover:bg-accent"
            >
              <Icon className="size-3.5" aria-hidden />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
