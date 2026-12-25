import { cn } from "@pi-lab/ui"
import { History } from "lucide-react"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import type { RestoreOutcome } from "./useCentralPanel"

const HELP: Record<RestoreOutcome["outcome"], string> = {
  resumed: "The conversation was resumed after its process was gone.",
  fresh: "A new conversation was started: the earlier one could not be resumed.",
  failed: "The agent could not be restarted.",
}

/** Small tab badge saying how a restored agent tab came back. */
export function RestoreBadge({ restore }: { restore: RestoreOutcome }) {
  const t = useTranslate()
  return (
    <span
      data-testid="session-restore-outcome"
      data-outcome={restore.outcome}
      title={t(HELP[restore.outcome])}
      data-feature-help={t(HELP[restore.outcome])}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs",
        restore.outcome === "failed"
          ? "bg-destructive/15 text-destructive"
          : "bg-secondary text-secondary-foreground",
      )}
    >
      {t(restore.outcome)}
    </span>
  )
}

/** Shown in place of the terminal when an agent could not be restarted. */
export function ResumeFailed({ reason }: { reason: string }) {
  const t = useTranslate()
  return (
    <div className="p-4 text-sm">
      <WindowNotice
        role="alert"
        testId="session-resume-failed"
        message={`${t("Could not restart this agent:")} ${reason}`}
      />
      <p className="text-muted-foreground">{t("Close this tab, or start a new agent.")}</p>
    </div>
  )
}

/**
 * "N terminals run on an older version": the same sentence Settings > General
 * shows above its "Restart them" button.
 */
export function oldSessionsSentence(t: (english: string) => string, count: number): string {
  return count === 1
    ? t("1 terminal runs on an older version")
    : t("{count} terminals run on an older version").replace("{count}", String(count))
}

/** "N runs keep going on the older version": runs "Restart them" leaves to finish. */
export function oldRunsSentence(t: (english: string) => string, count: number): string {
  return count === 1
    ? t("1 run keeps going on the older version")
    : t("{count} runs keep going on the older version").replace("{count}", String(count))
}

/**
 * Small, quiet tab mark for a session whose program runs on an older PTY
 * daemon (kept running after an update). The tooltip says how many and where
 * to restart them, or, for a run (`staying`), that it finishes on the older
 * version; nothing asks the user.
 */
export function OldVersionMark({ count, staying }: { count: number; staying: boolean }) {
  const t = useTranslate()
  const help = staying
    ? t("This run keeps going on the older version until it finishes.")
    : `${oldSessionsSentence(t, count)}. ${t("Settings > General can restart them.")}`
  return (
    <span
      data-testid="session-old-version"
      title={help}
      data-feature-help={help}
      className="inline-flex shrink-0 items-center text-muted-foreground"
    >
      <History className="size-3" aria-label={help} />
    </span>
  )
}
