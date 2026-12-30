import { X } from "lucide-react"
import { type ReactNode, useId, useLayoutEffect, useRef } from "react"
import { keepTabInside } from "../components/windowFocus"
import { useTranslate } from "../i18n/language"

/** The small gray button on an agent's card: Import threads, Sign in, Install and Details. */
export const SETUP_ACTION =
  "h-6 bg-muted px-2 font-normal text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"

/** Show instructions or a thread preview without stretching the wizard's agent grid. */
export function SetupActionDialog({
  title,
  pending,
  onClose,
  children,
}: {
  title: string
  pending: boolean
  onClose: () => void
  children: ReactNode
}) {
  const t = useTranslate()
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current
    if (node?.showModal) node.showModal()
    else node?.setAttribute("open", "")
    return () => node?.close?.()
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-modal="true"
      aria-labelledby={id}
      className="app-no-drag m-auto w-[min(28rem,90vw)] rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl backdrop:bg-background/50"
      onKeyDown={keepTabInside}
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onClose()
      }}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id={id} className="font-semibold text-sm">
          {title}
        </h2>
        <button
          type="button"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          disabled={pending}
          aria-label={t("Close")}
          onClick={onClose}
        >
          <X aria-hidden className="size-4" />
        </button>
      </div>
      {children}
    </dialog>
  )
}
