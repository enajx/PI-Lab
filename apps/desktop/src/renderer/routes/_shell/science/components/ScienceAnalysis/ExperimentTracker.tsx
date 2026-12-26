import { useQuery } from "@tanstack/react-query"
import { FlaskConical, X } from "lucide-react"
import { useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { headerIconButtonClass } from "../../../../../components/HeaderShortcuts/HeaderShortcuts"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useExperimentTracker } from "../../../../../preferences/preferences"
import { desktopIpc } from "../../../../../trpc/client"

/** Only opening the dialog reads the tracker configuration or contacts the hub. */
export function ExperimentTracker({ repoPath }: { repoPath: string | null }) {
  const t = useTranslate()
  const [enabled] = useExperimentTracker()
  const [open, setOpen] = useState(false)
  if (!enabled) return null
  return (
    <>
      <button
        type="button"
        className={headerIconButtonClass}
        title={t("Experiment tracker")}
        aria-label={t("Experiment tracker")}
        data-feature-label={t("Experiment tracker")}
        data-feature-help={t("View the local exp-tracking dashboard")}
        onClick={() => setOpen(true)}
      >
        <FlaskConical className="size-3.5" aria-hidden />
      </button>
      {open ? <TrackerDialog repoPath={repoPath} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

/** Keep the dashboard in a separate origin, like local notebooks. */
function TrackerDialog({ repoPath, onClose }: { repoPath: string | null; onClose: () => void }) {
  const t = useTranslate()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  const tracker = useQuery({
    queryKey: ["experiment-tracker", repoPath],
    queryFn: () => desktopIpc().desktop.experimentTracker.query({ repoPath }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  return createPortal(
    <dialog
      ref={ref}
      aria-label={t("Experiment tracker")}
      onCancel={onClose}
      className="app-no-drag m-auto h-[calc(100vh-3rem)] w-[calc(100vw-3rem)] overflow-hidden rounded-lg border border-border bg-background text-foreground shadow-xl backdrop:bg-background/75"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between border-border border-b px-4 py-2 text-sm">
          {t("Experiment tracker")}
          <button
            type="button"
            aria-label={t("Close experiment tracker")}
            className={headerIconButtonClass}
            onClick={onClose}
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
        {tracker.isPending ? (
          <p className="p-4 text-sm">{t("Connecting to the experiment tracker…")}</p>
        ) : tracker.isError ? (
          <div className="space-y-2 p-4 text-sm">
            <p>
              {t(
                "Could not open the local experiment tracker. Check its configuration and start it with exptrack serve.",
              )}
            </p>
            <WindowNotice
              role="alert"
              testId="experiment-tracker-error"
              message={tracker.error.message}
            />
            <button
              type="button"
              className="rounded-md border border-border px-3 py-1 hover:bg-accent"
              onClick={() => void tracker.refetch()}
            >
              {t("Retry")}
            </button>
          </div>
        ) : (
          <iframe
            title={t("Experiment tracker")}
            src={tracker.data}
            sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"
            referrerPolicy="no-referrer"
            className="min-h-0 w-full flex-1 border-0"
          />
        )}
      </div>
    </dialog>,
    document.body,
  )
}
