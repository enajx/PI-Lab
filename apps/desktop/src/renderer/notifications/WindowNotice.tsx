import { CircleAlert, Info, X } from "lucide-react"
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"
import { type DesktopError, RELEASES_PAGE } from "../../shared/desktopError"
import { useTranslate } from "../i18n/language"
import "./windowNotice.css"

const WINDOW_NOTICE_MS = 4_000
type DismissReason = "manual" | "timeout"
type NoticeRole = "alert" | "status"
/** Hidden tabs stay mounted. Show and time their notices only while the tab is visible. */
export const WindowNoticesVisible = createContext(true)
const NoticeArea = createContext<HTMLDivElement | null | undefined>(undefined)
const stack =
  "app-no-drag pointer-events-none fixed right-0 bottom-5 z-[300] flex max-h-[44vh] w-[min(100vw,22rem)] flex-col items-end gap-2 overflow-y-auto p-4"

/** Native modal dialogs make the rest of the window inert, including its dismiss buttons. */
function useOpenDialog(): HTMLDialogElement | null {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null)
  useLayoutEffect(() => {
    // The last one is on top: windows are added to the page as they open.
    const refresh = () =>
      setDialog(
        Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]")).at(-1) ?? null,
      )
    refresh()
    document.addEventListener("toggle", refresh, true)
    // A dialog may have left the document before its close event fires.
    dialog?.addEventListener("close", refresh)
    return () => {
      document.removeEventListener("toggle", refresh, true)
      dialog?.removeEventListener("close", refresh)
    }
  }, [dialog])
  return dialog
}

/** Keep all notices in one stack so errors and status messages cannot overlap. */
export function WindowNoticeArea({ children }: { children: ReactNode }) {
  const [area, setArea] = useState<HTMLDivElement | null>(null)
  const dialog = useOpenDialog()
  const notices = <div ref={setArea} data-window-alerts className={stack} />
  return (
    <NoticeArea.Provider value={area}>
      {children}
      <DesktopErrorNotices />
      {dialog ? createPortal(notices, dialog) : notices}
    </NoticeArea.Provider>
  )
}

/**
 * Expire after four seconds unless the caller needs the user to resolve a blocking error, or
 * the notice follows a running download (`progress`): then its line shows the finished share and it
 * stays until the download ends or the user dismisses it.
 */
export function WindowNotice({
  message,
  role,
  testId,
  dismissLabel,
  action,
  persistent,
  progress,
  onDismiss,
}: {
  message: string
  role: NoticeRole
  testId?: string
  dismissLabel?: string
  action?: ReactNode
  persistent?: boolean
  /** The downloaded share, 0 to 100; null while the size is unknown. */
  progress?: { percent: number | null }
  onDismiss?: (reason: DismissReason) => void
}) {
  const t = useTranslate()
  const area = useContext(NoticeArea)
  const tabVisible = useContext(WindowNoticesVisible)
  const [visible, setVisible] = useState(true)
  const callback = useRef(onDismiss)
  callback.current = onDismiss
  const timer = useRef<number | undefined>(undefined)
  const timed = !persistent && !progress

  // Moving an alert into or out of a dialog remounts its line without restarting its timer.
  const startedAt = useRef<number | null>(null)
  const syncCountdown = useCallback((line: HTMLSpanElement | null) => {
    if (line && startedAt.current !== null) {
      line.style.animationDelay = `${startedAt.current - performance.now()}ms`
    }
  }, [])

  function dismiss(reason: DismissReason) {
    window.clearTimeout(timer.current)
    setVisible(false)
    callback.current?.(reason)
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new message clears the previous dismissal
  useEffect(() => setVisible(true), [message, persistent])

  // biome-ignore lint/correctness/useExhaustiveDependencies: message changes restart the timer, dismiss reads the latest callback via a ref
  useLayoutEffect(() => {
    if (!tabVisible || !visible || !timed) return
    startedAt.current = performance.now()
    timer.current = window.setTimeout(() => dismiss("timeout"), WINDOW_NOTICE_MS)
    return () => {
      startedAt.current = null
      window.clearTimeout(timer.current)
    }
  }, [message, timed, tabVisible, visible])

  if (!tabVisible || !visible) return null
  const notice = (
    // biome-ignore lint/a11y/noStaticElementInteractions: portal events must not close the source menu or activate its parent card
    // biome-ignore lint/a11y/useKeyWithClickEvents: only prevent bubbling from the actual buttons
    <div
      role={role}
      data-testid={testId}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      className="pointer-events-auto relative flex max-w-full shrink-0 items-start gap-2 rounded-xl border border-border bg-popover p-2.5 text-popover-foreground text-xs leading-4 shadow-md"
    >
      {progress ? <NoticeProgress percent={progress.percent} /> : null}
      {timed && (
        <span
          key={message}
          aria-hidden
          ref={syncCountdown}
          data-testid="notice-countdown"
          className="notice-countdown pointer-events-none absolute inset-x-2 bottom-0 h-0.5 origin-left rounded-full bg-notice-accent"
          style={{ animationDuration: `${WINDOW_NOTICE_MS}ms` }}
        />
      )}
      {role === "alert" ? (
        <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" />
      ) : (
        <Info aria-hidden className="mt-0.5 size-3.5 shrink-0 text-notice-accent" />
      )}
      <div className="min-w-0 flex-1">
        <p className="max-h-[24vh] cursor-text select-text overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
          {message}
        </p>
        {action ? <div className="mt-2 flex flex-wrap items-center gap-2">{action}</div> : null}
      </div>
      {persistent ? null : (
        <button
          type="button"
          aria-label={dismissLabel ?? t("Dismiss")}
          className="-m-1 shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => dismiss("manual")}
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  )
  if (area === undefined) return notice
  return area ? createPortal(notice, area) : null
}

/** The line of a notice that follows a running download. Screen readers can read it but are not told each step. */
function NoticeProgress({ percent }: { percent: number | null }) {
  const t = useTranslate()
  return (
    <div
      role="progressbar"
      aria-live="off"
      aria-label={t("Download progress")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent === null ? undefined : Math.round(percent)}
      className="pointer-events-none absolute inset-x-2 bottom-0 h-0.5 overflow-hidden rounded-full bg-notice-accent/25"
    >
      <span
        className={`block h-full rounded-full bg-notice-accent ${percent === null ? "notice-progress-unknown w-1/3" : "transition-[width] duration-500"}`}
        style={percent === null ? undefined : { width: `${percent}%` }}
      />
    </div>
  )
}

/** Confirm delivery only after the notice has mounted in a visible window. */
function DesktopErrorNotice({ notice, dismiss }: { notice: DesktopError; dismiss: () => void }) {
  useEffect(() => {
    window.piLab?.desktopErrors?.shown(notice.id)
  }, [notice.id])
  return (
    <WindowNotice
      role="alert"
      testId="desktop-error-notice"
      message={notice.message}
      onDismiss={dismiss}
      action={
        notice.releaseLinkLabel && (
          <a className="underline" href={RELEASES_PAGE} target="_blank" rel="noreferrer">
            {notice.releaseLinkLabel}
          </a>
        )
      }
    />
  )
}

/** Native menu and tray actions can fail independently of the current route. */
function DesktopErrorNotices() {
  const [errors, setErrors] = useState<DesktopError[]>([])
  useEffect(
    () =>
      window.piLab?.desktopErrors?.subscribe((error) => {
        setErrors((previous) => [error, ...previous])
      }),
    [],
  )
  return errors.map((notice) => (
    <DesktopErrorNotice
      key={notice.id}
      notice={notice}
      dismiss={() => setErrors((previous) => previous.filter((error) => error.id !== notice.id))}
    />
  ))
}
