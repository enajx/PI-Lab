import type { ReviewParts } from "@pi-lab/local-db/editor-settings"
import { Button } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { Check, ChevronDown, ChevronRight, CornerUpLeft, File, ImageIcon, X } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { needsGithubSetup } from "../../../../../../shared/githubSetup"
import { GithubSetupAction } from "../../../../../components/GithubSetupDialog"
import { translateKnownError } from "../../../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../../../i18n/language"
import { useTRPC, useTRPCClient } from "../../../../../trpc/react"
import type { TaskRecord, TaskSessionInfo } from "./TasksWorkspace"
import { BranchLines, TodoPopup } from "./TodoView"
import { resolveResearchBranch } from "./taskMeta"

interface ReviewViewProps {
  task: TaskRecord
  /** The latest agent session started for the task, or null when it has none. */
  session: TaskSessionInfo | null
  /** The parts shown open (Settings > Review); the others open on a click. */
  parts: ReviewParts
  busy: boolean
  error: string | null
  onApprove: () => Promise<void>
  /** Send the work back with `note`; `toAgent`: also type the note into the agent session. */
  onSendBack: (note: string, toAgent: boolean) => Promise<void>
  /** Open a file of the project's main checkout in a project view tab. */
  onOpenFile: (relPath: string) => void
  onClose: () => void
}

/**
 * The review of an agent's work on a task, in a pop-up over Tasks: the agent's
 * last summary message (from its transcript, through the chat view), the files
 * its session changed since it started (with the full diff and the branch's
 * pull request), the artefacts among them, and the task's research question.
 * Approve marks the task done and approved; Send back puts it back in WIP with
 * the note in its details and can send the note to the same agent session.
 */
export function ReviewView({
  task,
  session,
  parts,
  busy,
  error,
  onApprove,
  onSendBack,
  onOpenFile,
  onClose,
}: ReviewViewProps) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const [note, setNote] = useState("")
  // Null until the user changes it: then on while the session runs.
  const [chosenToAgent, setToAgent] = useState<boolean | null>(null)
  const toAgent = chosenToAgent ?? session?.live ?? false
  const [failure, setFailure] = useState<string | null>(null)
  const report = (cause: unknown) => {
    console.warn("Review action failed:", cause)
    setFailure(cause instanceof Error ? cause.message : String(cause))
  }
  const changes = useQuery({
    ...trpc.science.tasks.reviewChanges.queryOptions(
      { sessionId: session?.sessionId ?? "" },
      { staleTime: 0 },
    ),
    enabled: session !== null,
  })
  const shownError = error ?? failure
  return (
    <TodoPopup label={`${t("Review")}: ${task.title}`} onClose={onClose}>
      <div data-testid="task-review" className="flex min-h-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-border border-b px-4 py-2">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-muted-foreground text-xs">{t("Review")}</span>
            <span className="truncate font-semibold text-base">{task.title}</span>
          </div>
          <button
            type="button"
            aria-label={t("Close review")}
            title={t("Close review")}
            onClick={onClose}
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" aria-hidden />
          </button>
        </header>
        {shownError ? (
          <div className="border-destructive/30 border-b bg-destructive/10 px-4 py-2 text-destructive text-xs">
            {translateKnownError(language, shownError)}
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
          {session === null ? (
            <p className="mb-4 text-muted-foreground text-sm">
              {t("No agent session was started for this task, so there is no agent work to show.")}
            </p>
          ) : null}
          <ResearchQuestion task={task} />
          {session ? (
            <>
              <Part title={t("Agent's summary")} open={parts.summary}>
                <Summary sessionId={session.sessionId} />
              </Part>
              <Part title={t("Files changed")} open={parts.code}>
                {changes.isError ? (
                  <p className="text-destructive text-xs">{changes.error.message}</p>
                ) : changes.data ? (
                  <FilesChanged
                    changes={changes.data}
                    projectId={task.projectId}
                    onConnected={() => void changes.refetch()}
                  />
                ) : (
                  <p className="text-muted-foreground text-xs">{t("Loading changes…")}</p>
                )}
              </Part>
              <Part title={t("Artefacts")} open={parts.artefacts}>
                {changes.data ? (
                  changes.data.artefacts.length > 0 ? (
                    <ul data-testid="review-artefacts" className="flex flex-wrap gap-2">
                      {changes.data.artefacts.map((path) => (
                        <Artefact
                          key={path}
                          sessionId={session.sessionId}
                          path={path}
                          checkoutInProject={changes.data.checkoutInProject}
                          onOpenFile={onOpenFile}
                        />
                      ))}
                    </ul>
                  ) : (
                    <p data-testid="review-artefacts" className="text-muted-foreground text-xs">
                      {t("No new or changed images, PDFs, HTML pages or reports.")}
                    </p>
                  )
                ) : changes.isError ? (
                  <p className="text-destructive text-xs">{changes.error.message}</p>
                ) : null}
              </Part>
            </>
          ) : null}
        </div>
        <footer className="flex flex-col gap-2 border-border border-t px-5 py-3">
          <textarea
            aria-label={t("Review note")}
            placeholder={t("What should change? Needed to send the work back.")}
            value={note}
            rows={2}
            onChange={(event) => setNote(event.target.value)}
            className="w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex flex-1 items-center gap-2 text-xs">
              <input
                type="checkbox"
                aria-label={t("Send the note to the agent session")}
                checked={toAgent}
                disabled={!session?.live}
                onChange={(event) => setToAgent(event.target.checked)}
              />
              {session?.live
                ? t("Send the note to the agent session")
                : t("The agent session has ended; the note goes only into the task's details.")}
            </label>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={busy || !note.trim()}
              data-feature-help={t(
                "Put the task back in WIP, add the note to its details, and mark it sent back",
              )}
              onClick={() =>
                void onSendBack(note.trim(), toAgent && (session?.live ?? false)).catch(report)
              }
            >
              <CornerUpLeft className="size-4" />
              {t("Send back")}
            </Button>
            <Button
              size="sm"
              className="gap-1.5"
              disabled={busy}
              data-feature-help={t("Mark the task done and approved")}
              onClick={() => void onApprove().catch(report)}
            >
              <Check className="size-4" />
              {t("Approve")}
            </Button>
          </div>
        </footer>
      </div>
    </TodoPopup>
  )
}

const IMAGE = /\.(png|jpe?g|gif|svg|webp)$/i
const OPENS_IN_TAB = /\.(pdf|html?)$/i

/**
 * One artefact of the agent's work: an image with its thumbnail; a PDF or an
 * HTML page as a button that opens it in a project view tab (only when the
 * session's checkout is inside the project's main checkout); other files by
 * their path.
 */
function Artefact({
  sessionId,
  path,
  checkoutInProject,
  onOpenFile,
}: {
  sessionId: string
  path: string
  checkoutInProject: string | null
  onOpenFile: (relPath: string) => void
}) {
  const t = useTranslate()
  const chip =
    "flex h-8 items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 text-xs"
  if (IMAGE.test(path)) {
    return (
      <li title={path} className={chip}>
        <ArtefactThumbnail sessionId={sessionId} path={path} />
        {path}
      </li>
    )
  }
  if (OPENS_IN_TAB.test(path)) {
    const relPath = checkoutInProject === null ? null : posixJoin(checkoutInProject, path)
    return (
      <li>
        <button
          type="button"
          aria-label={`${t("Open")} ${path}`}
          title={
            relPath === null
              ? t("This file is in a worktree outside the project; open it from there.")
              : path
          }
          disabled={relPath === null}
          onClick={() => {
            if (relPath !== null) onOpenFile(relPath)
          }}
          className={`${chip} hover:bg-accent disabled:opacity-60`}
        >
          <File className="size-3.5 text-muted-foreground" aria-hidden />
          {path}
        </button>
      </li>
    )
  }
  return (
    <li title={path} className={chip}>
      <File className="size-3.5 text-muted-foreground" aria-hidden />
      {path}
    </li>
  )
}

function posixJoin(dir: string, path: string): string {
  return dir === "" ? path : `${dir}/${path}`
}

/** An image of the session's checkout as a small thumbnail. */
function ArtefactThumbnail({ sessionId, path }: { sessionId: string; path: string }) {
  const trpc = useTRPC()
  const t = useTranslate()
  const image = useQuery(trpc.science.tasks.reviewImage.queryOptions({ sessionId, path }))
  // The file is there but the browser cannot show it.
  const [broken, setBroken] = useState(false)
  if (image.data && !broken) {
    return (
      <img
        src={image.data}
        alt={path}
        onError={() => setBroken(true)}
        className="size-7 shrink-0 rounded object-cover"
      />
    )
  }
  return (
    <ImageIcon
      aria-label={
        image.isError ? image.error.message : image.data === null ? t("File not found") : undefined
      }
      className={`size-4 shrink-0 ${image.isError || image.data === null ? "text-destructive" : "text-muted-foreground"}`}
    />
  )
}

/** A part of the review that can be opened and closed. */
function Part({ title, open, children }: { title: string; open: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(open)
  return (
    <section aria-label={title} className="mb-5">
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => setShown((current) => !current)}
        className="mb-2 flex items-center gap-1 font-medium text-muted-foreground text-xs hover:text-foreground"
      >
        {shown ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        {title}
      </button>
      {shown ? children : null}
    </section>
  )
}

/** The task's research question branch (RQ → subquestion), or a note that it has none. */
function ResearchQuestion({ task }: { task: TaskRecord }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const index = useQuery(
    trpc.science.tasks.researchQuestions.queryOptions({ projectId: task.projectId }),
  )
  const branch = task.rq && index.data ? resolveResearchBranch(task.rq, index.data) : null
  return (
    <section aria-label={t("Research question")} className="mb-5">
      <h3 className="mb-2 font-medium text-muted-foreground text-xs">{t("Research question")}</h3>
      <div data-testid="review-research" className="flex flex-col gap-1.5 text-xs">
        {!task.rq ? (
          <p className="text-muted-foreground">{t("This task has no research question.")}</p>
        ) : index.isError ? (
          <p className="text-destructive">{index.error.message}</p>
        ) : branch && index.data ? (
          <BranchLines branch={branch} index={index.data} title={task.title} />
        ) : index.data ? (
          <p className="text-amber-600 dark:text-amber-400">
            {t("{id} is not a research question id (RQ1 or RQ1.2).").replace("{id}", task.rq)}
          </p>
        ) : null}
      </div>
    </section>
  )
}

/** The agent's last text message, read from its chat view (its transcript). */
function Summary({ sessionId }: { sessionId: string }) {
  const t = useTranslate()
  const client = useTRPCClient()
  const [summary, setSummary] = useState<string | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const subscription = client.chat.view.subscribe(
      { sessionId },
      {
        onData: (view) => {
          const last = view.items.findLast((item) => item.kind === "assistant")
          setSummary(last && last.kind === "assistant" ? last.text : null)
        },
        onError: (cause) => setError(String(cause)),
      },
    )
    return () => subscription.unsubscribe()
  }, [client, sessionId])
  if (error) return <p className="text-destructive text-xs">{error}</p>
  if (summary === undefined) {
    return <p className="text-muted-foreground text-xs">{t("Reading the agent's transcript…")}</p>
  }
  if (summary === null) {
    return (
      <p className="text-muted-foreground text-xs">
        {t("The agent's transcript has no summary message.")}
      </p>
    )
  }
  return (
    <p
      data-testid="review-summary"
      className="cursor-text select-text whitespace-pre-wrap rounded-md bg-muted/30 p-3 text-sm"
    >
      {summary}
    </p>
  )
}

interface ReviewChangesData {
  checkout: string
  files: Array<{ path: string; change: string }>
  diff: string
  diffTruncated: boolean
  pr: { number: number; url: string } | null
  prNote: string | null
}

/** The files changed since the session started, the pull request, and the full diff on demand. */
function FilesChanged({
  changes,
  projectId,
  onConnected,
}: {
  changes: ReviewChangesData
  projectId: string
  onConnected: () => void
}) {
  const t = useTranslate()
  const [diffShown, setDiffShown] = useState(false)
  return (
    <div className="flex flex-col gap-2 text-xs">
      <p className="text-muted-foreground">
        {changes.checkout}
        {" · "}
        {changes.pr ? (
          <a href={changes.pr.url} target="_blank" rel="noreferrer" className="underline">
            #{changes.pr.number}
          </a>
        ) : (
          <span title={changes.prNote ?? undefined}>{t("No pull request")}</span>
        )}
      </p>
      {changes.prNote && needsGithubSetup(changes.prNote) ? (
        <GithubSetupAction
          projectId={projectId}
          reason={changes.prNote}
          onConnected={onConnected}
        />
      ) : null}
      {changes.files.length === 0 ? (
        <p data-testid="review-files" className="text-muted-foreground">
          {t("No files changed since the agent started.")}
        </p>
      ) : (
        <ul data-testid="review-files" className="flex flex-col gap-0.5 font-mono">
          {changes.files.map((file) => (
            <li key={file.path} className="flex gap-2">
              <span className="w-16 shrink-0 text-muted-foreground">
                {t(CHANGE_LABEL[file.change] ?? file.change)}
              </span>
              <span className="min-w-0 break-all">{file.path}</span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2"
          onClick={() => setDiffShown((current) => !current)}
        >
          {diffShown ? t("Hide full diff") : t("Show full diff")}
        </Button>
      </div>
      {diffShown ? (
        <pre
          data-testid="review-diff"
          className="max-h-96 cursor-text select-text overflow-auto rounded-md bg-muted/30 p-3 font-mono text-[11px]"
        >
          {changes.diff || t("No changes to tracked files.")}
          {changes.diffTruncated ? `\n${t("(The diff is cut here.)")}` : ""}
        </pre>
      ) : null}
    </div>
  )
}

const CHANGE_LABEL: Record<string, string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
}
