import { useEffect, useState } from "react"
import { useTranslate } from "../../../../../i18n/language"

/**
 * Asks before deleting a task that has sub-tasks, saying how many are deleted
 * with it. "Remember my choice" turns the question off (editor setting
 * `confirmSubtaskDelete`, back on in Settings > Tasks).
 */
export function DeleteTaskDialog({
  title,
  subTaskCount,
  onCancel,
  onConfirm,
}: {
  title: string
  subTaskCount: number
  onCancel: () => void
  onConfirm: (remember: boolean) => void
}) {
  const t = useTranslate()
  const [remember, setRemember] = useState(false)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onCancel])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-task-title"
        data-testid="delete-task-dialog"
        className="w-full max-w-sm rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xl"
      >
        <h2 id="delete-task-title" className="font-medium text-foreground text-sm">
          {t("Delete task?")}
        </h2>
        <p className="mt-2 break-words text-foreground text-xs">{title}</p>
        <p className="mt-2 text-muted-foreground text-xs">
          {subTaskCount === 1
            ? t("Its sub-task will also be deleted.")
            : t("Its {count} sub-tasks will also be deleted.").replace(
                "{count}",
                String(subTaskCount),
              )}
        </p>
        <label className="mt-3 flex items-center gap-2 text-muted-foreground text-xs">
          <input
            type="checkbox"
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
          />
          {t("Remember my choice")}
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded border border-border px-3 py-1.5 text-sm hover:bg-accent"
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            // biome-ignore lint/a11y/noAutofocus: the dialog opens from an explicit delete request and confirming is the next expected action.
            autoFocus
            onClick={() => onConfirm(remember)}
            className="rounded bg-destructive px-3 py-1.5 text-sm text-white hover:bg-destructive/90"
          >
            {t("Delete")}
          </button>
        </div>
      </div>
    </div>
  )
}
