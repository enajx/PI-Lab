import { X } from "lucide-react"
import { createContext, type ReactNode, useContext, useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { useTranslate } from "../i18n/language"

const WINDOW_NOTICE_MS = 10_000
const NoticeArea = createContext<HTMLDivElement | null>(null)

/** Stack window notices in the same lower-right corner. */
export function WindowNoticeArea({ children }: { children: ReactNode }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  return (
    <NoticeArea.Provider value={container}>
      {children}
      <div
        ref={setContainer}
        className="pointer-events-none fixed right-6 bottom-6 z-[100] flex max-h-[80vh] max-w-md flex-col items-end gap-2 overflow-y-auto"
      />
    </NoticeArea.Provider>
  )
}

/** A dismissible window notice that expires ten seconds after it appears. */
export function WindowNotice({
  message,
  role,
  testId,
  dismissLabel,
  action,
}: {
  message: string
  role: "alert" | "status"
  testId: string
  dismissLabel?: string
  action?: ReactNode
}) {
  const t = useTranslate()
  const container = useContext(NoticeArea)
  const [visible, setVisible] = useState(true)

  // A new message gets its own full display time.
  // biome-ignore lint/correctness/useExhaustiveDependencies: message changes restart the timer
  useEffect(() => {
    setVisible(true)
    const timer = window.setTimeout(() => setVisible(false), WINDOW_NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [message])

  if (!visible) return null
  const notice = (
    <div
      role={role}
      data-testid={testId}
      className="pointer-events-auto flex max-w-full shrink-0 items-start gap-5 rounded-2xl border border-border bg-muted px-6 py-5 text-foreground shadow-lg"
    >
      <p className="min-w-0 cursor-text select-text break-words text-sm">{message}</p>
      {action}
      <button
        type="button"
        aria-label={dismissLabel ?? t("Dismiss")}
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={() => setVisible(false)}
      >
        <X className="size-4" />
      </button>
    </div>
  )
  return container ? createPortal(notice, container) : notice
}
