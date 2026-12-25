import { Button } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { FileText, ListPlus, ListTree } from "lucide-react"
import { type ReactNode, useState } from "react"
import { ProjectMarkdownChoice } from "../../../../../../../components/ProjectMarkdownChoice"
import { translateKnownError } from "../../../../../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../../../../../i18n/language"
import { useTRPC } from "../../../../../../../trpc/react"
import { openQuickAddTodo } from "../../../../../science/components/ScienceTasks/quickAddTodoStore"
import { DocPanel } from "../DocPanel"
import { GroupedTodos, type TodoGroupBy } from "./GroupedTodos"

type TodosView = "markdown" | "grouped"

const VIEW_KEY = "pi-lab.projectView.todosView"
const GROUP_BY_KEY = "pi-lab.projectView.todosGroupBy"

/** The view and grouping last chosen in this panel (this computer only). */
function readChoice(): { view: TodosView; groupBy: TodoGroupBy } {
  return {
    view: window.localStorage.getItem(VIEW_KEY) === "grouped" ? "grouped" : "markdown",
    groupBy: window.localStorage.getItem(GROUP_BY_KEY) === "worktree" ? "worktree" : "status",
  }
}

/**
 * Render the selected task Markdown file, or its tasks grouped by status or
 * worktree, and offer a project file picker.
 */
export function TodosPanel({
  projectId,
  workspaceId,
  onOpenFile,
}: {
  projectId: string
  workspaceId: string
  onOpenFile?: (relPath: string) => void
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const [view, setView] = useState<TodosView>(() => readChoice().view)
  const [groupBy, setGroupBy] = useState<TodoGroupBy>(() => readChoice().groupBy)
  const chooseView = (next: TodosView) => {
    window.localStorage.setItem(VIEW_KEY, next)
    setView(next)
  }
  const chooseGroupBy = (next: TodoGroupBy) => {
    window.localStorage.setItem(GROUP_BY_KEY, next)
    setGroupBy(next)
  }
  const project = useQuery(trpc.projects.get.queryOptions({ id: projectId }))
  const listing = useQuery({
    ...trpc.science.tasks.list.queryOptions(),
    // The grouped view follows edits by agents and people, like the Tasks view.
    refetchInterval: view === "grouped" ? 5_000 : false,
  })
  if (project.isPending)
    return <p className="px-4 py-3 text-muted-foreground text-sm">{t("Loading task source…")}</p>
  if (project.isError)
    return (
      <p role="alert" className="px-4 py-3 text-destructive text-sm">
        {translateKnownError(language, project.error.message)}
      </p>
    )
  const source = listing.data?.sources.find((candidate) => candidate.projectId === projectId)
  const relPath = project.data.taskRelPath ?? (source?.state === "ready" ? source.relPath : null)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start gap-2 border-border border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <ProjectMarkdownChoice
            projectId={projectId}
            kind="tasks"
            currentPath={relPath}
            onCreated={onOpenFile}
          />
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-7 shrink-0 gap-1"
          data-feature-help={t(
            "Add a TODO item to this project's TODO Markdown: add it, interview it with an agent, or add it and delegate it to an autonomous agent.",
          )}
          onClick={() => openQuickAddTodo(projectId)}
        >
          <ListPlus className="size-3.5" />
          {t("Add TODO")}
        </Button>
      </div>
      <div className="flex items-center gap-1.5 border-border border-b px-4 py-1.5">
        <fieldset
          aria-label={t("TODOs view")}
          className="flex rounded-md border border-border bg-muted/30 p-0.5"
        >
          <ToggleButton
            active={view === "markdown"}
            label={t("Markdown view")}
            description={t("Show the TODO Markdown file")}
            onClick={() => chooseView("markdown")}
          >
            <FileText />
          </ToggleButton>
          <ToggleButton
            active={view === "grouped"}
            label={t("Grouped view")}
            description={t("Show the TODO items grouped by status or worktree")}
            onClick={() => chooseView("grouped")}
          >
            <ListTree />
          </ToggleButton>
        </fieldset>
        {view === "grouped" ? (
          <fieldset
            aria-label={t("Group by")}
            className="ml-auto flex rounded-md border border-border bg-muted/30 p-0.5 text-xs"
          >
            <ToggleButton
              active={groupBy === "status"}
              label={t("Group by status")}
              description={t("Group the TODO items by status")}
              onClick={() => chooseGroupBy("status")}
            >
              {t("Status")}
            </ToggleButton>
            <ToggleButton
              active={groupBy === "worktree"}
              label={t("Group by worktree")}
              description={t("Group the TODO items by the worktree of their agent session")}
              onClick={() => chooseGroupBy("worktree")}
            >
              {t("Worktree")}
            </ToggleButton>
          </fieldset>
        ) : null}
      </div>
      {relPath && view === "grouped" ? (
        listing.data ? (
          <GroupedTodos
            projectId={projectId}
            projectName={project.data.name}
            workspaceId={workspaceId}
            tasks={listing.data.tasks.filter(
              (task) => task.projectId === projectId && task.relPath === relPath,
            )}
            groupBy={groupBy}
          />
        ) : (
          <p
            role={listing.isError ? "alert" : undefined}
            className={
              listing.isError
                ? "px-4 py-3 text-destructive text-sm"
                : "px-4 py-3 text-muted-foreground text-sm"
            }
          >
            {listing.isError
              ? translateKnownError(language, listing.error.message)
              : t("Loading tasks…")}
          </p>
        )
      ) : relPath ? (
        <DocPanel
          workspaceId={workspaceId}
          relPath={relPath}
          testId="panel-todos"
          emptyTitle={t("No {path} yet").replace("{path}", relPath)}
          emptyHint={t(
            "Create TODO.md from your template or select a project Markdown file above.",
          )}
        />
      ) : (
        <section data-testid="panel-todos" className="px-4 py-3 text-muted-foreground text-sm">
          {listing.isPending
            ? t("Finding the project's task Markdown file…")
            : listing.isError
              ? translateKnownError(language, listing.error.message)
              : source?.state === "ambiguous"
                ? t("Several TODO files found: {paths}. Select one above.").replace(
                    "{paths}",
                    source.candidates.join(", "),
                  )
                : source?.state === "error"
                  ? translateKnownError(language, source.error ?? "Could not read task source")
                  : t("Create TODO.md from your template or select a project Markdown file above.")}
        </section>
      )}
    </div>
  )
}

/** A button of a two-choice toggle; the chosen one is pressed. */
function ToggleButton({
  active,
  label,
  description,
  onClick,
  children,
}: {
  active: boolean
  label: string
  description: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={description}
      aria-label={label}
      data-feature-help={description}
      aria-pressed={active}
      data-active={active}
      onClick={onClick}
      className="grid h-6 min-w-6 place-items-center rounded px-1 text-muted-foreground data-[active=true]:bg-background data-[active=true]:text-foreground data-[active=true]:shadow-sm [&_svg]:size-3.5"
    >
      {children}
    </button>
  )
}
