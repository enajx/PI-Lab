import { CircleAlert, Info, X } from "lucide-react"
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"
import { useTranslate } from "../i18n/language"

const WINDOW_NOTICE_MS = 10_000
type DismissReason = "manual" | "timeout"
type NoticeRole = "alert" | "status"
/** Hidden tabs stay mounted. Show and time their notices only while the tab is visible. */
export const WindowNoticesVisible = createContext(true)
const NoticeArea = createContext<Record<NoticeRole, HTMLDivElement | null> | null>(null)
const stack =
  "app-no-drag pointer-events-none fixed right-0 z-[300] flex max-h-[44vh] w-[min(100vw,22rem)] flex-col items-end gap-2 overflow-y-auto p-4"

/** Native modal dialogs make the rest of the window inert, including its dismiss buttons. */
function useOpenDialog(): HTMLDialogElement | null {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null)
  useLayoutEffect(() => {
    const refresh = () => setDialog(document.querySelector<HTMLDialogElement>("dialog[open]"))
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

/** Stack errors above and ordinary messages below, independent of the triggering view. */
export function WindowNoticeArea({ children }: { children: ReactNode }) {
  const [alert, setAlert] = useState<HTMLDivElement | null>(null)
  const [status, setStatus] = useState<HTMLDivElement | null>(null)
  const dialog = useOpenDialog()
  const errors = <div ref={setAlert} className={`${stack} top-8`} />
  return (
    <NoticeArea.Provider value={{ alert, status }}>
      {children}
      {dialog ? createPortal(errors, dialog) : errors}
      <div ref={setStatus} className={`${stack} bottom-5`} />
    </NoticeArea.Provider>
  )
}

/** Expire after ten seconds unless the caller needs the user to resolve a blocking error. */
export function WindowNotice({
  message,
  role,
  testId,
  dismissLabel,
  action,
  persistent,
  onDismiss,
}: {
  message: string
  role: NoticeRole
  testId?: string
  dismissLabel?: string
  action?: ReactNode
  persistent?: boolean
  onDismiss?: (reason: DismissReason) => void
}) {
  const t = useTranslate()
  const area = useContext(NoticeArea)
  const tabVisible = useContext(WindowNoticesVisible)
  const [visible, setVisible] = useState(true)
  const callback = useRef(onDismiss)
  callback.current = onDismiss
  const timer = useRef<number | undefined>(undefined)

  function dismiss(reason: DismissReason) {
    window.clearTimeout(timer.current)
    setVisible(false)
    callback.current?.(reason)
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new message clears the previous dismissal
  useEffect(() => setVisible(true), [message, persistent])

  // biome-ignore lint/correctness/useExhaustiveDependencies: message changes restart the timer, dismiss reads the latest callback via a ref
  useEffect(() => {
    if (!tabVisible || !visible || persistent) return
    timer.current = window.setTimeout(() => dismiss("timeout"), WINDOW_NOTICE_MS)
    return () => window.clearTimeout(timer.current)
  }, [message, persistent, tabVisible, visible])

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
      className="pointer-events-auto flex max-w-full shrink-0 items-start gap-2 rounded-xl border border-border bg-popover p-2.5 text-popover-foreground text-xs leading-4 shadow-md"
    >
      {role === "alert" ? (
        <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" />
      ) : (
        <Info aria-hidden className="mt-0.5 size-3.5 shrink-0 text-brand" />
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
  if (!area) return notice
  const container = area[role]
  return container ? createPortal(notice, container) : null
}
