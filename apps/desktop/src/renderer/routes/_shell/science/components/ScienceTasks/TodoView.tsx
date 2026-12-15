import {
  TASK_PRIORITY_LEVELS,
  type TaskPriorityFormat,
  type TaskPriorityLevel,
  type TaskViewMode,
} from "@pi-lab/local-db/editor-settings"
import { Button, cn, Input } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import {
  ChevronDown,
  CornerDownRight,
  File,
  FileText,
  Flag,
  Hammer,
  ImageIcon,
  Link2,
  PanelRight,
  Paperclip,
  PictureInPicture2,
  Trash2,
  X,
} from "lucide-react"
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { translateKnownError } from "../../../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../../../i18n/language"
import { KEEPS_ESCAPE, OPEN_OVERLAY } from "../../../../../shortcuts/keyGuards"
import { useTRPC } from "../../../../../trpc/react"
import type { AgentChoice, TaskDraft, TaskRecord, TaskSource, TaskStatus } from "./TasksWorkspace"
import { Activity, SubTasks } from "./TodoSections"
import {
  findArtifacts,
  PRIORITY_COLOR,
  PRIORITY_LABEL,
  type ResearchBranch,
  resolveResearchBranch,
  type TaskArtifact,
  taskPriorityLevel,
} from "./taskMeta"

/** Where a Build agent works: the main checkout or a new git worktree. */
export type BuildPlace = "main" | "worktree"

const STATUS_CHOICES: Array<{ value: TaskStatus; label: string }> = [
  { value: "backlog", label: "Backlog" },
  { value: "planned", label: "Planned" },
  { value: "wip", label: "WIP" },
  { value: "done", label: "Done" },
]

/**
 * Fields to write, or a function that computes them from the task as the
 * previous write left it (for edits that build on the current value).
 */
export type TaskPatch = Partial<TaskDraft> | ((current: TaskRecord) => Partial<TaskDraft>)

/** Select value of the "Other…" assignee choice. */
const OTHER_ASSIGNEE = "__other__"

interface TodoViewProps {
  task: TaskRecord
  source: TaskSource | null
  agents: AgentChoice[]
  defaultAgentId: string
  /** The user's own name, offered as an assignee; null until known. */
  userName: string | null
  priorityFormat: TaskPriorityFormat
  busy: boolean
  error: string | null
  /** Where the view is shown: a tab in the Tasks right panel, or a pop-up. */
  mode: TaskViewMode
  /** Show the view in the other place (pop-up ↔ right panel). */
  onSwitchMode: () => void
  onClose: () => void
  /** Write only the given fields of the task. */
  onUpdate: (task: TaskRecord, patch: TaskPatch) => Promise<void>
  onMoveToHeading: (task: TaskRecord, headingKey: string) => Promise<void>
  onDelete: (task: TaskRecord) => Promise<void>
  /** Pick a file, copy it into the attachments folder and link it in the details. */
  onAttachFile: (task: TaskRecord) => Promise<void>
  onBuild: (task: TaskRecord, agentId: string, place: BuildPlace) => Promise<void>
  /** The task's sub-tasks, in file order (none for a sub-task). */
  subTasks: TaskRecord[]
  /** The parent of a sub-task, or null. */
  parent: TaskRecord | null
  /** Show another task (a sub-task or the parent) in this view. */
  onOpenTask: (task: TaskRecord) => void
  /** Add a planned sub-task with this title under the task. */
  onAddSubTask: (task: TaskRecord, title: string) => Promise<void>
  /** Mark a sub-task done, or planned again when it is done. */
  onToggleSubTask: (subTask: TaskRecord) => Promise<void>
}

/**
 * One TODO, after Linear's issue view: the title, the details and their
 * artifacts, its sub-tasks (or a link to its parent), its activity, and the
 * task's properties. It is shown in the Tasks right panel or
 * in a pop-up ({@link TodoPopup}); wide enough, the properties take a column on
 * the right, else they follow the details. Every edit is written to the TODO
 * Markdown right away.
 */
export function TodoView({
  task,
  source,
  agents,
  defaultAgentId,
  userName,
  priorityFormat,
  busy,
  error,
  mode,
  onSwitchMode,
  onClose,
  onUpdate,
  onMoveToHeading,
  onDelete,
  onAttachFile,
  onBuild,
  subTasks,
  parent,
  onOpenTask,
  onAddSubTask,
  onToggleSubTask,
}: TodoViewProps) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  // A failure that is not a write's error (those come in `error`), e.g. the file picker.
  const [failure, setFailure] = useState<string | null>(null)
  // A successful write gives the task a new revision, which clears the old failure.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared on each new revision.
  useEffect(() => setFailure(null), [task.revision])
  const report = (cause: unknown) => {
    console.warn("Task action failed:", cause)
    setFailure(cause instanceof Error ? cause.message : String(cause))
  }
  const shownError = error ?? failure
  return (
    <ReportFailure.Provider value={report}>
      <div data-testid="todo-view" className="@container flex min-h-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-border border-b px-3 py-2">
          <span className="order-1 min-w-0 flex-1 truncate text-muted-foreground text-xs">
            {task.projectName}
            {task.heading ? ` › ${task.heading.path.join(" / ")}` : ""}
          </span>
          {/* Narrow, Build and Delete go to a second line so the icons stay in view. */}
          <div className="order-3 flex basis-full items-center gap-1 @2xl:order-2 @2xl:basis-auto">
            <BuildMenu
              agents={agents}
              defaultAgentId={defaultAgentId}
              busy={busy}
              onBuild={(agentId, place) => onBuild(task, agentId, place)}
            />
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 text-destructive"
              data-feature-help={t("Delete this task from the TODO Markdown")}
              disabled={busy}
              onClick={() => void onDelete(task).catch(report)}
            >
              <Trash2 className="size-4" />
              {t("Delete")}
            </Button>
          </div>
          <div className="order-2 flex items-center @2xl:order-3">
            <IconButton
              label={mode === "panel" ? t("Open as pop-up") : t("Open in side panel")}
              help={t(
                "Show tasks in a pop-up or in the right panel. Settings > Tasks has the same choice.",
              )}
              onClick={onSwitchMode}
            >
              {mode === "panel" ? (
                <PictureInPicture2 className="size-4" aria-hidden />
              ) : (
                <PanelRight className="size-4" aria-hidden />
              )}
            </IconButton>
            <IconButton
              label={t("Close task")}
              help={t("Close this task and go back to the list or board")}
              onClick={onClose}
            >
              <X className="size-4" aria-hidden />
            </IconButton>
          </div>
        </header>
        {shownError ? (
          <div className="border-destructive/30 border-b bg-destructive/10 px-4 py-2 text-destructive text-xs">
            {translateKnownError(language, shownError)}
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto @2xl:flex @2xl:overflow-hidden">
          <main className="min-w-0 px-5 py-4 @2xl:flex-1 @2xl:overflow-auto @2xl:px-8 @2xl:py-6">
            <TitleField task={task} onSave={(title) => onUpdate(task, { title })} />
            <DescriptionField task={task} onSave={(details) => onUpdate(task, { details })} />
            <Artifacts
              task={task}
              onAddLink={(link) =>
                onUpdate(task, (current) => ({
                  details: current.details.trim()
                    ? `${current.details.replace(/\n+$/, "")}\n${link}`
                    : link,
                }))
              }
              onAttachFile={() => onAttachFile(task)}
            />
            <SubTasks
              task={task}
              subTasks={subTasks}
              parent={parent}
              busy={busy}
              report={report}
              onOpen={onOpenTask}
              onAdd={(title) => onAddSubTask(task, title)}
              onToggle={onToggleSubTask}
            />
            <Activity task={task} />
          </main>
          <aside
            aria-label={t("Properties")}
            className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-4 border-border border-t px-5 py-4 @2xl:flex @2xl:w-72 @2xl:shrink-0 @2xl:flex-col @2xl:overflow-auto @2xl:border-t-0 @2xl:border-l @2xl:px-4 @2xl:py-5"
          >
            <Property label={t("Status")}>
              <select
                aria-label={t("Status")}
                value={task.status}
                onChange={(event) =>
                  void onUpdate(task, { status: event.target.value as TaskStatus }).catch(report)
                }
                className={SELECT}
              >
                {STATUS_CHOICES.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {t(choice.label)}
                  </option>
                ))}
              </select>
            </Property>
            <PriorityProperty
              value={task.priority}
              format={priorityFormat}
              onChange={(priority) => onUpdate(task, { priority })}
            />
            <AssigneeProperty
              value={task.owner}
              agents={agents}
              userName={userName}
              onChange={(owner) => onUpdate(task, { owner })}
            />
            <LabelsProperty
              labels={task.labels}
              onChange={(change) =>
                onUpdate(task, (current) => ({ labels: change(current.labels) }))
              }
            />
            <Property label={t("Heading")}>
              <select
                aria-label={t("Heading")}
                value={task.heading?.key ?? ""}
                onChange={(event) => void onMoveToHeading(task, event.target.value).catch(report)}
                className={SELECT}
              >
                {task.heading ? null : <option value="">{t("No heading")}</option>}
                {(source?.headings ?? []).map((heading) => (
                  <option key={heading.key} value={heading.key}>
                    {heading.path.join(" / ")}
                  </option>
                ))}
              </select>
            </Property>
            <ResearchProperty task={task} onChange={(rq) => onUpdate(task, { rq })} />
          </aside>
        </div>
      </div>
    </ReportFailure.Provider>
  )
}

const SELECT = "h-8 w-full rounded-md border border-border bg-background px-2 text-sm"

/** A small icon-only button of the view's header. */
function IconButton({
  label,
  help,
  onClick,
  children,
}: {
  label: string
  help: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-feature-help={help}
      onClick={onClick}
      className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      {children}
    </button>
  )
}

/**
 * The pop-up that holds a {@link TodoView} over the Tasks board. Escape closes it
 * unless focus is in a text field, one of its menus is open or a dialog is open
 * over it (those use Escape themselves); so does a click outside it.
 */
export function TodoPopup({
  label,
  onClose,
  children,
}: {
  label: string
  onClose: () => void
  children: ReactNode
}) {
  const dialogRef = useRef<HTMLElement | null>(null)
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const latestClose = useRef(onClose)
  latestClose.current = onClose
  useEffect(() => {
    dialogRef.current?.focus()
    // A press on the dimmed backdrop (not on the pop-up or a menu over it) closes it.
    const onPress = (event: MouseEvent) => {
      if (event.target === backdropRef.current) latestClose.current()
    }
    window.addEventListener("mousedown", onPress)
    return () => window.removeEventListener("mousedown", onPress)
  }, [])
  return (
    <div
      ref={backdropRef}
      role="presentation"
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-6"
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        data-testid="todo-popup"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return
          const target = event.target as Element
          if (target.closest(KEEPS_ESCAPE)) return
          const popup = event.currentTarget
          if (popup.querySelector('[aria-expanded="true"]')) return
          // A dialog over the pop-up (the delete question) takes Escape itself.
          const overlays = Array.from(document.querySelectorAll(OPEN_OVERLAY))
          if (overlays.some((overlay) => !popup.contains(overlay))) return
          event.preventDefault()
          onClose()
        }}
        className="flex h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl outline-none"
      >
        {children}
      </section>
    </div>
  )
}

/** Shows a failed action's message in the view's error banner. */
const ReportFailure = createContext<(cause: unknown) => void>((cause) => {
  console.warn("Task action failed:", cause)
})

function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="font-medium text-muted-foreground text-xs">{label}</span>
      {children}
    </div>
  )
}

/** The title, written when the field loses focus or on Enter; Escape puts the saved one back. */
function TitleField({
  task,
  onSave,
}: {
  task: TaskRecord
  onSave: (title: string) => Promise<void>
}) {
  const t = useTranslate()
  const report = useContext(ReportFailure)
  const [draft, setDraft] = useState<{ text: string; base: string } | null>(null)
  // The typed text stays in the field until the save succeeds, so a refused save loses nothing.
  const commit = () => {
    if (draft === null) return
    const title = draft.text.trim()
    if (!title || title === task.title) {
      setDraft(null)
      return
    }
    if (draft.base !== task.title) {
      // Changed in the file since the edit began: warn once, then the next save writes.
      setDraft({ text: draft.text, base: task.title })
      report(
        new Error(
          t(
            "The title was changed in the TODO file while you were editing. Your text is kept; leave the field again to save it over the new title.",
          ),
        ),
      )
      return
    }
    void onSave(title)
      .then(() => setDraft(null))
      .catch(report)
  }
  return (
    <input
      aria-label={t("Title")}
      value={draft?.text ?? task.title}
      onChange={(event) => setDraft({ text: event.target.value, base: draft?.base ?? task.title })}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur()
        if (event.key === "Escape") setDraft(null)
      }}
      className="w-full bg-transparent font-semibold text-xl outline-none"
    />
  )
}

/** The task's detail block, written when the field loses focus. */
function DescriptionField({
  task,
  onSave,
}: {
  task: TaskRecord
  onSave: (details: string) => Promise<void>
}) {
  const t = useTranslate()
  const report = useContext(ReportFailure)
  const [draft, setDraft] = useState<{ text: string; base: string } | null>(null)
  const value = draft?.text ?? task.details
  return (
    <textarea
      aria-label={t("Description")}
      value={value}
      placeholder={t("Add a description…")}
      rows={Math.max(4, value.split("\n").length + 1)}
      onChange={(event) =>
        setDraft({ text: event.target.value, base: draft?.base ?? task.details })
      }
      onBlur={() => {
        if (draft === null) return
        const details = draft.text.replace(/\s+$/, "")
        if (details === task.details) {
          setDraft(null)
          return
        }
        if (draft.base !== task.details) {
          // Changed in the file since the edit began: warn once, then the next save writes.
          setDraft({ text: draft.text, base: task.details })
          report(
            new Error(
              t(
                "The description was changed in the TODO file while you were editing. Your text is kept; leave the field again to save it over the new description.",
              ),
            ),
          )
          return
        }
        // The typed text stays in the field until the save succeeds.
        void onSave(details)
          .then(() => setDraft(null))
          .catch(report)
      }}
      className="mt-3 w-full resize-none bg-transparent text-sm leading-6 outline-none"
    />
  )
}

function Artifacts({
  task,
  onAddLink,
  onAttachFile,
}: {
  task: TaskRecord
  onAddLink: (link: string) => Promise<void>
  onAttachFile: () => Promise<void>
}) {
  const t = useTranslate()
  const artifacts = findArtifacts(task.details, task.relPath)
  return (
    <section aria-label={t("Artifacts")} className="mt-6 flex flex-col gap-2">
      <h2 className="font-medium text-muted-foreground text-xs">{t("Artifacts")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        {artifacts.map((artifact) => (
          <ArtifactChip key={artifact.target} projectId={task.projectId} artifact={artifact} />
        ))}
        <AddArtifact onAddLink={onAddLink} onAttachFile={onAttachFile} />
      </div>
    </section>
  )
}

function ArtifactChip({ projectId, artifact }: { projectId: string; artifact: TaskArtifact }) {
  const body = (
    <>
      {artifact.kind === "image" && artifact.projectPath ? (
        <Thumbnail projectId={projectId} relPath={artifact.projectPath} />
      ) : (
        <ArtifactIcon kind={artifact.kind} />
      )}
      <span className="min-w-0 max-w-56 truncate">{artifact.label}</span>
    </>
  )
  const className =
    "flex h-9 items-center gap-2 rounded-md border border-border bg-muted/30 px-2 text-xs"
  return /^https?:\/\//i.test(artifact.target) ? (
    <a
      data-testid="todo-artifact"
      data-kind={artifact.kind}
      href={artifact.target}
      target="_blank"
      rel="noreferrer"
      title={artifact.target}
      className={cn(className, "hover:bg-accent")}
    >
      {body}
    </a>
  ) : (
    <span
      data-testid="todo-artifact"
      data-kind={artifact.kind}
      title={artifact.target}
      className={className}
    >
      {body}
    </span>
  )
}

function ArtifactIcon({ kind }: { kind: TaskArtifact["kind"] }) {
  const className = "size-4 shrink-0 text-muted-foreground"
  if (kind === "link") return <Link2 className={className} />
  if (kind === "document") return <FileText className={className} />
  if (kind === "image") return <ImageIcon className={className} />
  return <File className={className} />
}

function Thumbnail({ projectId, relPath }: { projectId: string; relPath: string }) {
  const trpc = useTRPC()
  const t = useTranslate()
  const image = useQuery(trpc.science.tasks.image.queryOptions({ projectId, relPath }))
  // The file is there but the browser cannot show it.
  const [broken, setBroken] = useState(false)
  if (image.data && !broken) {
    return (
      <img
        src={image.data}
        alt={relPath}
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
      className={cn(
        "size-4 shrink-0",
        image.isError || image.data === null ? "text-destructive" : "text-muted-foreground",
      )}
    />
  )
}

function AddArtifact({
  onAddLink,
  onAttachFile,
}: {
  onAddLink: (link: string) => Promise<void>
  onAttachFile: () => Promise<void>
}) {
  const t = useTranslate()
  const report = useContext(ReportFailure)
  const [open, setOpen] = useState(false)
  const [link, setLink] = useState("")
  const rootRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [rootRef], () => setOpen(false))
  return (
    <div ref={rootRef} className="relative">
      <Button
        variant="outline"
        size="sm"
        className="h-9 gap-1.5"
        data-feature-help={t(
          "Add a link to the task's details, or copy a file into the project's attachments folder and link it",
        )}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Paperclip className="size-4" />
        {t("Add link or file")}
      </Button>
      {open ? (
        <div className="absolute top-full left-0 z-30 mt-1 flex w-80 flex-col gap-2 rounded-md border border-border bg-popover p-3 shadow-lg">
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              const value = link.trim()
              if (!value) return
              void onAddLink(value)
                .then(() => {
                  setLink("")
                  setOpen(false)
                })
                .catch(report)
            }}
          >
            <Input
              aria-label={t("Link")}
              placeholder="https://…"
              value={link}
              onChange={(event) => setLink(event.target.value)}
              className="h-8"
              autoFocus
            />
            <Button type="submit" size="sm" className="h-8" disabled={!link.trim()}>
              {t("Add link")}
            </Button>
          </form>
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5"
            onClick={() =>
              void onAttachFile()
                .then(() => setOpen(false))
                .catch(report)
            }
          >
            <File className="size-4" />
            {t("Choose file…")}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function PriorityProperty({
  value,
  format,
  onChange,
}: {
  value: string | null
  format: TaskPriorityFormat
  onChange: (priority: string | null) => Promise<void>
}) {
  const t = useTranslate()
  const report = useContext(ReportFailure)
  const level = taskPriorityLevel(value, format)
  // An unparsable value stays selected as itself until another level is chosen.
  const selected = level ?? (value === null ? "" : `raw:${value}`)
  return (
    <Property label={t("Priority")}>
      <div className="flex items-center gap-2">
        <Flag
          aria-hidden
          className={cn(
            "size-4 shrink-0",
            level ? PRIORITY_COLOR[level] : "text-muted-foreground/40",
          )}
        />
        <select
          aria-label={t("Priority")}
          value={selected}
          onChange={(event) => {
            const next = event.target.value
            if (next.startsWith("raw:")) return
            void onChange(next ? format.write[next as TaskPriorityLevel] : null).catch(report)
          }}
          className={SELECT}
        >
          <option value="">{t("No priority")}</option>
          {TASK_PRIORITY_LEVELS.map((choice) => (
            <option key={choice} value={choice}>
              {t(PRIORITY_LABEL[choice])}
            </option>
          ))}
          {level === null && value !== null ? (
            <option value={`raw:${value}`}>{value}</option>
          ) : null}
        </select>
      </div>
    </Property>
  )
}

function AssigneeProperty({
  value,
  agents,
  userName,
  onChange,
}: {
  value: string | null
  agents: AgentChoice[]
  userName: string | null
  onChange: (owner: string | null) => Promise<void>
}) {
  const t = useTranslate()
  const report = useContext(ReportFailure)
  const [other, setOther] = useState<string | null>(null)
  const known = [
    ...(userName ? [{ id: userName, label: `${userName} (${t("you")})` }] : []),
    ...agents.map((agent) => ({ id: agent.id, label: agent.label })),
  ]
  const isKnown = value === null || known.some((choice) => choice.id === value)
  const selected = other !== null ? OTHER_ASSIGNEE : (value ?? "")
  return (
    <Property label={t("Assignee")}>
      <select
        aria-label={t("Assignee")}
        value={selected}
        onChange={(event) => {
          const next = event.target.value
          if (next === OTHER_ASSIGNEE) {
            setOther(isKnown ? "" : (value ?? ""))
            return
          }
          setOther(null)
          if (next === (value ?? "")) return
          void onChange(next || null).catch(report)
        }}
        className={SELECT}
      >
        <option value="">{t("No assignee")}</option>
        {known.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
        {!isKnown && value !== null && other === null ? (
          <option value={value}>{value}</option>
        ) : null}
        <option value={OTHER_ASSIGNEE}>{t("Other…")}</option>
      </select>
      {other !== null ? (
        <Input
          aria-label={t("Other assignee")}
          placeholder={t("Name")}
          value={other}
          autoFocus
          onChange={(event) => setOther(event.target.value)}
          onBlur={() => {
            const next = other.trim()
            setOther(null)
            if (next && next !== value) void onChange(next).catch(report)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur()
            if (event.key === "Escape") setOther(null)
          }}
          className="h-8"
        />
      ) : null}
    </Property>
  )
}

function LabelsProperty({
  labels,
  onChange,
}: {
  labels: string[]
  /** Write the labels `change` makes from the task's current labels. */
  onChange: (change: (current: string[]) => string[]) => Promise<void>
}) {
  const t = useTranslate()
  const report = useContext(ReportFailure)
  const [draft, setDraft] = useState("")
  return (
    <Property label={t("Labels")}>
      <div className="flex flex-wrap gap-1">
        {labels.map((label) => (
          <span
            key={label}
            className="flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-muted-foreground text-xs"
          >
            #{label}
            <button
              type="button"
              aria-label={`${t("Remove label")} ${label}`}
              onClick={() =>
                void onChange((current) =>
                  current.filter((candidate) => candidate !== label),
                ).catch(report)
              }
              className="rounded hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const label = draft.trim()
          if (!label || labels.includes(label)) return
          setDraft("")
          void onChange((current) =>
            current.includes(label) ? current : [...current, label],
          ).catch((cause: unknown) => {
            setDraft(label)
            report(cause)
          })
        }}
      >
        <Input
          aria-label={t("Add label")}
          placeholder={t("Add label")}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          className="h-8"
        />
      </form>
    </Property>
  )
}

/**
 * The task's branch of the research question tree (RQ → subquestion → this
 * TODO) and a choice of the `#rq/` id. Ids that the files do not have, and
 * missing files, are shown as such.
 */
function ResearchProperty({
  task,
  onChange,
}: {
  task: TaskRecord
  onChange: (rq: string | null) => Promise<void>
}) {
  const t = useTranslate()
  const report = useContext(ReportFailure)
  const trpc = useTRPC()
  const index = useQuery(
    trpc.science.tasks.researchQuestions.queryOptions({ projectId: task.projectId }),
  )
  const data = index.data
  const branch = task.rq && data ? resolveResearchBranch(task.rq, data) : null
  const choices = data
    ? [
        ...data.research.questions.map((question) => ({
          id: question.id,
          label: question.title ? `${question.id} · ${question.title}` : question.id,
        })),
        ...data.experiments.subquestions.map((subquestion) => ({
          id: subquestion.id,
          label: `${subquestion.id} · ${subquestion.text}`,
        })),
      ].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
    : []
  const current = task.rq
  // The `#rq/` value as written may differ in case from the id in the files.
  const selected =
    choices.find((choice) => choice.id.toUpperCase() === current?.toUpperCase())?.id ?? current
  return (
    <Property label={t("Research question")}>
      <select
        aria-label={t("Research question")}
        value={selected ?? ""}
        onChange={(event) => void onChange(event.target.value || null).catch(report)}
        className={SELECT}
      >
        <option value="">{t("No research question")}</option>
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
        {current && !choices.some((choice) => choice.id.toUpperCase() === current.toUpperCase()) ? (
          <option value={current}>{current}</option>
        ) : null}
      </select>
      {index.isError ? (
        <p className="text-destructive text-xs">{index.error.message}</p>
      ) : current && data ? (
        <div data-testid="todo-research-branch" className="flex flex-col gap-1.5 text-xs">
          {branch ? (
            <BranchLines branch={branch} index={data} title={task.title} />
          ) : (
            <p className="text-amber-600 dark:text-amber-400">
              {t("{id} is not a research question id (RQ1 or RQ1.2).").replace("{id}", current)}
            </p>
          )}
        </div>
      ) : null}
    </Property>
  )
}

function BranchLines({
  branch,
  index,
  title,
}: {
  branch: ResearchBranch
  index: { research: { relPath: string }; experiments: { relPath: string } }
  title: string
}) {
  const t = useTranslate()
  const { question, subquestion } = branch
  return (
    <>
      <BranchLine depth={0} id={question.id}>
        {question.status === "found" ? (
          <>
            {question.title ? <span className="font-medium">{question.title}</span> : null}
            {question.text ? <span className="text-muted-foreground">{question.text}</span> : null}
          </>
        ) : question.status === "unclassified" ? (
          <span className="text-muted-foreground">{t("Unclassified")}</span>
        ) : (
          <MissingNote
            text={
              question.status === "no-file"
                ? t("{file} not found").replace("{file}", index.research.relPath)
                : t("{id} is not in {file}")
                    .replace("{id}", question.id)
                    .replace("{file}", index.research.relPath)
            }
          />
        )}
      </BranchLine>
      {subquestion ? (
        <BranchLine depth={1} id={subquestion.id}>
          {subquestion.status === "found" ? (
            <span className="text-muted-foreground">{subquestion.text}</span>
          ) : (
            <MissingNote
              text={
                subquestion.status === "no-file"
                  ? t("{file} not found").replace("{file}", index.experiments.relPath)
                  : t("{id} is not in {file}")
                      .replace("{id}", subquestion.id)
                      .replace("{file}", index.experiments.relPath)
              }
            />
          )}
        </BranchLine>
      ) : null}
      <BranchLine depth={subquestion ? 2 : 1} id={null}>
        <span className="font-medium">{title}</span>
      </BranchLine>
    </>
  )
}

function BranchLine({
  depth,
  id,
  children,
}: {
  depth: number
  id: string | null
  children: ReactNode
}) {
  return (
    <div className="flex min-w-0 gap-1.5" style={{ paddingLeft: `${depth * 12}px` }}>
      {depth > 0 ? (
        <CornerDownRight className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
      ) : null}
      <div className="flex min-w-0 flex-col">
        {id ? <span className="font-mono text-[11px]">{id}</span> : null}
        {children}
      </div>
    </div>
  )
}

function MissingNote({ text }: { text: string }) {
  return <span className="text-amber-600 dark:text-amber-400">{text}</span>
}

/** The Build button: choose an agent and where it works, then start it on this task. */
function BuildMenu({
  agents,
  defaultAgentId,
  busy,
  onBuild,
}: {
  agents: AgentChoice[]
  defaultAgentId: string
  busy: boolean
  onBuild: (agentId: string, place: BuildPlace) => Promise<void>
}) {
  const t = useTranslate()
  const report = useContext(ReportFailure)
  const [open, setOpen] = useState(false)
  const [chosenAgentId, setAgentId] = useState<string | null>(null)
  const [place, setPlace] = useState<BuildPlace>("main")
  const rootRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [rootRef, menuRef], () => setOpen(false))
  // The menu is drawn over everything at the button's place (a narrow panel would
  // cut it off), right-aligned to the button and kept inside the window.
  const [menuPlace, setMenuPlace] = useState<{ top: number; left: number } | null>(null)
  const toggle = () => {
    const rect = rootRef.current?.getBoundingClientRect()
    if (!open && rect) {
      setMenuPlace({ top: rect.bottom + 4, left: Math.max(8, rect.right - BUILD_MENU_WIDTH) })
    }
    setOpen((current) => !current)
  }
  const agentId =
    chosenAgentId ??
    (agents.some((agent) => agent.id === defaultAgentId) ? defaultAgentId : (agents[0]?.id ?? ""))
  const places: Array<{ value: BuildPlace; label: string }> = [
    { value: "main", label: t("Main checkout") },
    { value: "worktree", label: t("New git worktree") },
  ]
  return (
    <div ref={rootRef} className="relative">
      <Button
        size="sm"
        className="h-8 gap-1.5"
        aria-label={t("Build")}
        data-feature-help={t(
          "Start an agent on this task in the main checkout or a new git worktree. The task is marked WIP and assigned to the agent.",
        )}
        aria-expanded={open}
        disabled={busy || agents.length === 0}
        onClick={toggle}
      >
        <Hammer className="size-4" />
        {t("Build")}
        <ChevronDown className="size-3.5" />
      </Button>
      {open && menuPlace
        ? createPortal(
            <div
              ref={menuRef}
              style={{ top: menuPlace.top, left: menuPlace.left, width: BUILD_MENU_WIDTH }}
              className="fixed z-[60] flex flex-col gap-3 rounded-md border border-border bg-popover p-3 shadow-lg"
            >
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium">{t("Agent")}</span>
                <select
                  aria-label={t("Build agent")}
                  value={agentId}
                  onChange={(event) => setAgentId(event.target.value)}
                  className={SELECT}
                >
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.label}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset className="flex flex-col gap-1.5 text-xs">
                <legend className="mb-1.5 font-medium">{t("Where the agent works")}</legend>
                {places.map((choice) => (
                  <label key={choice.value} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="todo-build-place"
                      aria-label={choice.label}
                      checked={place === choice.value}
                      onChange={() => setPlace(choice.value)}
                    />
                    {choice.label}
                  </label>
                ))}
              </fieldset>
              <Button
                size="sm"
                disabled={busy || !agentId}
                onClick={() =>
                  void onBuild(agentId, place)
                    .then(() => setOpen(false))
                    .catch(report)
                }
              >
                {t("Start")}
              </Button>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}

/** Width of the Build menu in px (w-72). */
const BUILD_MENU_WIDTH = 288
