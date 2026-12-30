import { fuzzyMatch } from "@pi-lab/shared/search/fuzzy"
import { Button, cn, Input } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useBlocker } from "@tanstack/react-router"
import { FileText, Loader2, Plus, Presentation, RefreshCw, Search } from "lucide-react"
import { type RefObject, useEffect, useRef, useState } from "react"
import { EdgeResizeHandle } from "../../../../../components/EdgeResizeHandle"
import { useTranslate } from "../../../../../i18n/language"
import {
  ANALYSIS_FILES_DEFAULT_WIDTH,
  ANALYSIS_FILES_MAX_WIDTH,
  ANALYSIS_FILES_MIN_WIDTH,
  useCurrentProject,
  useNumberPref,
} from "../../../../../preferences/preferences"
import { useTRPC, useTRPCClient } from "../../../../../trpc/react"
import type { ProjectListItem } from "../../../../../trpc/types"
import { useReportViewProject } from "../../../components/StatusBar/viewProjectStore"
import { ProjectPdf } from "../ProjectPdf"
import { ProjectPicker } from "../ProjectPicker"
import { ScienceTabShell } from "../ScienceTabShell"

const folderButton =
  "rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent disabled:opacity-50"
const panel =
  "ux-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-panel-border"

/** The local project picker and its slides. Changing projects releases the old deck. */
export function ScienceSlides() {
  const t = useTranslate()
  const trpc = useTRPC()
  const projects = useQuery(trpc.projects.list.queryOptions())
  const [current, choose] = useCurrentProject()
  const project = projects.data?.find((item) => item.id === current) ?? projects.data?.[0]
  useReportViewProject(project?.id ?? null)

  return (
    <ScienceTabShell title={t("Slides")} layout="cards" testId="science-slides">
      {project && projects.data ? (
        <ProjectSlides
          key={project.id}
          project={project}
          projects={projects.data}
          choose={choose}
        />
      ) : (
        <p className="m-auto text-muted-foreground text-sm">
          {projects.error?.message ?? (projects.isPending ? t("Loading…") : t("No projects yet."))}
        </p>
      )}
    </ScienceTabShell>
  )
}

/** The embedded editor owns both Apply and Discard. Stop route changes while either is needed. */
function UnsavedChanges() {
  const t = useTranslate()
  useBlocker({ shouldBlockFn: () => true })
  return (
    <p role="alert" className="rounded-md bg-accent p-2 text-accent-foreground">
      {t("Apply or discard your changes before leaving this deck.")}
    </p>
  )
}

/** Keep the selection and creation form local to a single project. */
function ProjectSlides({
  project,
  projects,
  choose,
}: {
  project: ProjectListItem
  projects: ProjectListItem[]
  choose: (projectId: string) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const client = useQueryClient()
  const projectId = project.id
  const slides = trpc.science.slides
  const listing = useQuery(slides.listFiles.queryOptions({ projectId }))
  const refresh = () =>
    client.invalidateQueries({ queryKey: slides.listFiles.queryKey({ projectId }) })
  const frame = useRef<HTMLIFrameElement>(null)
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const editor = frame.current
      if (
        !editor ||
        event.source !== editor.contentWindow ||
        event.origin !== new URL(editor.src).origin
      )
        return
      if (event.data?.type === "slides-dirty" && typeof event.data.dirty === "boolean") {
        setDirty(event.data.dirty)
      }
    }
    window.addEventListener("message", receive)
    return () => window.removeEventListener("message", receive)
  }, [])
  const [query, setQuery] = useState("")
  const [path, select] = useState<string | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [initialWidth, persist] = useNumberPref(
    "pi-lab.slides.filesWidth",
    ANALYSIS_FILES_DEFAULT_WIDTH,
  )
  const [width, resize] = useState(initialWidth)
  const folder = useMutation(
    slides.setSlidesFolder.mutationOptions({
      onSuccess: () => {
        select(null)
        setQuery("")
        return refresh()
      },
    }),
  )
  const pick = useMutation(
    trpc.system.pickDirectory.mutationOptions({
      onSuccess: (dir) => {
        if (dir) folder.mutate({ projectId, dir })
      },
    }),
  )
  const create = useMutation(
    slides.createDeck.mutationOptions({
      onSuccess: async ({ relPath }) => {
        await refresh()
        setName(null)
        setQuery("")
        select(relPath)
      },
    }),
  )
  const changing = pick.isPending || folder.isPending || create.isPending
  const busy = changing || dirty
  const files = listing.data?.files ?? []
  const active =
    dirty && path ? { relPath: path, kind: "deck" } : files.find((file) => file.relPath === path)
  const visible = files.filter((file) => fuzzyMatch(query.trim(), file.relPath) !== null)
  const error = listing.error ?? pick.error ?? folder.error
  const skipped = listing.data?.skipped ?? []

  return (
    <div className="flex min-h-0 flex-1 gap-3 text-xs">
      <div className="relative flex min-h-0 shrink-0" style={{ width, maxWidth: "40%" }}>
        <EdgeResizeHandle
          side="right"
          width={width}
          min={ANALYSIS_FILES_MIN_WIDTH}
          max={ANALYSIS_FILES_MAX_WIDTH}
          onResize={resize}
          onResizeEnd={persist}
          testId="slides-files-edge-drag"
        />
        <div className={cn(panel, "flex-1")}>
          <div className="flex shrink-0 flex-col gap-2 border-border border-b px-4 py-2">
            {dirty && <UnsavedChanges />}
            <fieldset className="min-w-0" disabled={busy}>
              <ProjectPicker
                testId="slides-project-select"
                label={t("Slides project")}
                help={null}
                value={projectId}
                projects={projects}
                allLabel={null}
                onChange={(id) => {
                  if (!busy) choose(id)
                }}
              />
            </fieldset>
            <div className="flex flex-col gap-1">
              <span className="font-medium text-[10px] text-muted-foreground uppercase tracking-wider">
                {t("Slides folder")}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className="min-w-0 flex-1 truncate font-mono"
                  title={listing.data?.slidesFolder}
                >
                  {listing.data && `${listing.data.slidesFolder}/`}
                </span>
                <button
                  className={folderButton}
                  type="button"
                  disabled={busy || name !== null}
                  onClick={() => {
                    folder.reset()
                    pick.mutate({ defaultPath: project.repoPath })
                  }}
                >
                  {t("Change…")}
                </button>
                {listing.data?.overridden && (
                  <button
                    type="button"
                    className={folderButton}
                    disabled={busy || name !== null}
                    onClick={() => {
                      pick.reset()
                      folder.mutate({ projectId, dir: null })
                    }}
                  >
                    {t("Reset to default")}
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <Search
                  aria-hidden
                  className="-translate-y-1/2 absolute top-1/2 left-2.5 size-3.5 text-muted-foreground"
                />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("Search slides")}
                  aria-label={t("Search slides")}
                  className="h-7 pl-7 text-xs md:text-xs"
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label={t("Refresh")}
                title={t("Refresh")}
                onClick={() => void refresh()}
                disabled={listing.isFetching || busy}
              >
                <RefreshCw
                  aria-hidden
                  className={cn("size-3.5", listing.isFetching && "animate-spin")}
                />
              </Button>
            </div>
            {name === null ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || !listing.data}
                onClick={() => setName("")}
              >
                <Plus aria-hidden className="size-3.5" />
                {t("New deck")}
              </Button>
            ) : (
              <form
                className="flex flex-col gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (name.trim() && !busy) create.mutate({ projectId, name: name.trim() })
                }}
              >
                <Input
                  autoFocus
                  aria-label={t("Deck name")}
                  placeholder={t("Deck name")}
                  value={name}
                  disabled={busy}
                  className="h-7 text-xs md:text-xs"
                  onChange={(event) => setName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setName(null)
                      create.reset()
                    }
                  }}
                />
                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setName(null)
                      create.reset()
                    }}
                  >
                    {t("Cancel")}
                  </Button>
                  <Button type="submit" size="sm" disabled={busy || !name.trim()}>
                    {t("Create")}
                  </Button>
                </div>
                {create.error && (
                  <p className="break-words text-destructive" role="alert">
                    {create.error.message}
                  </p>
                )}
              </form>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {error && (
              <p role="alert" className="break-words p-2 text-destructive">
                {error.message}
              </p>
            )}
            {skipped.length > 0 && (
              <p role="status" title={skipped.join("\n")} className="p-2 text-muted-foreground">
                {t("{count} paths could not be read").replace("{count}", String(skipped.length))}
              </p>
            )}
            {visible.map((file) => {
              const Icon = file.kind === "deck" ? Presentation : FileText
              return (
                <button
                  type="button"
                  key={file.relPath}
                  data-testid="slides-file"
                  title={file.relPath}
                  aria-pressed={path === file.relPath}
                  disabled={busy}
                  onClick={() => select(file.relPath)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent",
                    path === file.relPath && "bg-accent text-accent-foreground",
                  )}
                >
                  <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-medium">{file.name}</span>
                    <span className="truncate font-mono text-[10px] text-muted-foreground">
                      {file.relPath}
                    </span>
                  </span>
                </button>
              )
            })}
            {listing.data && !visible.length && (
              <p className="p-2 text-muted-foreground">
                {files.length ? t("No files match the current filter.") : t("No files")}
              </p>
            )}
          </div>
        </div>
      </div>
      <div className={cn(panel, "flex-1")} inert={changing}>
        {active ? (
          <SlideView
            projectId={projectId}
            dirty={dirty}
            frame={frame}
            key={active.relPath}
            relPath={active.relPath}
            pdf={active.kind === "pdf"}
          />
        ) : (
          <div className="m-auto flex flex-col items-center gap-3 p-6 text-center text-muted-foreground">
            <Presentation aria-hidden className="size-8" />
            {t("Select a deck or PDF, or create a new deck.")}
          </div>
        )}
      </div>
    </div>
  )
}

type SlideSource = {
  projectId: string
  relPath: string
  frame: RefObject<HTMLIFrameElement | null>
  dirty: boolean
}

/** PDFs share Analysis's viewer. The editor lives in the deck itself. */
function SlideView({ projectId, relPath, pdf, frame, dirty }: SlideSource & { pdf: boolean }) {
  const t = useTranslate()
  const [attempt, retry] = useState(0)
  const [status, setStatus] = useState("")
  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 border-border border-b px-4 py-2 text-muted-foreground">
        <span className="min-w-0 truncate font-mono">{relPath}</span>
        <span className="shrink-0">{pdf ? status : t("Press E to show or hide the editor.")}</span>
      </div>
      {pdf ? (
        <ProjectPdf projectId={projectId} relPath={relPath} onMessage={setStatus} />
      ) : (
        <DeckPreview
          dirty={dirty}
          frame={frame}
          key={attempt}
          onRetry={() => retry(attempt + 1)}
          projectId={projectId}
          relPath={relPath}
        />
      )}
    </>
  )
}

/** A subscription owns both local servers for the lifetime of the selected deck. */
function DeckPreview({
  projectId,
  relPath,
  onRetry,
  frame,
  dirty,
}: SlideSource & { onRetry: () => void }) {
  const t = useTranslate()
  const client = useTRPCClient()
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const stream = client.science.slides.preview.subscribe(
      { projectId, relPath },
      {
        onData: ({ url }) => setUrl(url),
        onError: (error) => setError(error.message),
      },
    )
    return () => stream.unsubscribe()
  }, [client, projectId, relPath])
  if (!url && !error)
    return (
      <p role="status" className="m-auto flex items-center gap-2 text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t("Rendering slides…")}
      </p>
    )
  // Keep the editable source available for copying or discarding if a server stops.
  return (
    <>
      {error && (
        <div className="m-auto max-h-[35%] overflow-auto p-4 text-center">
          <p className="mb-3 whitespace-pre-wrap break-words text-destructive" role="alert">
            {error}
          </p>
          <Button size="sm" variant="outline" disabled={dirty} onClick={onRetry}>
            {t("Retry")}
          </Button>
        </div>
      )}
      {url && (!error || dirty) && (
        <iframe
          ref={frame}
          title={t("Slides preview")}
          src={url}
          allowFullScreen
          sandbox="allow-scripts allow-same-origin allow-downloads allow-modals allow-popups"
          onLoad={(event) => event.currentTarget.focus()}
          className="min-h-0 w-full flex-1 border-0"
        />
      )}
    </>
  )
}
