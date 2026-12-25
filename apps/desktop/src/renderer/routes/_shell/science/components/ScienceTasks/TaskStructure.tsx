import { fuzzyMatch } from "@pi-lab/shared/search/fuzzy"
import { Button, cn, Input } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { ChevronLeft, File, FileText, Folder, ImageIcon, Link2, Paperclip } from "lucide-react"
import { useRef, useState } from "react"
import type { LibraryCollection, LibraryPaper } from "../../../../../../main/trpc/science/library"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../trpc/react"
import type { TaskRecord } from "./TasksWorkspace"
import {
  findArtifacts,
  type LibraryStatusInfo,
  type LinkedTask,
  libraryItemTarget,
  resourceArtifact,
  type TaskArtifact,
  taskLinks,
} from "./taskMeta"

/**
 * The task's resources (its `#resource/` tags and "Resources:" list) as chips,
 * and "Add document or link": a web link or a path typed in, a Zotero or
 * folder library item picked after typing `@`, or a file copied into the
 * project's attachments folder. The resource style is the Settings > Tasks one
 * (the server reads it).
 */
export function Resources({
  task,
  report,
  onAdd,
  onAttachFile,
}: {
  task: TaskRecord
  report: (cause: unknown) => void
  /** Add a link or path to the task's resources. */
  onAdd: (target: string, label: string) => Promise<void>
  /** Pick a file, copy it into the attachments folder and add it to the resources. */
  onAttachFile: () => Promise<void>
}) {
  const t = useTranslate()
  return (
    <section aria-label={t("Resources")} className="mt-6 flex flex-col gap-2">
      <h2 className="font-medium text-muted-foreground text-xs">{t("Resources")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        {task.resources.map((resource) => (
          <ArtifactChip
            key={resource.target}
            testId="todo-resource"
            projectId={task.projectId}
            artifact={resourceArtifact(resource, task.relPath)}
          />
        ))}
        <AddResource report={report} onAdd={onAdd} onAttachFile={onAttachFile} />
      </div>
    </section>
  )
}

/** Links and file paths written in the details that are not resources of the task. */
export function Artifacts({ task }: { task: TaskRecord }) {
  const t = useTranslate()
  const resources = new Set(task.resources.map((resource) => resource.target))
  const artifacts = findArtifacts(task.details, task.relPath).filter(
    (artifact) => !resources.has(artifact.target),
  )
  if (artifacts.length === 0) return null
  return (
    <section aria-label={t("Artifacts")} className="mt-6 flex flex-col gap-2">
      <h2 className="font-medium text-muted-foreground text-xs">{t("Artifacts")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        {artifacts.map((artifact) => (
          <ArtifactChip
            key={artifact.target}
            testId="todo-artifact"
            projectId={task.projectId}
            artifact={artifact}
          />
        ))}
      </div>
    </section>
  )
}

function ArtifactChip({
  testId,
  projectId,
  artifact,
}: {
  testId: string
  projectId: string
  artifact: TaskArtifact
}) {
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
      data-testid={testId}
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
      data-testid={testId}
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

function AddResource({
  report,
  onAdd,
  onAttachFile,
}: {
  report: (cause: unknown) => void
  onAdd: (target: string, label: string) => Promise<void>
  onAttachFile: () => Promise<void>
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState("")
  // The first library item the `@` search shows, which Enter adds.
  const firstPick = useRef<{ target: string; label: string } | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [rootRef], () => setOpen(false))
  const searching = text.trimStart().startsWith("@")
  const add = (target: string, label: string) =>
    void onAdd(target, label)
      .then(() => {
        setText("")
        setOpen(false)
      })
      .catch(report)
  return (
    <div ref={rootRef} className="relative">
      <Button
        variant="outline"
        size="sm"
        className="h-9 gap-1.5"
        data-feature-help={t(
          "Add a web link, a document or a file path to the task's resources. Type @ to pick an item of your library (Zotero or a folder). Choose file copies a file into the project's attachments folder.",
        )}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Paperclip className="size-4" />
        {t("Add document or link")}
      </Button>
      {open ? (
        <div className="absolute top-full left-0 z-30 mt-1 flex w-[min(24rem,calc(100cqw-3rem))] flex-col gap-2 rounded-md border border-border bg-popover p-3 shadow-lg">
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (searching) {
                if (firstPick.current) add(firstPick.current.target, firstPick.current.label)
                return
              }
              const value = text.trim()
              if (value) add(value, value)
            }}
          >
            <Input
              aria-label={t("Link or path")}
              placeholder={t("https://…, a file path, or @ for the library")}
              value={text}
              onChange={(event) => setText(event.target.value)}
              className="h-8"
              autoFocus
            />
            <Button type="submit" size="sm" className="h-8" disabled={!text.trim() || searching}>
              {t("Add")}
            </Button>
          </form>
          {searching ? (
            <LibraryPicker
              search={librarySearch(text)}
              onPick={add}
              onFirst={(pick) => {
                firstPick.current = pick
              }}
            />
          ) : (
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
          )}
        </div>
      ) : null}
    </div>
  )
}

/** The search text after `@`; a leading "library" or "zotero" only names the library. */
function librarySearch(text: string): string {
  return text
    .trim()
    .replace(/^@/, "")
    .replace(/^(library|zotero)\b/i, "")
    .trim()
}

/**
 * The connected library's tree (collections, then items) with fuzzy search over
 * the shown level. At the top it searches the library's items too: the newest
 * ones and, for Zotero, those Zotero's quick search finds for the text.
 * Clicking a collection opens it; clicking an item adds it.
 */
function LibraryPicker({
  search,
  onPick,
  onFirst,
}: {
  search: string
  onPick: (target: string, label: string) => void
  /** Told the first item shown, or null, so Enter can add it. */
  onFirst: (pick: { target: string; label: string } | null) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const [trail, setTrail] = useState<LibraryCollection[]>([])
  const current = trail.at(-1) ?? null
  const status = useQuery(trpc.science.library.getStatus.queryOptions())
  const connected = status.data?.connected === true
  const collections = useQuery({
    ...trpc.science.library.listCollections.queryOptions(current ? { parentKey: current.key } : {}),
    enabled: connected,
    staleTime: 30_000,
  })
  const items = useQuery({
    ...trpc.science.library.listItems.queryOptions(
      current ? { collectionKey: current.key } : { limit: 100 },
    ),
    enabled: connected,
    staleTime: 30_000,
  })
  const searchZotero = connected && status.data?.kind === "zotero" && !current && search !== ""
  const found = useQuery({
    ...trpc.science.library.listItems.queryOptions({ query: search, limit: 100 }),
    enabled: searchZotero,
    staleTime: 30_000,
  })
  if (status.isError) return <PickerNote error text={status.error.message} />
  if (!status.data) return <PickerNote error={false} text={t("Loading…")} />
  if (!connected) {
    onFirst(null)
    return (
      <PickerNote
        error={false}
        text={t("No library is connected. Connect Zotero or a folder in Library.")}
      />
    )
  }
  const failure = [collections.data, items.data, searchZotero ? found.data : undefined].find(
    (result) => result && !result.ok,
  )
  const shownCollections = ranked(
    collections.data?.ok ? collections.data.collections : [],
    (collection) => collection.name,
    search,
  )
  const papers = new Map<string, LibraryPaper>()
  for (const paper of [
    ...(items.data?.ok ? items.data.items : []),
    ...(searchZotero && found.data?.ok ? found.data.items : []),
  ]) {
    if (!papers.has(paper.id)) papers.set(paper.id, paper)
  }
  const shownPapers = ranked(
    [...papers.values()],
    (paper) => [paper.title, ...paper.authors, paper.year ?? ""].join(" "),
    search,
  )
  const pick = (paper: LibraryPaper) => ({
    target: libraryItemTarget(status.data as LibraryStatusInfo, paper.id),
    label: paper.title,
  })
  onFirst(shownPapers[0] ? pick(shownPapers[0]) : null)
  return (
    <div data-testid="library-picker" className="flex max-h-72 flex-col gap-1 overflow-auto">
      <div className="flex items-center gap-1 text-muted-foreground text-xs">
        {current ? (
          <button
            type="button"
            aria-label={t("Back")}
            onClick={() => setTrail((path) => path.slice(0, -1))}
            className="rounded p-0.5 hover:bg-accent"
          >
            <ChevronLeft className="size-3.5" />
          </button>
        ) : null}
        <span className="truncate">
          {[t("Library"), ...trail.map((collection) => collection.name)].join(" › ")}
        </span>
      </div>
      {failure && !failure.ok ? (
        <PickerNote error text={failure.message ?? t("The library could not be read.")} />
      ) : null}
      {shownCollections.map((collection) => (
        <button
          key={collection.key}
          type="button"
          onClick={() => setTrail((path) => [...path, collection])}
          className="flex items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent"
        >
          <Folder className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{collection.name}</span>
        </button>
      ))}
      {shownPapers.map((paper) => (
        <button
          key={paper.id}
          type="button"
          onClick={() => {
            const chosen = pick(paper)
            onPick(chosen.target, chosen.label)
          }}
          className="flex items-start gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent"
        >
          <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{paper.title}</span>
            {paper.authors.length > 0 || paper.year ? (
              <span className="truncate text-muted-foreground text-xs">
                {[paper.authors.join(", "), paper.year].filter(Boolean).join(" · ")}
              </span>
            ) : null}
          </span>
        </button>
      ))}
      {!failure && shownCollections.length === 0 && shownPapers.length === 0 ? (
        <PickerNote
          error={false}
          text={collections.isFetching || items.isFetching ? t("Loading…") : t("Nothing found")}
        />
      ) : null}
    </div>
  )
}

function PickerNote({ text, error }: { text: string; error: boolean }) {
  if (error) return <WindowNotice role="alert" testId="library-picker-note" message={text} />
  return (
    <p data-testid="library-picker-note" className="px-1 text-xs text-muted-foreground">
      {text}
    </p>
  )
}

/** The entries matching `search` (fuzzy), best first; all of them when there is no search. */
function ranked<T>(list: T[], label: (entry: T) => string, search: string): T[] {
  if (!search) return list
  return list
    .map((entry) => ({ entry, match: fuzzyMatch(search, label(entry)) }))
    .filter((entry) => entry.match !== null)
    .sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0))
    .map((entry) => entry.entry)
}

/**
 * The tasks this task blocks, is blocked by and is related to, with their
 * titles. Clicking one shows it in the view; an id no task of the TODO file
 * has is shown as not found. Nothing shows for a task without links.
 */
export function LinkedTasks({
  task,
  tasks,
  onOpen,
}: {
  task: TaskRecord
  tasks: TaskRecord[]
  onOpen: (task: TaskRecord) => void
}) {
  const t = useTranslate()
  const links = taskLinks(task, tasks)
  const groups = [
    { id: "blocks", label: t("Blocks"), links: links.blocks },
    { id: "blocked-by", label: t("Blocked by"), links: links.blockedBy },
    { id: "related", label: t("Related"), links: links.related },
  ].filter((group) => group.links.length > 0)
  if (groups.length === 0) return null
  return (
    <section aria-label={t("Linked tasks")} className="mt-6 flex flex-col gap-2">
      <h2 className="font-medium text-muted-foreground text-xs">{t("Linked tasks")}</h2>
      {groups.map((group) => (
        <div key={group.id} data-testid={`todo-links-${group.id}`} className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">{group.label}</span>
          {group.links.map((link) => (
            <LinkRow key={link.id} link={link} onOpen={onOpen} />
          ))}
        </div>
      ))}
    </section>
  )
}

function LinkRow({ link, onOpen }: { link: LinkedTask; onOpen: (task: TaskRecord) => void }) {
  const t = useTranslate()
  const linked = link.task
  if (!linked) {
    return (
      <span className="px-2 text-sm">
        <span className="font-mono text-xs">{link.id}</span>{" "}
        <span className="text-amber-600 text-xs dark:text-amber-400">{t("not found")}</span>
      </span>
    )
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(linked)}
      className="flex items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent"
    >
      <span
        className={cn("truncate", linked.status === "done" && "text-muted-foreground line-through")}
      >
        {linked.title}
      </span>
    </button>
  )
}
