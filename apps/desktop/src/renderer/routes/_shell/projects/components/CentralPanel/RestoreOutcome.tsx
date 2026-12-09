import { cn } from "@pi-lab/ui"
import { useTranslate } from "../../../../../i18n/language"
import type { RestoreOutcome } from "./useCentralPanel"

const HELP: Record<RestoreOutcome["outcome"], string> = {
  resumed: "The conversation was resumed after its process was gone.",
  fresh: "A new conversation was started: the earlier one could not be resumed.",
  failed: "The conversation could not be resumed.",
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

/** Shown in place of the terminal when an agent could not resume its conversation. */
export function ResumeFailed({ output }: { output: string }) {
  const t = useTranslate()
  return (
    <div data-testid="session-resume-failed" className="flex flex-col gap-2 p-4 text-sm">
      <p>
        {t(
          "Could not resume this conversation. The agent stopped right after it started. It printed:",
        )}
      </p>
      <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">
        {output}
      </pre>
      <p className="text-muted-foreground">{t("Close this tab, or start a new agent.")}</p>
    </div>
  )
}
