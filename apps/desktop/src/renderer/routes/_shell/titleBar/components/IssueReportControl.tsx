import { cn } from "@pi-lab/ui"
import { Bug } from "lucide-react"
import { useRef, useState } from "react"
import { usePopupDismiss } from "../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../i18n/language"
import {
  ISSUE_ACTION_LABELS,
  type IssueKind,
  useOpenIssueForm,
} from "../../../../issueReport/issueForms"
import { WindowNotice } from "../../../../notifications/WindowNotice"

const KINDS: readonly IssueKind[] = ["bug", "feature"]

/** Menu that opens the GitHub bug report or feature request form. */
export function IssueReportControl({ placement }: { placement: "header" | "footer" }) {
  const footer = placement === "footer"
  const t = useTranslate()
  const openIssueForm = useOpenIssueForm()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const label = t("Report an issue")

  usePopupDismiss(open, [hostRef], () => setOpen(false))

  const choose = (kind: IssueKind) => {
    setError(null)
    openIssueForm(kind).then(
      () => setOpen(false),
      (cause: unknown) => setError(`${t("Could not open the issue form")}: ${String(cause)}`),
    )
  }

  return (
    <div ref={hostRef} className="app-no-drag relative shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        data-testid="issue-report-control"
        title={label}
        data-feature-label={label}
        data-feature-help={t("Report a bug or request a feature on GitHub")}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "app-no-drag relative inline-flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-hover-foreground",
          footer ? "size-5 rounded" : "size-7 rounded-md border border-border",
        )}
      >
        <Bug className={footer ? "size-3" : "size-4"} aria-hidden />
      </button>
      {error && (
        <WindowNotice
          role="alert"
          testId="issue-report-error"
          message={error}
          onDismiss={() => setError(null)}
        />
      )}
      {open ? (
        <div
          role="menu"
          aria-label={label}
          data-testid="issue-report-menu"
          className={cn(
            "absolute right-0 z-50 w-52 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl",
            footer ? "bottom-6" : "top-10",
          )}
        >
          {KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              role="menuitem"
              data-testid={`issue-report-${kind}`}
              onClick={() => choose(kind)}
              className="block w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted"
            >
              {t(ISSUE_ACTION_LABELS[kind])}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
