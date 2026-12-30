import { ConfirmDialog } from "../../../../components/ConfirmDialog"
import { useTranslate } from "../../../../i18n/language"
import { WindowNotice } from "../../../../notifications/WindowNotice"

interface Props {
  name: string
  agentsRunning: boolean
  canStopAgents: boolean
  pending: boolean
  error: string | null
  onCancel: () => void
  onHide: () => void
  onStop: () => void
}

/** Ask before removing a project whose sessions or background work are still active. */
export function RemoveProjectDialog({
  name,
  agentsRunning,
  canStopAgents,
  pending,
  error,
  onCancel,
  onHide,
  onStop,
}: Props) {
  const t = useTranslate()
  const hide = { label: t("Hide project"), onChoose: onHide }
  return (
    <ConfirmDialog
      testId="remove-project-dialog"
      title={agentsRunning ? t("Agents are still running") : t("Background work is still running")}
      body={
        canStopAgents
          ? t(
              "Hide {name} to keep its agents running, or stop them and remove it from PI Lab. Its files stay on disk.",
            )
          : t(
              "You can remove {name} when its background work has finished. Until then you can hide it.",
            )
      }
      name={name}
      confirmLabel={canStopAgents ? t("Stop and remove") : hide.label}
      destructive={canStopAgents}
      others={canStopAgents ? [hide] : undefined}
      pending={pending}
      onCancel={onCancel}
      onConfirm={canStopAgents ? onStop : onHide}
    >
      {error && !pending ? (
        <WindowNotice role="alert" testId="remove-project-error" message={error} />
      ) : null}
    </ConfirmDialog>
  )
}
