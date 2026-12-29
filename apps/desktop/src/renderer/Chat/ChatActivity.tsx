import { useTranslate } from "../i18n/language"

/** Announce changes without taking up space by the composer. */
export function ChatActivity({ working }: { working: boolean }) {
  const t = useTranslate()
  const label = working ? t("Working") : t("Ready")
  return (
    <span data-testid="chat-state" role="status" aria-label={label} className="sr-only">
      {label}
    </span>
  )
}
