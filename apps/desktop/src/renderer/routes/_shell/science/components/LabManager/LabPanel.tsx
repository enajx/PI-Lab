import { cn } from "@pi-lab/ui"
import { Check } from "lucide-react"
import { useEffect, useState } from "react"
import { ThreadsPanel } from "../../../../../Chat/ThreadsPanel"
import { useTranslate } from "../../../../../i18n/language"
import type { AgentOption, ProjectListItem } from "../../../../../trpc/types"

import { LabManagerGraph } from "./LabManagerGraph"
import { labKey } from "./projectLab"

interface LabPanelProps {
  agents: AgentOption[]
  projects: ProjectListItem[]
  projectId: string
  sessionId: string | null

  onSelect: (id: string) => void
}

/** List configured projects, then show only the selected project's other sessions. */
export function LabPanel({ projects, projectId, sessionId, agents, onSelect }: LabPanelProps) {
  const t = useTranslate()
  const [threads, showThreads] = useState(false)
  useEffect(() => {
    function open(event: Event) {
      if ((event as CustomEvent<{ projectId: string }>).detail?.projectId === projectId)
        showThreads(true)
    }
    window.addEventListener("pi-lab:open-thread", open)
    return () => window.removeEventListener("pi-lab:open-thread", open)
  }, [projectId])
  return (
    <aside className="ux-panel flex w-1/3 min-w-44 max-w-xs shrink-0 flex-col gap-3 overflow-auto rounded-lg border border-panel-border p-3 text-sm">
      <div className="flex shrink-0 gap-1 rounded-md bg-muted p-1">
        <button
          type="button"
          aria-pressed={!threads}
          onClick={() => showThreads(false)}
          className="flex-1 rounded px-2 py-1 aria-pressed:bg-background"
        >
          {t("Projects")}
        </button>
        <button
          type="button"
          data-testid="lab-threads"
          aria-pressed={threads}
          onClick={() => showThreads(true)}
          className="flex-1 rounded px-2 py-1 aria-pressed:bg-background"
        >
          {t("Threads")}
        </button>
      </div>
      {!threads && (
        <>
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
        </>
      )}
      <div className={threads ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <ThreadsPanel projectId={projectId} sessionId={sessionId} />
      </div>
    </aside>
  )
}
