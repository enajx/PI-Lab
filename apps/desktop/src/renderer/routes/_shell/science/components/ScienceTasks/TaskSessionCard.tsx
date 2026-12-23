import { Button } from "@pi-lab/ui"
import { FolderOpen, X } from "lucide-react"
import { useState } from "react"
import type { PastSession, StartSessionResult } from "../../../../../../shared/clientApi"
import { AgentSessionView } from "../../../../../Chat/AgentSessionView"
import { useOpenSavedChat } from "../../../../../Chat/ChatSearch"
import { ContinueWithDialog } from "../../../../../Chat/ContinueWithDialog"
import { useTranslate } from "../../../../../i18n/language"
import { useTRPCClient } from "../../../../../trpc/react"
import { useServerCapability } from "../../../../../trpc/serverCapabilities"
import type { AgentOption } from "../../../../../trpc/types"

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
  agents,
  onStarted,
  onShowInProject,
  onClose,
}: {
  sessionId: string
  /** The task's title. */
  title: string
  agentLabel: string
  agents: readonly AgentOption[]
  onStarted: (agentId: string, result: StartSessionResult) => void
  onShowInProject: () => void
  onClose: () => void
}) {
  const t = useTranslate()
  const client = useTRPCClient()
  const openSavedChat = useOpenSavedChat()
  const pastSessions = useServerCapability("past-sessions")
  const handoffSupported = useServerCapability("chat-handoff")
  const [handoff, setHandoff] = useState<PastSession | null>(null)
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
      <AgentSessionView
        client={client}
        sessionId={sessionId}
        visible
        actions={null}
        onOpen={openSavedChat}
        onContinueWith={pastSessions && handoffSupported ? setHandoff : undefined}
      />
      {handoff && (
        <ContinueWithDialog
          source={handoff}
          agents={agents}
          gitAvailable
          onClose={() => setHandoff(null)}
          onStarted={(agentId, result) => {
            setHandoff(null)
            onStarted(agentId, result)
          }}
        />
      )}
    </section>
  )
}
