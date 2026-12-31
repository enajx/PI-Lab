import { FlaskConical, X } from "lucide-react"
import { useLayoutEffect, useRef } from "react"
import { createPortal } from "react-dom"
import { useTranslate } from "../../i18n/language"
import { Overview } from "./Overview"

/** Show experiments of all projects in a wide window, without leaving the active project. */
export function OverviewDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const t = useTranslate()
  const title = t("All experiments")
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    node?.showModal()
    return () => node?.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      className="app-no-drag m-auto h-[min(90vh,60rem)] w-[min(95vw,78rem)] overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-xl backdrop:bg-background/70"
    >
      <div className="flex h-full min-w-0 flex-col text-sm">
        <header className="flex shrink-0 items-center gap-2 border-border border-b px-5 py-3">
          <FlaskConical aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <h2 title={title} className="min-w-0 flex-1 truncate font-medium">
            {title}
          </h2>
          <button
            aria-label={t("Close")}
            type="button"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={onClose}
          >
            <X className="size-4" aria-hidden />
          </button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
          <Overview projectId={projectId} onClose={onClose} />
        </div>
      </div>
    </dialog>,
    document.body,
  )
}
