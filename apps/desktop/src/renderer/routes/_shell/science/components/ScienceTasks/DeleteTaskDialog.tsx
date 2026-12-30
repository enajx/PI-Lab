import { useState } from "react"
import { ConfirmDialog } from "../../../../../components/ConfirmDialog"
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

  return (
    <ConfirmDialog
      testId="delete-task-dialog"
      title={t("Delete task?")}
      body={
        subTaskCount === 1
          ? t("{name} and its sub-task will be deleted.")
          : t("{name} and its {count} sub-tasks will be deleted.").replace(
              "{count}",
              String(subTaskCount),
            )
      }
      name={title}
      confirmLabel={t("Delete")}
      destructive
      pending={false}
      onCancel={onCancel}
      onConfirm={() => onConfirm(remember)}
    >
      <label className="flex items-center gap-2 text-muted-foreground">
        <input
          type="checkbox"
          checked={remember}
          onChange={(event) => setRemember(event.target.checked)}
        />
        {t("Remember my choice")}
      </label>
    </ConfirmDialog>
  )
}
