import { Button, cn, Input } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CircleDot, Download } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { needsGithubSetup } from "../../../../../../shared/githubSetup"
import { GithubSetupAction, GithubSetupDialog } from "../../../../../components/GithubSetupDialog"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../trpc/react"
import type { TaskRecord } from "./TasksWorkspace"
import { useTaskFailure } from "./useTaskFailure"

/** The fields kept in sync between a task and its GitHub issue. */
export interface IssueFields {
  title: string
  body: string
  closed: boolean
  labels: string[]
  assignee: string | null
}

/** The sync state of a linked task (`science.tasks.list`, `issueSync`). */
export interface IssueSyncInfo {
  url: string | null
  /** Fields changed both in the TODO Markdown and on GitHub, with both values; null when none. */
  conflict: {
    fields: Array<keyof IssueFields>
    todo: Partial<IssueFields>
    github: Partial<IssueFields>
    /** "github" when the TODO's owner is a PI Lab agent id: Keep GitHub is preselected. */
    preselect?: "github"
  } | null
  error: string | null
  syncedAt: number | null
}

const FIELD_LABEL: Record<keyof IssueFields, string> = {
  title: "Title",
  body: "Details",
  closed: "Open or closed",
  labels: "Labels",
  assignee: "Assignee",
}

/** Read the task list again after an issue action. */
function useRefreshTasks(): () => Promise<void> {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: trpc.science.tasks.list.queryKey() })
}

/**
 * The "Git issue" property of the TODO view: the linked issue (a link to it on
 * GitHub, and why its last sync failed), or Link issue (search the repository's
 * issues and pick one) and Create issue (from the task's title and details).
 */
export function IssueProperty({
  task,
  report,
}: {
  task: TaskRecord
  report: (cause: unknown) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const refresh = useRefreshTasks()
  const queryClient = useQueryClient()
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState("")
  const [debounced, setDebounced] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), 300)
    return () => clearTimeout(timer)
  }, [query])
  const found = useQuery({
    ...trpc.science.tasks.searchIssues.queryOptions({
      projectId: task.projectId,
      query: debounced,
    }),
    enabled: searching,
    staleTime: 0,
    retry: false,
  })
  const [setup, setSetup] = useState<string | null>(null)
  const syncIssues = useMutation(
    trpc.science.tasks.syncIssues.mutationOptions({ onSuccess: refresh, onError: report }),
  )
  const options = {
    onSuccess: refresh,
    onError: (error: { message: string }) => {
      if (needsGithubSetup(error.message)) setSetup(error.message)
      else report(error)
    },
  }
  const link = useMutation(trpc.science.tasks.linkIssue.mutationOptions(options))
  const create = useMutation(trpc.science.tasks.createIssue.mutationOptions(options))
  const selector = task.id ? { id: task.id } : { key: task.key }
  const target = {
    projectId: task.projectId,
    relPath: task.relPath,
    expectedRevision: task.revision,
    selector,
  }
  const issue = task.issue ?? null
  if (issue !== null) {
    const sync = task.issueSync ?? null
    return (
      <div data-testid="todo-git-issue" className="flex min-w-0 flex-col gap-1">
        {sync?.url ? (
          <a
            href={sync.url}
            target="_blank"
            rel="noreferrer"
            title={`${t("Open the issue on GitHub")}: ${sync.url}`}
            className="flex items-center gap-1 text-sm underline"
          >
            <CircleDot className="size-3.5" aria-hidden />#{issue}
          </a>
        ) : (
          <span className="flex items-center gap-1 text-sm">
            <CircleDot className="size-3.5" aria-hidden />#{issue}
          </span>
        )}
        {sync?.error && needsGithubSetup(sync.error) ? (
          <GithubSetupAction
            projectId={task.projectId}
            reason={sync.error}
            onConnected={() => {
              syncIssues.mutate({ projectId: task.projectId })
              void queryClient.invalidateQueries({
                queryKey: trpc.science.tasks.issueComments.queryKey({
                  projectId: task.projectId,
                  issue,
                }),
              })
            }}
          />
        ) : sync?.error ? (
          <p data-testid="todo-git-issue-error" className="text-destructive text-xs">
            {sync.error}
          </p>
        ) : null}
      </div>
    )
  }
  const busy = link.isPending || create.isPending
  return (
    <div data-testid="todo-git-issue" className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap gap-1">
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1.5"
          disabled={busy}
          data-feature-help={t("Link this task to an issue of the project's GitHub repository")}
          onClick={() => setSearching((open) => !open)}
        >
          <CircleDot className="size-3.5" aria-hidden />
          {t("Link issue")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-8"
          disabled={busy}
          data-feature-help={t(
            "Create a GitHub issue from this task's title and details, and link it",
          )}
          onClick={() => create.mutate(target)}
        >
          {t("Create issue")}
        </Button>
      </div>
      {setup ? (
        <GithubSetupDialog
          projectId={task.projectId}
          reason={setup}
          onClose={() => setSetup(null)}
          onConnected={() => {
            setSetup(null)
            if (searching) void found.refetch()
          }}
        />
      ) : null}
      {searching ? (
        <div className="flex flex-col gap-1">
          <Input
            autoFocus
            aria-label={t("Search issues")}
            placeholder={t("Search issues")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 text-sm"
          />
          {found.error && needsGithubSetup(found.error.message) ? (
            <GithubSetupAction
              projectId={task.projectId}
              reason={found.error.message}
              onConnected={() => void found.refetch()}
            />
          ) : found.error ? (
            <WindowNotice
              role="alert"
              testId="todo-issue-search-error"
              message={found.error.message}
            />
          ) : !found.data ? (
            <p className="text-muted-foreground text-xs">{t("Searching…")}</p>
          ) : found.data.length === 0 ? (
            <p className="text-muted-foreground text-xs">{t("No issues found")}</p>
          ) : (
            <ul className="flex max-h-60 flex-col overflow-auto">
              {found.data.map((candidate) => (
                <li key={candidate.number}>
                  <button
                    type="button"
                    data-testid="issue-search-result"
                    disabled={busy}
                    onClick={() => {
                      setSearching(false)
                      link.mutate({ ...target, issue: candidate.number })
                    }}
                    className="flex w-full min-w-0 items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-accent"
                  >
                    <span className="shrink-0 text-muted-foreground">#{candidate.number}</span>
                    <span className="min-w-0 truncate">{candidate.title}</span>
                    {candidate.state === "CLOSED" ? (
                      <span className="shrink-0 text-muted-foreground">{t("closed")}</span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The main column part of a linked task: the question when the task and its
 * issue both changed (keep the TODO values or GitHub's), and the issue's
 * comments, read-only.
 */
export function IssueDetails({
  task,
  report,
}: {
  task: TaskRecord
  report: (cause: unknown) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const refresh = useRefreshTasks()
  const issue = task.issue ?? null
  const comments = useQuery({
    ...trpc.science.tasks.issueComments.queryOptions({
      projectId: task.projectId,
      issue: issue ?? 0,
    }),
    enabled: issue !== null,
    staleTime: 0,
    retry: false,
  })
  const syncIssues = useMutation(
    trpc.science.tasks.syncIssues.mutationOptions({ onSuccess: refresh, onError: report }),
  )
  const resolve = useMutation(
    trpc.science.tasks.resolveIssueConflict.mutationOptions({
      onSuccess: refresh,
      onError: report,
    }),
  )
  if (issue === null) return null
  const syncNeedsSetup = needsGithubSetup(task.issueSync?.error ?? null)
  const setupReason =
    comments.error && needsGithubSetup(comments.error.message) ? comments.error.message : null
  const conflict = task.issueSync?.conflict ?? null
  const show = (field: keyof IssueFields, value: unknown): string => {
    if (field === "closed") return value ? t("Closed") : t("Open")
    if (field === "labels") return (value as string[]).join(", ") || t("none")
    if (value === null || value === "") return t("none")
    return String(value)
  }
  return (
    <>
      {conflict ? (
        <section
          data-testid="issue-conflict"
          className="mt-6 flex flex-col gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-3"
        >
          <h3 className="font-medium text-xs">
            {t(
              "Changed in the TODO and on GitHub issue #{issue}. Which do you want to keep?",
            ).replace("{issue}", String(issue))}
          </h3>
          <dl className="grid grid-cols-[auto_1fr_1fr] gap-x-3 gap-y-1 text-xs">
            <span />
            <span className="text-muted-foreground">{t("TODO")}</span>
            <span className="text-muted-foreground">{t("GitHub")}</span>
            {conflict.fields.map((field) => (
              <div key={field} className="contents">
                <dt className="text-muted-foreground">{t(FIELD_LABEL[field])}</dt>
                <dd className="line-clamp-4 whitespace-pre-wrap break-words">
                  {show(field, conflict.todo[field])}
                </dd>
                <dd className="line-clamp-4 whitespace-pre-wrap break-words">
                  {show(field, conflict.github[field])}
                </dd>
              </div>
            ))}
          </dl>
          {conflict.preselect === "github" ? (
            <p className="text-muted-foreground text-xs">
              {t(
                "The TODO's assignee is a PI Lab agent, which is not sent to GitHub. Keep TODO removes the issue's assignee.",
              )}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {(["todo", "github"] as const).map((keep) => (
              <Button
                key={keep}
                // Preselected: the TODO names a PI Lab agent, which GitHub can't take as assignee.
                data-preselected={conflict.preselect === keep}
                variant={conflict.preselect === keep ? "default" : "outline"}
                size="sm"
                className="h-8"
                disabled={resolve.isPending}
                onClick={() =>
                  resolve.mutate({
                    projectId: task.projectId,
                    relPath: task.relPath,
                    issue,
                    keep,
                  })
                }
              >
                {keep === "todo" ? t("Keep TODO") : t("Keep GitHub")}
              </Button>
            ))}
          </div>
        </section>
      ) : null}
      <section data-testid="issue-comments" className="mt-6 flex flex-col gap-2">
        <h3 className="text-muted-foreground text-xs">
          {t("Comments on GitHub issue #{issue}").replace("{issue}", String(issue))}
        </h3>
        <GithubSetupAction
          key={task.projectId}
          projectId={task.projectId}
          reason={syncNeedsSetup ? null : setupReason}
          onConnected={() => {
            if (syncNeedsSetup) syncIssues.mutate({ projectId: task.projectId })
            void comments.refetch()
          }}
        />
        {setupReason ? (
          syncNeedsSetup ? (
            <p className="text-muted-foreground text-xs">{t(setupReason)}</p>
          ) : null
        ) : comments.error ? (
          <WindowNotice
            role="alert"
            testId="todo-issue-comments-error"
            message={comments.error.message}
          />
        ) : !comments.data ? (
          <p className="text-muted-foreground text-xs">{t("Loading comments…")}</p>
        ) : comments.data.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("No comments")}</p>
        ) : (
          <ol className="flex flex-col gap-2">
            {comments.data.map((comment, index) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: comments are read-only and kept in order.
                key={index}
                data-testid="issue-comment"
                className="flex flex-col text-xs"
              >
                <span className="text-muted-foreground">
                  {new Date(comment.createdAt).toLocaleDateString()} · {comment.author}
                </span>
                <span className="whitespace-pre-wrap break-words">{comment.body}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  )
}

/**
 * The issue of a linked task on its card or row: the git issue icon and its
 * number; amber when the task and the issue both changed, red when the last
 * sync failed (the reason on hover).
 */
export function IssuePill({ task }: { task: TaskRecord }) {
  const t = useTranslate()
  const issue = task.issue ?? null
  if (issue === null) return null
  const sync = task.issueSync ?? null
  const title = sync?.error
    ? `${t("GitHub issue")} #${issue}: ${sync.error}`
    : sync?.conflict
      ? `${t("GitHub issue")} #${issue}: ${t("changed in the TODO and on GitHub")}`
      : `${t("GitHub issue")} #${issue}`
  return (
    <span
      data-testid="task-issue-pill"
      data-state={sync?.error ? "error" : sync?.conflict ? "conflict" : "ok"}
      title={title}
      className={cn(
        "flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px]",
        sync?.error
          ? "border-red-500/50 text-red-700 dark:text-red-400"
          : sync?.conflict
            ? "border-amber-500/50 text-amber-700 dark:text-amber-400"
            : "border-border text-muted-foreground",
      )}
    >
      <CircleDot className="size-3" aria-hidden />
      {issue}
    </span>
  )
}

/**
 * The git issue icon of an unlinked task's card or row: a pop-up with the TODO
 * view's Link issue (search, pick) and Create issue. Once the task is linked,
 * its issue pill shows instead.
 */
export function LinkIssueButton({ task, className }: { task: TaskRecord; className: string }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { report, notice } = useTaskFailure("link-issue-error")
  const rootRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [rootRef], () => setOpen(false))
  if ((task.issue ?? null) !== null) return null
  const label = t("Link a GitHub issue")
  return (
    // Clicks inside stay here: they do not open the task's TODO view.
    // biome-ignore lint/a11y/noStaticElementInteractions: only stops the click from reaching the card
    // biome-ignore lint/a11y/useKeyWithClickEvents: only stops the click from reaching the card
    <div ref={rootRef} className="relative" onClick={(event) => event.stopPropagation()}>
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-feature-help={t(
          "Link this task to an issue of the project's GitHub repository, or create one",
        )}
        onClick={() => {
          report(null)
          setOpen((current) => !current)
        }}
        className={className}
      >
        <CircleDot className="size-3.5" />
      </button>
      {open ? (
        <section
          role="dialog"
          aria-label={label}
          className="absolute top-full right-0 z-30 mt-1 w-72 rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-lg"
        >
          <IssueProperty task={task} report={report} />
          {notice}
        </section>
      ) : null}
    </div>
  )
}

/** Import the open GitHub issues of a project that no task links yet, as tasks. */
export function ImportIssuesButton({
  projectId,
  onError,
}: {
  projectId: string
  onError: (message: string | null) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const refresh = useRefreshTasks()
  const [setup, setSetup] = useState<string | null>(null)
  const [imported, setImported] = useState<{ imported: number; limited: boolean } | null>(null)
  const run = useMutation(
    trpc.science.tasks.importIssues.mutationOptions({
      onSuccess: async (result) => {
        setImported(result)
        await refresh()
      },
      onError: (error) => {
        if (needsGithubSetup(error.message)) setSetup(error.message)
        else onError(error.message)
      },
    }),
  )
  return (
    <span className="flex items-center gap-1.5">
      {imported !== null ? (
        <WindowNotice
          role="status"
          testId="import-issues-result"
          message={
            (imported.imported === 1
              ? t("1 issue imported")
              : t("{count} issues imported").replace("{count}", String(imported.imported))) +
            (imported.limited ? ` ${t("(only the 200 newest open issues were read)")}` : "")
          }
        />
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1 px-2"
        aria-label={t("Import issues")}
        title={t("Import issues")}
        disabled={run.isPending}
        data-feature-help={t(
          "Add the open GitHub issues of this project that no task links yet as tasks, each linked to its issue",
        )}
        onClick={() => {
          onError(null)
          setImported(null)
          run.mutate({ projectId })
        }}
      >
        <Download className="size-3.5" aria-hidden />
        <span className="@max-[540px]/tasks:hidden">{t("Import")}</span>
      </Button>
      {setup ? (
        <GithubSetupDialog
          projectId={projectId}
          reason={setup}
          onClose={() => setSetup(null)}
          onConnected={() => setSetup(null)}
        />
      ) : null}
    </span>
  )
}
