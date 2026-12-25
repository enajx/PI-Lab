import { useQuery } from "@tanstack/react-query"
import { ProjectStatusContent } from "../../../../../../components/ProjectStatus/ProjectStatusDialog"
import { useTranslate } from "../../../../../../i18n/language"
import { useTRPC } from "../../../../../../trpc/react"

/** Show the stored workflow summary independently of the main Markdown file. */
export function ProjectSummaryPanel({
  projectId,
  workspaceId,
}: {
  projectId: string
  workspaceId: string
}) {
  const trpc = useTRPC()
  const t = useTranslate()
  const project = useQuery(trpc.projects.get.queryOptions({ id: projectId }))
  const capabilities = useQuery(trpc.projects.capabilities.queryOptions({ id: projectId }))
  if (project.isError) return <p role="alert">{project.error.message}</p>
  if (project.isPending) return <p>{t("Loading…")}</p>
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="panel-summary">
      {capabilities.isError && <p role="alert">{capabilities.error.message}</p>}
      <ProjectStatusContent
        projectId={projectId}
        projectName={project.data.name}
        lastOpenedAt={project.data.lastOpenedAt ?? 0}
        gitAvailable={capabilities.data?.git === true}
        gitDisabledReason={
          capabilities.isPending
            ? t("Checking Git availability…")
            : t("Initialize Git to run Git-state-aware project routines.")
        }
        onClose={null}
        workspaceId={workspaceId}
      />
    </div>
  )
}
