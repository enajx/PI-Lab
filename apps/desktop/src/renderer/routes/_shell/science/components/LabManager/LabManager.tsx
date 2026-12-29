import { Button } from "@pi-lab/ui"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { LabDecisions } from "../../../../../Attention/LabDecisions"
import { AgentSessionView } from "../../../../../Chat/AgentSessionView"
import { ThreadArtifacts } from "../../../../../Chat/ThreadArtifacts"
import { ThreadModel } from "../../../../../Chat/ThreadsPanel"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import {
  useCurrentProject,
  useLabDecisions,
  useLabMemory,
  writeSessionView,
} from "../../../../../preferences/preferences"
import { withLaunchId } from "../../../../../trpc/launch"
import { useTRPC, useTRPCClient } from "../../../../../trpc/react"
import type { AgentOption, ProjectListItem } from "../../../../../trpc/types"
import { useReportViewProject } from "../../../components/StatusBar/viewProjectStore"
import { ScienceTabShell } from "../ScienceTabShell"
import { LabPanel } from "./LabPanel"
import { LabSetup } from "./LabSetup"
import { briefing, labKey, type ProjectLab, readLab } from "./projectLab"

/** Use the same current project as Skills and remount the chat when it changes. */
export function LabManager() {
  const t = useTranslate()
  const trpc = useTRPC()
  const projects = useQuery(trpc.projects.list.queryOptions())
  const agents = useQuery(trpc.agents.list.queryOptions(undefined, { staleTime: 0 }))
  const [current, select] = useCurrentProject()
  const project = projects.data?.find((p) => p.id === current) ?? projects.data?.[0]
  useReportViewProject(project?.id ?? null)
  const error = projects.error ?? agents.error
  return (
    <ScienceTabShell
      layout="cards"
      testId="science-lab"
      title={t("Lab manager")}
      subtitle={project?.name}
    >
      {error ? (
        <WindowNotice
          role="alert"
          testId="lab-load-error"
          message={error.message}
          persistent
          action={
            <Button
              size="sm"
              onClick={() => {
                if (projects.error) void projects.refetch()
                if (agents.error) void agents.refetch()
              }}
            >
              {t("Retry")}
            </Button>
          }
        />
      ) : projects.isPending || agents.isPending ? (
        t("Loading…")
      ) : project && projects.data && agents.data ? (
        <ProjectManager
          key={project.id}
          projectId={project.id}
          projects={projects.data}
          agents={agents.data}
          onSelect={select}
        />
      ) : (
        t("Add a project to set up Lab manager.")
      )}
    </ScienceTabShell>
  )
}

interface ManagerProps {
  projectId: string
  projects: ProjectListItem[]
  agents: AgentOption[]
  onSelect: (id: string) => void
}

/** Reattach through the normal session restore path. Only a user action can start an agent. */
function ProjectManager({ projectId, projects, agents, onSelect }: ManagerProps) {
  const t = useTranslate()
  const trpc = useTRPC()
  const client = useTRPCClient()
  const [showDecisions, toggleDecisions] = useLabDecisions(projectId)
  const [includeMemory] = useLabMemory()
  const [lab, setLab] = useState(() => readLab(projectId))
  const [editing, setEditing] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const savedId = lab?.sessionId
  const restore = useQuery({
    ...trpc.sessions.restored.queryOptions({ sessionId: savedId ?? "" }),
    enabled: !!savedId,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: (query) =>
      query.state.data?.outcome === "pending"
        ? 1000
        : query.state.data?.outcome === "none"
          ? false
          : 5000,
  })
  const result = restore.data
  const sessionId = savedId && result && "sessionId" in result ? result.sessionId : null
  const restoring = savedId && (restore.isPending || result?.outcome === "pending")
  const save = (next: ProjectLab) => {
    localStorage.setItem(labKey(projectId), JSON.stringify(next))
    setLab(next)
    setEditing(false)
  }
  const start = useMutation(
    withLaunchId(
      trpc.sessions.start.mutationOptions({
        onSuccess: ({ sessionId }) => {
          if (!lab) return
          writeSessionView(sessionId, "chat")
          save({ ...lab, sessionId })
        },
      }),
    ),
  )
  const end = useMutation(
    trpc.terminal.kill.mutationOptions({
      onSuccess: () => {
        if (lab) save({ ...lab, sessionId: null })
        setConfirmEnd(false)
      },
    }),
  )
  const agent = agents.find((a) => a.id === lab?.agentId)
  return (
    <div className="flex min-h-0 flex-1 gap-3">
      <section className="ux-panel flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border">
        {start.error && (
          <WindowNotice
            role="alert"
            key={start.submittedAt}
            testId="lab-start-error"
            message={start.error.message}
          />
        )}
        {end.error && (
          <WindowNotice
            role="alert"
            key={end.submittedAt}
            testId="lab-stop-error"
            message={end.error.message}
          />
        )}
        {restore.error && (
          <WindowNotice role="alert" testId="lab-session-error" message={restore.error.message} />
        )}
        {!lab || editing ? (
          <LabSetup
            lab={lab}
            agents={agents}
            onSave={save}
            onCancel={() => setEditing(false)}
            projectId={projectId}
            includeMemory={includeMemory}
          />
        ) : (
          <>
            <header className="flex items-center gap-2 border-border border-b px-3 py-2 text-sm">
              <h2 className="min-w-0 flex-1 truncate font-medium">{t("Orchestrator")}</h2>
              {sessionId && (
                <Button
                  variant={showDecisions ? "secondary" : "ghost"}
                  size="sm"
                  aria-pressed={showDecisions}
                  onClick={() => toggleDecisions(!showDecisions)}
                >
                  {t("Thread decisions")}
                </Button>
              )}
              {confirmEnd && sessionId ? (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={end.isPending}
                    onClick={() => setConfirmEnd(false)}
                  >
                    {t("Cancel")}
                  </Button>
                  <Button
                    size="sm"
                    disabled={end.isPending}
                    onClick={() => end.mutate({ sessionId })}
                  >
                    {t("Confirm stop")}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={start.isPending}
                    onClick={() => setEditing(true)}
                  >
                    {t("Edit setup")}
                  </Button>
                  {sessionId && (
                    <Button variant="ghost" size="sm" onClick={() => setConfirmEnd(true)}>
                      {t("Stop orchestrator")}
                    </Button>
                  )}
                </>
              )}
            </header>
            {showDecisions && sessionId && (
              <LabDecisions projectId={projectId} sessionId={sessionId} />
            )}
            {sessionId ? (
              <>
                <ThreadArtifacts projectId={projectId} sessionId={sessionId} childId={null} />
                <AgentSessionView
                  key={sessionId}
                  projectId={projectId}
                  client={client}
                  sessionId={sessionId}
                  visible
                  actions={null}
                />
                <ThreadModel projectId={projectId} sessionId={sessionId} child={null} />
              </>
            ) : restoring ? (
              <p className="p-4 text-sm">{t("Connecting…")}</p>
            ) : (
              <div className="m-auto flex max-w-sm flex-col items-center gap-3 p-4 text-center text-sm">
                {result?.outcome === "failed" && (
                  <WindowNotice role="alert" testId="lab-restore-error" message={result.reason} />
                )}
                <p>{agent?.label ?? lab.agentId}</p>
                <p className="text-muted-foreground">
                  {t("Start a new chat in this project using your configured agent account.")}
                </p>
                {!agent?.available && (
                  <p role="alert">{t("Choose an installed agent in Edit setup.")}</p>
                )}
                <Button
                  disabled={!agent?.available || start.isPending || !!restore.error}
                  onClick={() =>
                    start.mutate({
                      projectId,
                      agentId: lab.agentId,
                      origin: "project",
                      workspaceMode: "main",
                      prompt: briefing(lab, includeMemory),
                    })
                  }
                >
                  {start.isPending ? t("Starting…") : t("Start orchestrator")}
                </Button>
              </div>
            )}
          </>
        )}
      </section>
      <LabPanel
        projects={projects}
        projectId={projectId}
        agents={agents}
        sessionId={sessionId}
        onSelect={onSelect}
      />
    </div>
  )
}
