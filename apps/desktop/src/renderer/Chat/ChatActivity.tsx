import { LoaderCircle } from "lucide-react"
import { useTranslate } from "../i18n/language"

/** Keep the status readable to screen readers even when only the icon is shown. */
export function ChatActivity({ working }: { working: boolean }) {
  const t = useTranslate()
  const label = working ? t("Working") : t("Ready")
  return (
    <span
      data-testid="chat-state"
      role="status"
      aria-label={label}
      title={label}
      className="inline-flex items-center align-middle"
    >
      <LoaderCircle
        aria-hidden
        className={working ? "size-3.5 text-foreground motion-safe:animate-spin" : "size-3.5"}
      />
      <span className="sr-only">{label}</span>
    </span>
  )
}
