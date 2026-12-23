import { Button } from "@pi-lab/ui"
import { AlarmClock, X } from "lucide-react"
import { useTranslate } from "../i18n/language"
import type { TriageAction } from "./useAttentionItems"

/** Calculate the end of a snooze when the user chooses it. */
export function snooze(days: 1 | 7): TriageAction {
  return { action: "snooze", until: Date.now() + days * 86_400_000 }
}

/** Actions shared by inbox rows and agent questions. */
export function TriageButtons({
  onAction,
  disabled,
}: {
  onAction: (change: TriageAction) => void
  disabled: boolean
}) {
  const t = useTranslate()
  return (
    <>
      <Button
        disabled={disabled}
        variant="ghost"
        size="sm"
        data-testid="attention-snooze-day"
        title={t("Snooze until tomorrow (s)")}
        aria-label={t("Snooze until tomorrow (s)")}
        onClick={() => onAction(snooze(1))}
      >
        <AlarmClock className="size-3.5" />
      </Button>
      <Button
        disabled={disabled}
        variant="ghost"
        size="sm"
        data-testid="attention-snooze-week"
        title={t("Snooze for a week")}
        aria-label={t("Snooze for a week")}
        onClick={() => onAction(snooze(7))}
      >
        <span className="text-[10px]">7d</span>
      </Button>
      <Button
        disabled={disabled}
        variant="ghost"
        size="sm"
        data-testid="attention-dismiss"
        title={t("Dismiss until it changes (e)")}
        aria-label={t("Dismiss until it changes (e)")}
        onClick={() => onAction({ action: "dismiss" })}
      >
        <X className="size-3.5" />
      </Button>
    </>
  )
}
