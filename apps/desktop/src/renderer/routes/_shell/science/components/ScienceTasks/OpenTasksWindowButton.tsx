import { AppWindow } from "lucide-react"
import { headerIconButtonClass } from "../../../../../components/HeaderShortcuts/HeaderShortcuts"
import { useTranslate } from "../../../../../i18n/language"
import { desktopIpc } from "../../../../../trpc/client"
import { isTasksWindow } from "../../../utils/tasksWindow"

/**
 * The Tasks header's "Open in new window": opens (or shows) the Tasks window on
 * the chosen project. The window reopens where it was last closed. Not shown in
 * the Tasks window itself.
 */
export function OpenTasksWindowButton({
  visible,
  projectId,
  machineId,
  onError,
}: {
  visible: boolean
  projectId: string | null
  machineId: string | null
  onError: (message: string | null) => void
}) {
  const t = useTranslate()
  if (!visible || isTasksWindow()) return null
  return (
    <button
      type="button"
      data-testid="tasks-open-window"
      aria-label={t("Open in new window")}
      title={t("Open in new window")}
      data-feature-label={t("Open in new window")}
      data-feature-help={t("Open Tasks in its own window, which reopens where you left it")}
      onClick={() => {
        onError(null)
        desktopIpc()
          .desktop.openTasksWindow.mutate({ projectId, machineId })
          .catch((cause: unknown) =>
            onError(cause instanceof Error ? cause.message : String(cause)),
          )
      }}
      className={headerIconButtonClass}
    >
      <AppWindow className="size-3.5 shrink-0" aria-hidden />
    </button>
  )
}
