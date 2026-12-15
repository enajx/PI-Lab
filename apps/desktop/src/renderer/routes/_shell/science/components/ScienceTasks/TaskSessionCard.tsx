import { Button } from "@pi-lab/ui"
import { FolderOpen, X } from "lucide-react"
import { AgentSessionView } from "../../../../../Chat/AgentSessionView"
import { useTranslate } from "../../../../../i18n/language"
import { useTRPCClient } from "../../../../../trpc/react"

/**
 * An agent session started for a task, shown in the Tasks central area in place
 * of the list or board: the same session as its tab in the project view
 * (Terminal or Chat). "Open in project view" goes to that tab; ✕ goes back to
 * the board. The session keeps running either way.
 */
export function TaskSessionCard({
  sessionId,
  title,
  agentLabel,
  onShowInProject,
  onClose,
}: {
  sessionId: string
  /** The task's title. */
  title: string
  agentLabel: string
  onShowInProject: () => void
  onClose: () => void
}) {
  const t = useTranslate()
  const client = useTRPCClient()
  return (
    <section
      data-testid="tasks-agent-session"
      aria-label={title}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border"
    >
      <header className="flex shrink-0 items-center gap-2 border-border border-b px-3 py-1.5">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-sm">{title}</span>
          <span className="truncate text-muted-foreground text-xs">{agentLabel}</span>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1.5"
          data-feature-help={t("Show this agent session in its tab in the project view")}
          onClick={onShowInProject}
        >
          <FolderOpen className="size-3.5" />
          {t("Open in project view")}
        </Button>
        <button
          type="button"
          aria-label={t("Back to tasks")}
          title={t("Back to tasks")}
          data-feature-help={t("Go back to the list or board. The agent keeps running.")}
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-4" aria-hidden />
        </button>
      </header>
      <AgentSessionView client={client} sessionId={sessionId} visible actions={null} />
    </section>
  )
}
