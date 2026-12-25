import { Button } from "@pi-lab/ui"
import { Bot, EyeOff } from "lucide-react"
import { useId, useLayoutEffect, useRef } from "react"
import { createPortal } from "react-dom"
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
  const titleId = useId()
  const descriptionId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    cancel.current?.focus()
    return () => node?.close()
  }, [])

  return createPortal(
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="app-no-drag m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl backdrop:bg-background/75 backdrop:backdrop-blur-sm"
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onCancel()
      }}
    >
      <div className="flex items-start gap-3">
        <div className="rounded-lg bg-accent p-2 text-accent-foreground" aria-hidden>
          <Bot className="size-5" />
        </div>
        <div className="min-w-0">
          <h2 id={titleId} className="font-semibold text-base">
            {agentsRunning ? t("Agents are still running") : t("Background work is still running")}
          </h2>
          <p className="mt-0.5 break-words text-muted-foreground text-sm">{name}</p>
        </div>
      </div>
      <p id={descriptionId} className="mt-4 text-sm">
        {canStopAgents
          ? t(
              "Hide the project to keep its agents running, or stop its agents and remove it from PI Lab. Your project files will stay on disk.",
            )
          : t(
              "Background work must finish before you can remove this project. You can hide the project while work continues.",
            )}
      </p>
      {error && !pending ? (
        <WindowNotice role="alert" testId="remove-project-error" message={error} />
      ) : null}
      <div className="mt-5 grid gap-2">
        <Button variant="outline" onClick={onHide} disabled={pending}>
          <EyeOff className="size-4" aria-hidden />
          {agentsRunning ? t("Hide project and keep agents running") : t("Hide project")}
        </Button>
        {canStopAgents ? (
          <Button variant="destructive" onClick={onStop} disabled={pending}>
            {t("Stop agents and remove project")}
          </Button>
        ) : null}
        <Button ref={cancel} variant="ghost" onClick={onCancel} disabled={pending}>
          {t("Cancel")}
        </Button>
      </div>
    </dialog>,
    document.body,
  )
}
