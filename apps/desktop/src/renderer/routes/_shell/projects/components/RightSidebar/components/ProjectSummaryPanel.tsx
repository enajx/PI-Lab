import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ProjectStatusContent } from "../../../../../../components/ProjectStatus/ProjectStatusDialog"
import { useTranslate } from "../../../../../../i18n/language"
import { WindowNotice } from "../../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../../trpc/react"
import { rememberCurrentSettingsReturnRoute } from "../../../../-settingsReturnRoute"
import { ProjectZoteroRow } from "../../../../components/ProjectZotero"
import { useMainDocument } from "./ResearchPanel"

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
  // ProjectWorkspace and ProjectDocumentsCard already report errors for this query.
  const capabilities = useQuery(trpc.projects.capabilities.queryOptions({ id: projectId }))
  if (project.isError)
    return (
      <WindowNotice role="alert" testId="project-summary-error" message={project.error.message} />
    )
  if (project.isPending) return <p>{t("Loading…")}</p>
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="panel-summary">
      <MainDocumentSetup workspaceId={workspaceId} />
      <div className="border-border border-b px-4 py-2 empty:hidden">
        <ProjectZoteroRow projectId={projectId} />
      </div>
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

/** Let a project without a main document create either supported starter file. */
function MainDocumentSetup({ workspaceId }: { workspaceId: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const document = useMainDocument(workspaceId)
  const templates = useQuery({
    ...trpc.template.list.queryOptions(),
    enabled: document.data === null,
    staleTime: 0,
  })
  const create = useMutation(
    trpc.projects.createMainDocument.mutationOptions({
      onSettled: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.projects.getMainDocument.queryKey({ workspaceId }),
        })
        void queryClient.invalidateQueries({ queryKey: trpc.files.tree.queryKey({ workspaceId }) })
      },
    }),
  )
  const error = create.error ?? templates.error
  if (document.error)
    return (
      <WindowNotice
        role="alert"
        testId="project-main-document-error"
        message={document.error.message}
      />
    )
  if (document.data !== null) return null

  return (
    <div className="flex flex-col gap-2 border-border border-b px-4 py-3 text-xs">
      <p>{t("This project has no main Markdown file.")}</p>
      {(["RESEARCH.md", "PROJECT.md"] as const).map((filename) => (
        <div key={filename} className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid={`create-main-document-${filename}`}
            disabled={create.isPending}
            onClick={() => create.mutate({ workspaceId, filename })}
          >
            {filename === "RESEARCH.md" ? t("Create RESEARCH.md") : t("Create PROJECT.md")}
          </Button>
          {templates.data?.some((file) => file.relPath === filename) === false ? (
            <Link
              to="/settings"
              onClick={rememberCurrentSettingsReturnRoute}
              search={{ section: "project-template", templateFile: filename }}
              className="underline underline-offset-2"
              data-testid={`configure-main-template-${filename}`}
            >
              {t("Set up template")}
            </Link>
          ) : null}
        </div>
      ))}
      {error ? (
        <WindowNotice
          role="alert"
          testId="project-main-setup-error"
          message={error.message}
          key={create.submittedAt}
        />
      ) : null}
    </div>
  )
}
