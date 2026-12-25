import { cn } from "@pi-lab/ui"
import { Check } from "lucide-react"
import { useTranslate } from "../../../../../i18n/language"
import type { AgentOption, ProjectListItem } from "../../../../../trpc/types"
import { useAgentStatus } from "../../../-ProjectActivity"
import { LabManagerGraph } from "./LabManagerGraph"
import { labKey } from "./projectLab"

interface LabPanelProps {
  projects: ProjectListItem[]
  projectId: string
  sessionId: string | null
  agents: AgentOption[]
  onSelect: (id: string) => void
}

/** List configured projects, then show only the selected project's other sessions. */
export function LabPanel({ projects, projectId, sessionId, agents, onSelect }: LabPanelProps) {
  const t = useTranslate()
  const status = useAgentStatus()
  const sessions = status.data?.filter(
    (session) => session.projectId === projectId && session.sessionId !== sessionId,
  )
  return (
    <aside className="flex w-1/3 min-w-44 max-w-xs shrink-0 flex-col gap-3 overflow-auto rounded-lg border border-panel-border p-3 text-sm">
      <h2 className="font-medium">{t("Projects")}</h2>
      <div className="max-h-[50%] shrink-0 overflow-auto">
        {projects.map((project) => (
          <button
            key={project.id}
            type="button"
            aria-pressed={project.id === projectId}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-md p-2 hover:bg-muted",
              project.id === projectId && "bg-accent",
            )}
            onClick={() => onSelect(project.id)}
          >
            <span className="truncate">{project.name}</span>
            {localStorage.getItem(labKey(project.id)) !== null && (
              <Check aria-label={t("Managed")} className="size-4 shrink-0" />
            )}
          </button>
        ))}
      </div>
      <LabManagerGraph projectId={projectId} orchestratorId={sessionId} agents={agents} />
      <h2 className="border-border border-t pt-3 font-medium">{t("Project agents")}</h2>
      {status.error && <p role="alert">{status.error.message}</p>}
      {sessions?.length === 0 && (
        <p className="text-muted-foreground text-xs">
          {t("No other active agents in this project.")}
        </p>
      )}
      {sessions?.map((session) => (
        <div className="flex justify-between gap-2 text-xs" key={session.sessionId}>
          <span className="truncate">
            {agents.find((agent) => agent.id === session.agentId)?.label ?? session.agentId} ·{" "}
            {session.sessionId.slice(-6)}
          </span>
          <span className="text-muted-foreground">
            {session.state === "working" ? t("Working") : t("Waiting")}
          </span>
        </div>
      ))}
    </aside>
  )
}
