import {
  DEFAULT_TASK_PRIORITY_FORMAT,
  TASK_PRIORITY_LEVELS,
} from "@pi-lab/local-db/editor-settings"
import { Button, Input } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { X } from "lucide-react"
import { useRef, useState } from "react"
import { keepTabInside, useWindowFocus } from "../../../../../components/windowFocus"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../trpc/react"
import { closeQuickAddTodo, useQuickAddTodo } from "./quickAddTodoStore"
import { type SpecAnswer, SpecQuestions, type TaskCheck, withAnswers } from "./SpecCheck"
import { PRIORITY_LABEL } from "./taskMeta"

const SELECT = "h-8 w-full rounded-md border border-border bg-background px-2 text-sm"

/** The TODO file a new item goes to when the project has none yet. */
const NEW_TODO_FILE = "TODO.md"

/** What the dialog does now: the form, or a flow waiting for answers to the check's questions. */
type Step =
  | { kind: "form" }
  | { kind: "interview"; check: TaskCheck }
  | { kind: "delegate"; check: TaskCheck; taskId: string; revision: string }

/** The Add TODO dialog, shown while it is open (see {@link openQuickAddTodo}). */
export function QuickAddTodo() {
  const projectId = useQuickAddTodo()
  if (projectId === null) return null
  return <QuickAddTodoDialog initialProjectId={projectId} />
}

/**
 * Add a TODO item from anywhere: title, project, heading and priority, written
 * to the project's TODO Markdown. Add writes it as it is. Interview runs the
 * spec check on it first: its questions are answered here, the answers go into
 * the item's details, and the item is written once the check passes. Add and
 * delegate writes it, then starts it as an autonomous agent (the user's default
 * agent) after the spec check, asking the check's questions first when it does
 * not pass.
 */
function QuickAddTodoDialog({ initialProjectId }: { initialProjectId: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const listing = useQuery(trpc.science.tasks.list.queryOptions())
  const settings = useQuery(trpc.settings.get.queryOptions())
  const format = settings.data?.editor.taskPriorityFormat ?? DEFAULT_TASK_PRIORITY_FORMAT
  const sources = listing.data?.sources ?? []
  const [chosenProjectId, setProjectId] = useState<string | null>(null)
  const projectId =
    chosenProjectId ??
    (sources.some((source) => source.projectId === initialProjectId)
      ? initialProjectId
      : (sources[0]?.projectId ?? ""))
  const source = sources.find((candidate) => candidate.projectId === projectId) ?? null
  const [title, setTitle] = useState("")
  const [headingKey, setHeadingKey] = useState("")
  const [priority, setPriority] = useState("")
  const [details, setDetails] = useState("")
  const [step, setStep] = useState<Step>({ kind: "form" })
  // The item Add and delegate wrote, so a retry after a failed start does not write it again.
  const [added, setAdded] = useState<{ taskId: string; revision: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const panel = useRef<HTMLElement>(null)
  useWindowFocus(panel, "input")
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const create = useMutation(trpc.science.tasks.create.mutationOptions())
  const update = useMutation(trpc.science.tasks.update.mutationOptions())
  const checkSpec = useMutation(trpc.science.tasks.checkSpec.mutationOptions())
  const startAutonomous = useMutation(trpc.science.tasks.startAutonomous.mutationOptions())
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.science.tasks.list.queryKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.sessions.taskSessions.queryKey() }),
    ])

  // A project whose TODO file is ambiguous or unreadable cannot take a new item.
  const blocked =
    source?.state === "ambiguous" || source?.state === "error"
      ? (source.error ?? t("Choose the project's TODO file in Tasks first."))
      : null
  const ready = Boolean(source) && title.trim() !== "" && blocked === null && !busy

  const run = (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    void work()
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false))
  }

  /** Write the item to the TODO Markdown with the given details. */
  const write = async (withDetails: string) => {
    if (!source) throw new Error(t("Choose a project."))
    const written = await create.mutateAsync({
      projectId,
      relPath: source.relPath ?? NEW_TODO_FILE,
      expectedRevision: source.revision,
      ...(headingKey ? { headingKey } : {}),
      title: title.trim(),
      details: withDetails,
      status: "planned",
      priority: priority || null,
      labels: [],
      owner: null,
      rq: null,
    })
    await refresh()
    return written
  }

  /** Interview: check the draft; write it once the check passes. */
  const interview = async (withDetails: string) => {
    const check = await checkSpec.mutateAsync({
      projectId,
      title: title.trim(),
      details: withDetails,
      force: false,
    })
    if (check.state === "ready") {
      await write(withDetails)
      setDone(t("Added. The item is ready to hand off."))
      return
    }
    if (check.state === "failed") throw new Error(check.error ?? t("The spec check failed."))
    setStep({ kind: "interview", check })
  }

  /** Add and delegate: start the written item autonomously, or ask the check's questions. */
  const delegate = async (taskId: string, revision: string) => {
    const relPath = source?.relPath ?? NEW_TODO_FILE
    const result = await startAutonomous.mutateAsync({
      projectId,
      relPath,
      selector: { id: taskId },
      // The user's default agent, as the spec check uses.
      agentId: null,
      model: null,
      effort: null,
    })
    await refresh()
    if (result.started) {
      setDone(t("Added. An autonomous agent started on it; you hear back through Review."))
      return
    }
    if (result.check.state === "failed") {
      throw new Error(result.check.error ?? t("The spec check failed."))
    }
    setStep({ kind: "delegate", check: result.check, taskId, revision })
  }

  const answer = async (answers: SpecAnswer[]) => {
    const next = withAnswers(details, answers)
    setDetails(next)
    if (step.kind === "interview") {
      await interview(next)
      return
    }
    if (step.kind === "delegate") {
      const written = await update.mutateAsync({
        projectId,
        relPath: source?.relPath ?? NEW_TODO_FILE,
        expectedRevision: step.revision,
        selector: { id: step.taskId },
        details: next,
      })
      // A retry after a failed start uses the item as written now.
      setStep({ ...step, revision: written.revision })
      await delegate(step.taskId, written.revision)
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="presentation">
      <section
        ref={panel}
        tabIndex={-1}
        onKeyDown={(event) => {
          keepTabInside(event)
          if (event.key === "Escape") closeQuickAddTodo()
        }}
        role="dialog"
        aria-modal="true"
        aria-label={t("Add TODO")}
        data-testid="quick-add-todo"
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
      >
        <header className="flex items-center justify-between border-border border-b px-4 py-3">
          <h2 className="font-semibold text-sm">{t("Add TODO")}</h2>
          <button
            type="button"
            aria-label={t("Close")}
            onClick={closeQuickAddTodo}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </header>
        <div className="flex flex-col gap-3 overflow-y-auto p-4 text-sm">
          {done ? (
            <>
              <p data-testid="quick-add-done">{done}</p>
              <div className="flex justify-end">
                <Button size="sm" onClick={closeQuickAddTodo}>
                  {t("Close")}
                </Button>
              </div>
            </>
          ) : step.kind === "form" ? (
            <form className="contents" onSubmit={(event) => event.preventDefault()}>
              <div className="flex flex-col gap-1 text-xs">
                <label htmlFor="quick-add-todo-title" className="font-medium">
                  {t("Title")}
                </label>
                <Input
                  id="quick-add-todo-title"
                  aria-label={t("Title")}
                  value={title}
                  autoFocus
                  onChange={(event) => setTitle(event.target.value.replace(/[\r\n]+/g, " "))}
                />
              </div>
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium">{t("Project")}</span>
                <select
                  aria-label={t("Project")}
                  value={projectId}
                  onChange={(event) => {
                    setProjectId(event.target.value)
                    setHeadingKey("")
                  }}
                  className={SELECT}
                >
                  {sources.map((candidate) => (
                    <option key={candidate.projectId} value={candidate.projectId}>
                      {candidate.projectName}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium">{t("Heading")}</span>
                <select
                  aria-label={t("Heading")}
                  value={headingKey}
                  onChange={(event) => setHeadingKey(event.target.value)}
                  className={SELECT}
                >
                  <option value="">{t("End of the file")}</option>
                  {(source?.headings ?? []).map((heading) => (
                    <option key={heading.key} value={heading.key}>
                      {heading.path.join(" / ")}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium">{t("Priority")}</span>
                <select
                  aria-label={t("Priority")}
                  value={priority}
                  onChange={(event) => setPriority(event.target.value)}
                  className={SELECT}
                >
                  <option value="">{t("No priority")}</option>
                  {TASK_PRIORITY_LEVELS.map((level) => (
                    <option key={level} value={format.write[level]}>
                      {t(PRIORITY_LABEL[level])}
                    </option>
                  ))}
                </select>
              </label>
              {blocked ? <p className="text-destructive text-xs">{blocked}</p> : null}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!ready || added !== null}
                  data-feature-help={t(
                    "An agent asks questions to fill the item's details and done check, then the item is written.",
                  )}
                  onClick={() => run(() => interview(details))}
                >
                  {t("Interview")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!ready}
                  data-feature-help={t(
                    "Add the item, then start it as an autonomous agent after the spec check.",
                  )}
                  onClick={() =>
                    run(async () => {
                      if (added) {
                        await delegate(added.taskId, added.revision)
                        return
                      }
                      const written = await write(details)
                      const taskId = written.task.id
                      if (!taskId) throw new Error(t("The new item got no id."))
                      setAdded({ taskId, revision: written.revision })
                      await delegate(taskId, written.revision)
                    })
                  }
                >
                  {t("Add and delegate")}
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={!ready || added !== null}
                  onClick={() =>
                    run(async () => {
                      await write(details)
                      closeQuickAddTodo()
                    })
                  }
                >
                  {t("Add")}
                </Button>
              </div>
            </form>
          ) : (
            <>
              <p className="font-medium">{title}</p>
              <p className="text-muted-foreground text-xs">
                {step.kind === "interview"
                  ? t("Answer these questions; the answers go into the item's details.")
                  : t(
                      "The item was added. Answer these questions; the agent starts once the check passes.",
                    )}
              </p>
              <SpecQuestions
                questions={step.check.questions}
                submitLabel="Add answers and check again"
                busy={busy}
                onSubmit={(answers) =>
                  new Promise<void>((resolve) => {
                    run(() => answer(answers))
                    resolve()
                  })
                }
              />
              {step.kind === "interview" ? (
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await write(details)
                        closeQuickAddTodo()
                      })
                    }
                  >
                    {t("Add as it is")}
                  </Button>
                </div>
              ) : null}
            </>
          )}
          {error ? (
            <WindowNotice role="alert" testId="quick-add-todo-error" message={error} />
          ) : null}
        </div>
      </section>
    </div>
  )
}
