import { DATA_FILE_KIND_LABELS, type DataFileKind } from "@pi-lab/shared/analysis/file-kind"
import type { NotebookCell, NotebookOutput } from "@pi-lab/shared/analysis/ipynb"
import { splitFrontMatter } from "@pi-lab/shared/markdown/front-matter"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { Bot, FileText, TerminalSquare } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import type { DataFilePreview } from "../../../../../../../../main/trpc/science/analysis"
import { AddPaneMenu } from "../../../../../../../components/AddPaneMenu"
import {
  type DocumentRenderResult,
  documentToolForFile,
  RenderControl,
  RenderedDocument,
} from "../../../../../../../components/DocumentRender/DocumentRender"
import { useInterfaceLanguage, useTranslate } from "../../../../../../../i18n/language"
import { useMachinePageUrl } from "../../../../../../../machines/useMachinePageUrl"
import { WindowNotice } from "../../../../../../../notifications/WindowNotice"
import { useTRPC, useTRPCClient } from "../../../../../../../trpc/react"
import { useServerCapability } from "../../../../../../../trpc/serverCapabilities"
import { Markdown } from "../../../../../projects/components/RightSidebar/components/Markdown"
import { ProjectPdf } from "../../../ProjectPdf"
import { ArrayGrid } from "../ArrayGrid"
import { MetricChart } from "../MetricChart"
import { TableChart } from "../TableChart"

/** Per file: whether Load was pressed and the chosen dataset, for this app session (`sessionStorage`). */
const PREVIEW_CHOICES = {
  key: (relPath: string): string => `pi-lab.analysis.previewChoice.${relPath}`,
  get(relPath: string): { load: boolean; dataset: string | null } | undefined {
    const raw = window.sessionStorage.getItem(this.key(relPath))
    return raw === null ? undefined : (JSON.parse(raw) as { load: boolean; dataset: string | null })
  },
  set(relPath: string, choice: { load: boolean; dataset: string | null }): void {
    window.sessionStorage.setItem(this.key(relPath), JSON.stringify(choice))
  },
}

/**
 * Preview pane for a single selected data file (P8c). Fetches
 * `science.analysis.preview` and dispatches on the returned payload's `type`:
 * a sampled CSV/TSV table, a line chart (metric logs / 1-D NumPy arrays), a
 * NumPy 2-D array grid, an inline image, pretty-printed JSON, a text head
 * (Markdown, Quarto and MyST files render as Markdown with the front matter
 * hidden), a Jupyter notebook's cells, or a metadata card for kinds with no
 * inline renderer. PDFs open in the bundled PDF.js viewer, read through
 * `science.analysis.pdf`. HTML reports and marimo notebooks open in their interactive
 * surface; a marimo notebook is labelled, and shows its Python code when marimo
 * cannot start. The pane owns its own
 * vertical scroll; the fetch is keyed on the project + path so switching
 * files re-fetches cleanly.
 */
export function AnalysisPreview({
  projectId,
  projectPath,
  relPath,
  kind,
  onOpenNotebook,
  onNewPane,
  headerEnd,
}: {
  projectId: string
  /** The project's folder (where Export CSV's save dialog opens); null while unknown. */
  projectPath: string | null
  relPath: string
  kind: DataFileKind
  /** Open this Jupyter or marimo notebook in a notebook tab on its own server. */
  onOpenNotebook: (relPath: string) => void
  /** Open a new pane in the Sessions panel (the + menu, agent, terminal and document buttons). */
  onNewPane: (create: NewPaneKind) => void
  /** Shown at the right end of the header row (the collapsed right panel's expand button). */
  headerEnd: ReactNode
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const interactive = kind === "report" || kind === "marimo"
  const pdf = kind === "pdf"
  const media = kind === "video" || kind === "animation"
  const [pdfStatus, setPdfStatus] = useState("")
  // The Load click and the chosen dataset (HDF5, SQLite table, .npz array) belong to the
  // file they were made on, and are kept per file while the app runs.
  const [choice, setChoiceState] = useState<{
    relPath: string
    load: boolean
    dataset: string | null
  }>(() => ({ relPath, load: false, dataset: null, ...PREVIEW_CHOICES.get(relPath) }))
  const setChoice = (next: { relPath: string; load: boolean; dataset: string | null }): void => {
    PREVIEW_CHOICES.set(next.relPath, { load: next.load, dataset: next.dataset })
    setChoiceState(next)
  }
  // Another file shows with the choices last made on it.
  if (choice.relPath !== relPath) {
    setChoiceState({ relPath, load: false, dataset: null, ...PREVIEW_CHOICES.get(relPath) })
  }
  const load = choice.relPath === relPath && choice.load
  const dataset = choice.relPath === relPath ? choice.dataset : null
  const preview = useQuery({
    ...trpc.science.analysis.preview.queryOptions({ projectId, relPath, load, dataset }),
    enabled: !interactive && !pdf && !media,
    staleTime: 30_000,
  })
  // A load that fails (out of memory or time) falls back to what can be read without it.
  const loadFailed = load && preview.isError
  const fallback = useQuery({
    ...trpc.science.analysis.preview.queryOptions({ projectId, relPath, load: false, dataset }),
    enabled: loadFailed,
    staleTime: 30_000,
  })
  const renderTool = documentToolForFile(
    relPath,
    preview.data?.type === "text" ? preview.data.text : null,
  )
  // The last render of this file; a render of another file is not shown.
  const [rendered, setRendered] = useState<{
    relPath: string
    result: DocumentRenderResult
    at: number
  } | null>(null)
  const shownRender = rendered?.relPath === relPath ? rendered.result : null

  return (
    <div data-deselect-area className="flex h-full min-h-0 flex-col">
      <div
        data-deselect-area
        className="@container/controls relative flex shrink-0 flex-wrap items-center gap-2 border-border border-b px-4 py-2"
      >
        <span
          data-testid="analysis-preview-path"
          className="min-w-0 max-w-[33%] truncate font-mono text-foreground/50 text-xs"
          title={relPath}
        >
          {relPath}
        </span>
        <span className="flex-1" />
        {pdf && pdfStatus !== "" ? (
          <span
            data-testid="analysis-pdf-status"
            className="shrink-0 text-muted-foreground text-xs"
          >
            {pdfStatus}
          </span>
        ) : null}
        {kind === "marimo" ? (
          <span
            data-testid="analysis-preview-label"
            className="shrink-0 rounded-md border border-border px-1.5 py-0.5 text-muted-foreground text-xs"
          >
            {t("marimo notebook")}
          </span>
        ) : null}
        {kind === "notebook" || kind === "marimo" ? (
          <button
            type="button"
            data-testid="analysis-open-notebook"
            title={t("Run this notebook on its own server in a tab")}
            onClick={() => onOpenNotebook(relPath)}
            className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs"
          >
            {t("Open notebook")}
          </button>
        ) : null}
        {renderTool ? (
          <RenderControl
            projectId={projectId}
            relPath={relPath}
            tool={renderTool}
            onRendered={(result) => setRendered({ relPath, result, at: Date.now() })}
          />
        ) : null}
        <NewPaneButtons onNewPane={onNewPane} />
        {headerEnd ? <div className="-my-1 -me-2 flex shrink-0">{headerEnd}</div> : null}
      </div>
      <div
        data-testid="analysis-preview"
        data-deselect-area
        className={`min-h-0 flex-1 ${interactive || shownRender || pdf || media ? "flex flex-col overflow-hidden" : "overflow-auto p-4"}`}
      >
        {pdf ? (
          <ProjectPdf projectId={projectId} relPath={relPath} onMessage={setPdfStatus} />
        ) : media ? (
          <MediaPreview
            key={relPath}
            projectId={projectId}
            relPath={relPath}
            kind={kind === "video" ? "video" : "animation"}
          />
        ) : shownRender ? (
          <RenderedDocument
            projectId={projectId}
            result={shownRender}
            onClose={() => setRendered(null)}
          >
            {shownRender.outputRelPath ? (
              <InteractivePreview
                key={rendered?.at}
                projectId={projectId}
                relPath={shownRender.outputRelPath}
                kind="report"
                version={null}
              />
            ) : null}
          </RenderedDocument>
        ) : interactive ? (
          <InteractivePreview
            projectId={projectId}
            relPath={relPath}
            kind={kind === "marimo" ? "marimo" : "report"}
            version={null}
          />
        ) : preview.isLoading ? (
          <p className="text-muted-foreground text-sm">{t("Loading preview…")}</p>
        ) : loadFailed ? (
          <div className="flex flex-col gap-3">
            <WindowNotice
              role="alert"
              testId="analysis-preview-load-failed"
              message={`${t("Loading the whole file failed:")} ${preview.error?.message ?? ""}`}
            />
            <p className="text-muted-foreground text-xs">
              {t("Showing what can be read without loading it.")}
            </p>
            {fallback.data ? (
              <PreviewBody
                preview={fallback.data}
                kind={kind}
                projectId={projectId}
                projectPath={projectPath}
                relPath={relPath}
                dataset={dataset}
                onLoad={() => void preview.refetch()}
                onDataset={(next) => setChoice({ relPath, load: false, dataset: next })}
              />
            ) : fallback.isError ? (
              <WindowNotice
                role="alert"
                message={fallback.error.message}
                testId="analysis-preview-fallback-error"
                persistent
              />
            ) : null}
          </div>
        ) : preview.isError ? (
          <WindowNotice
            role="alert"
            message={preview.error?.message ?? t("Failed to load preview.")}
            testId="analysis-preview-error"
            persistent
          />
        ) : preview.data ? (
          <PreviewBody
            preview={preview.data}
            kind={kind}
            projectId={projectId}
            projectPath={projectPath}
            relPath={relPath}
            dataset={dataset}
            onLoad={() => setChoice({ relPath, load: true, dataset })}
            onDataset={(next) => setChoice({ relPath, load, dataset: next })}
          />
        ) : null}
      </div>
    </div>
  )
}

/**
 * A project video (muted, looping, with controls) or gif (an animated image),
 * streamed from a `pi-lab-media://` grant (`science.analysis.openMedia`) so a
 * large file is never read whole. The grant is revoked when the preview closes.
 */
function MediaPreview({
  projectId,
  relPath,
  kind,
}: {
  projectId: string
  relPath: string
  kind: "video" | "animation"
}) {
  const t = useTranslate()
  const client = useTRPCClient()
  const [serverUrl, setUrl] = useState<string | null>(null)
  const [mediaError, setError] = useState<string | null>(null)
  // A grant of another machine's server names that machine (shared/machineUrls.ts).
  const page = useMachinePageUrl(serverUrl)
  const url = page.url
  const error = mediaError ?? page.error
  useEffect(() => {
    let live = true
    let granted: string | null = null
    client.science.analysis.openMedia
      .mutate({ projectId, relPath })
      .then((result) => {
        granted = result.url
        if (live) setUrl(result.url)
        else
          void client.science.analysis.closeMedia.mutate({ url: result.url }).catch(console.error)
      })
      .catch((cause: unknown) => {
        if (live) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      live = false
      if (granted !== null)
        void client.science.analysis.closeMedia.mutate({ url: granted }).catch(console.error)
    }
  }, [client, projectId, relPath])
  if (error !== null) {
    return <WindowNotice role="alert" message={error} testId="analysis-preview-error" persistent />
  }
  if (url === null)
    return <p className="p-4 text-muted-foreground text-sm">{t("Loading preview…")}</p>
  return (
    <div
      data-deselect-area
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-auto p-4"
    >
      {kind === "video" ? (
        <video
          data-testid="analysis-preview-video"
          src={url}
          muted
          loop
          controls
          autoPlay
          playsInline
          onError={() =>
            setError(t("This video cannot be played here (format or codec not supported)."))
          }
          className="max-h-full max-w-full"
        />
      ) : (
        <img
          data-testid="analysis-preview-animation"
          src={url}
          alt={relPath}
          className="max-h-full max-w-full object-contain"
        />
      )}
    </div>
  )
}

type InteractiveStatus = "starting" | "running" | "stopping" | "stopped" | "error"

export function InteractivePreview({
  projectId,
  relPath,
  kind,
  version,
}: {
  projectId: string
  relPath: string
  kind: "report" | "marimo"
  /** The page loads again when this changes; null for a page that is loaded once. */
  version: string | null
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const ownerId = useRef(`analysis-${crypto.randomUUID()}`)
  const [status, setStatus] = useState<InteractiveStatus>("starting")
  const [serverUrl, setUrl] = useState<string | null>(null)
  // A report or marimo page of another machine's server goes through that machine.
  const page = useMachinePageUrl(serverUrl)
  const url = page.url
  const [runtime, setRuntime] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const leaseId = useRef<string | null>(null)
  const open = useMutation(trpc.science.analysis.openInteractive.mutationOptions())
  const close = useMutation(trpc.science.analysis.closeInteractive.mutationOptions())

  useEffect(() => {
    let current = true
    const effectLeaseId = crypto.randomUUID()
    leaseId.current = effectLeaseId
    if (attempt > 0) open.reset()
    setStatus("starting")
    setUrl(null)
    setRuntime(null)
    setError(null)
    void open
      .mutateAsync({ ownerId: ownerId.current, leaseId: effectLeaseId, projectId, relPath })
      .then(
        (result) => {
          if (!current) return
          setUrl(result.url)
          setRuntime(result.runtime ?? null)
          setStatus("running")
        },
        (reason: Error) => {
          if (!current) return
          setError(
            reason.message ||
              `${t("Failed to start")} ${kind === "marimo" ? "marimo" : t("report")}`,
          )
          setStatus("error")
        },
      )
    return () => {
      current = false
      void close
        .mutateAsync({ ownerId: ownerId.current, leaseId: effectLeaseId })
        .catch((reason) => console.error("Failed to close interactive Analysis preview", reason))
    }
  }, [attempt, close.mutateAsync, kind, open.mutateAsync, open.reset, projectId, relPath, t])

  const stop = async () => {
    const currentLeaseId = leaseId.current
    if (!currentLeaseId) return
    setStatus("stopping")
    setUrl(null)
    try {
      await close.mutateAsync({ ownerId: ownerId.current, leaseId: currentLeaseId })
      setStatus("stopped")
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("Failed to stop marimo"))
      setStatus("error")
    }
  }

  if (status === "starting") {
    return (
      <InteractiveMessage testId="analysis-interactive-starting">
        {kind === "marimo" ? t("Starting marimo…") : t("Opening interactive report…")}
      </InteractiveMessage>
    )
  }
  if (status === "error") {
    const message = (
      <InteractiveMessage testId="analysis-interactive-retry">
        {error ? (
          <WindowNotice role="alert" testId="analysis-interactive-error" message={error} />
        ) : null}
        <button
          type="button"
          className="rounded-md border border-border px-2 py-1 text-xs"
          onClick={() => setAttempt((value) => value + 1)}
        >
          {t("Retry")}
        </button>
      </InteractiveMessage>
    )
    if (kind !== "marimo") return message
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="shrink-0">{message}</div>
        <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
          <MarimoSource projectId={projectId} relPath={relPath} />
        </div>
      </div>
    )
  }
  if (status === "stopping" || status === "stopped") {
    return (
      <InteractiveMessage testId={`analysis-interactive-${status}`}>
        {status === "stopping" ? t("Stopping marimo…") : t("marimo stopped")}
        {status === "stopped" ? (
          <button
            type="button"
            className="rounded-md border border-border px-2 py-1 text-xs"
            onClick={() => setAttempt((value) => value + 1)}
          >
            {t("Start")}
          </button>
        ) : null}
      </InteractiveMessage>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {kind === "marimo" ? (
        <div className="flex shrink-0 items-center justify-between border-border border-b px-3 py-1.5 text-xs">
          <span data-testid="analysis-marimo-status">
            {t("Running")}
            {runtime ? ` · ${runtime}` : ""}
          </span>
          <button
            type="button"
            className="rounded-md border border-border px-2 py-1"
            onClick={() => void stop()}
          >
            {t("Stop")}
          </button>
        </div>
      ) : null}
      {url && kind === "report" ? <RefusedFilesNotice ownerId={ownerId.current} /> : null}
      {page.error ? (
        <WindowNotice
          role="alert"
          message={page.error}
          testId="analysis-interactive-page-error"
          persistent
        />
      ) : null}
      {url ? (
        <iframe
          key={version}
          data-testid={kind === "marimo" ? "analysis-preview-marimo" : "analysis-preview-html"}
          title={kind === "marimo" ? t("Live marimo notebook") : t("Interactive HTML report")}
          src={url}
          sandbox="allow-scripts allow-same-origin allow-forms"
          referrerPolicy="no-referrer"
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      ) : null}
    </div>
  )
}

/** Tells the user when the shown page tried to read a hidden file, such as `.env`. */
function RefusedFilesNotice({ ownerId }: { ownerId: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const navigate = useNavigate()
  const refused = useQuery(
    trpc.science.analysis.refusedFiles.queryOptions(
      { ownerId },
      {
        enabled: useServerCapability("page-hidden-files"),
        staleTime: 0,
        refetchInterval: 2_000,
      },
    ),
  )
  if (!refused.data?.length) return null
  return (
    <WindowNotice
      role="alert"
      testId="page-hidden-files-refused"
      message={t("PI Lab stopped this page from reading hidden files: {files}").replace(
        "{files}",
        () => refused.data.join(", "),
      )}
      action={
        <button
          type="button"
          className="rounded-md border border-border px-2 py-1"
          onClick={() => void navigate({ to: "/settings", search: { section: "editor" } })}
        >
          {t("Open Settings")}
        </button>
      }
    />
  )
}

function InteractiveMessage({ testId, children }: { testId: string; children: React.ReactNode }) {
  return (
    <div
      data-testid={testId}
      className="flex h-full items-center justify-center gap-3 p-4 text-muted-foreground text-sm"
    >
      {children}
    </div>
  )
}

/** A marimo notebook's Python source, shown when the live notebook is not running. */
function MarimoSource({ projectId, relPath }: { projectId: string; relPath: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const source = useQuery(
    trpc.science.analysis.preview.queryOptions({ projectId, relPath, load: false, dataset: null }),
  )
  if (source.isError) {
    return (
      <WindowNotice
        role="alert"
        message={source.error.message}
        testId="analysis-preview-error"
        persistent
      />
    )
  }
  if (source.data?.type !== "text") {
    return <p className="text-muted-foreground text-sm">{t("Loading preview…")}</p>
  }
  return (
    <>
      <CodeBlock testId="analysis-preview-code" code={source.data.text} />
      {source.data.truncated ? <TruncatedNote /> : null}
    </>
  )
}

/** Source code shown as a plain, selectable block. */
function CodeBlock({ testId, code }: { testId: string; code: string }) {
  return (
    <pre
      data-testid={testId}
      className="select-text cursor-text overflow-x-auto whitespace-pre rounded-md bg-muted/40 p-3 font-mono text-xs"
    >
      {code}
    </pre>
  )
}

/** A Jupyter notebook: Markdown cells rendered, code cells as code with their stored outputs. */
function NotebookBody({ cells }: { cells: NotebookCell[] }) {
  return (
    <div data-testid="analysis-preview-notebook" className="flex flex-col gap-3">
      {cells.map((cell, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
          key={index}
          data-testid="analysis-notebook-cell"
          data-cell-type={cell.type}
          className="flex flex-col gap-2"
        >
          {cell.type === "markdown" ? (
            <Markdown content={cell.source} />
          ) : (
            <CodeBlock testId="analysis-notebook-code" code={cell.source} />
          )}
          {cell.outputs.map((output, outputIndex) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: outputs are positional
            <NotebookOutputView key={outputIndex} output={output} />
          ))}
        </div>
      ))}
    </div>
  )
}

function NotebookOutputView({ output }: { output: NotebookOutput }) {
  const t = useTranslate()
  if (output.type === "text") {
    return (
      <pre className="select-text cursor-text overflow-x-auto whitespace-pre-wrap break-words border-border border-l-2 pl-3 font-mono text-xs">
        {output.text}
      </pre>
    )
  }
  if (output.type === "image") {
    return (
      <img
        src={output.dataUrl}
        alt={t("Notebook output")}
        className="max-w-full self-start rounded-md border border-border bg-white"
      />
    )
  }
  return (
    <p className="text-muted-foreground text-xs italic">
      {`${t("Output not shown")} (${output.outputType})`}
    </p>
  )
}

/** Dispatch one preview payload to its renderer. */
export function PreviewBody({
  preview,
  kind,
  projectId,
  projectPath,
  relPath,
  dataset,
  onLoad,
  onDataset,
  readOnly,
}: {
  preview: DataFilePreview
  kind: DataFileKind
  projectId: string
  projectPath: string | null
  relPath: string
  /** The chosen HDF5 dataset, or null. */
  dataset: string | null
  /** Read a file above its size limit (the Large file prompt's Load button). */
  onLoad: () => void
  /** Preview another dataset of an HDF5 file. */
  onDataset: (path: string) => void
  readOnly?: boolean
}) {
  const t = useTranslate()
  switch (preview.type) {
    case "large":
      return (
        <div className="flex flex-col gap-3">
          <div
            data-testid="analysis-preview-large"
            className="flex flex-col items-start gap-3 rounded-md border border-border bg-card/40 p-4 text-sm"
          >
            <p className="select-text cursor-text">
              {preview.huge
                ? `${t("Large file")} (${formatMegabytes(preview.size)}). ${t("Loading it may be slow or fail; if it fails, Analysis shows what it can read without loading.")}`
                : `${t("Large file")} (${formatMegabytes(preview.size)}), ${t("loading may be slow")}`}
            </p>
            <button
              type="button"
              data-testid="analysis-preview-load"
              onClick={onLoad}
              className="rounded-md border border-border px-2 py-1 text-xs"
            >
              {preview.huge ? t("Load anyway") : t("Load")}
            </button>
          </div>
          {preview.partial ? (
            <div data-testid="analysis-preview-partial" className="flex flex-col gap-2">
              <p className="text-muted-foreground text-xs">
                {t("The start of the file, read without loading it:")}
              </p>
              {preview.partial.type === "table" ? (
                <TableBody preview={preview.partial} />
              ) : (
                <PreviewBody
                  preview={preview.partial}
                  kind={kind}
                  projectId={projectId}
                  projectPath={projectPath}
                  relPath={relPath}
                  dataset={dataset}
                  onLoad={onLoad}
                  onDataset={onDataset}
                  readOnly={readOnly}
                />
              )}
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">
              {t("Nothing of this file is shown until it is loaded.")}
            </p>
          )}
        </div>
      )
    case "datasets":
      return (
        <div data-testid="analysis-preview-datasets" className="flex flex-col gap-3">
          <label className="flex items-center gap-2 text-xs">
            <span className="shrink-0 text-muted-foreground">
              {/\.(db|sqlite3?)$/i.test(relPath)
                ? t("Table")
                : /\.npz$/i.test(relPath)
                  ? t("Array")
                  : t("Dataset")}
            </span>
            <select
              data-testid="analysis-preview-dataset"
              value={preview.selected}
              onChange={(event) => onDataset(event.target.value)}
              className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
            >
              {preview.datasets.map((entry) => (
                <option key={entry.path} value={entry.path}>
                  {`${entry.path}  (${entry.shape.join(" × ") || t("scalar")}) ${entry.dtype}`}
                </option>
              ))}
            </select>
          </label>
          {/\.(db|sqlite3?)$/i.test(relPath) && !readOnly && (
            <SqlQuery
              key={JSON.stringify([projectId, relPath, preview.selected])}
              projectId={projectId}
              relPath={relPath}
              table={preview.selected}
            />
          )}
          {preview.truncated ? (
            <p className="text-right text-muted-foreground text-xs">
              {t("First {count} datasets").replace("{count}", String(preview.datasets.length))}
            </p>
          ) : null}
          <PreviewBody
            preview={preview.preview}
            kind={kind}
            projectId={projectId}
            projectPath={projectPath}
            relPath={relPath}
            dataset={preview.selected}
            onLoad={onLoad}
            onDataset={onDataset}
            readOnly={readOnly}
          />
        </div>
      )
    case "notebook":
      return <NotebookBody cells={preview.cells} />
    case "table":
      if (readOnly) return <TableBody preview={preview} />
      return (
        <TableChart
          projectId={projectId}
          relPath={relPath}
          dataset={dataset}
          preview={preview}
          projectPath={projectPath}
        />
      )
    case "chart":
      return <MetricChart preview={preview} />
    case "array":
      return <ArrayGrid preview={preview} />
    case "image":
      return (
        <img
          data-testid="analysis-preview-image"
          src={preview.dataUrl}
          alt={t("File preview")}
          className="max-h-full max-w-full rounded-md border border-border object-contain"
        />
      )
    case "json":
      return (
        <pre
          data-testid="analysis-preview-json"
          className="select-text cursor-text whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3 font-mono text-xs"
        >
          {preview.text}
        </pre>
      )
    case "text":
      if (kind === "markdown") {
        return (
          <>
            <Markdown content={splitFrontMatter(preview.text).body} />
            {preview.truncated ? <TruncatedNote /> : null}
          </>
        )
      }
      return (
        <>
          <pre
            data-testid="analysis-preview-text"
            className="select-text cursor-text whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3 font-mono text-xs"
          >
            {preview.text}
          </pre>
          {preview.truncated ? <TruncatedNote /> : null}
        </>
      )
    default:
      return <MetadataBody preview={preview} />
  }
}

/** Keep the draft next to its source table. Editing the query hides stale results. */
function SqlQuery({
  projectId,
  relPath,
  table,
}: {
  projectId: string
  relPath: string
  table: string
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const [expanded, setExpanded] = useState(false)
  const [sql, setSql] = useState(() => `SELECT * FROM "${table.replaceAll('"', '""')}" LIMIT 50`)
  const result = useMutation(trpc.science.analysis.sqlQuery.mutationOptions())
  const run = () => {
    if (!result.isPending && sql.trim()) result.mutate({ projectId, relPath, sql })
  }
  return (
    <div className="flex flex-col gap-2 text-xs">
      <button
        type="button"
        data-testid="analysis-sql-toggle"
        aria-expanded={expanded}
        className="self-start rounded-md border border-border px-2 py-1 hover:bg-muted aria-expanded:bg-muted"
        onClick={() => setExpanded(!expanded)}
      >
        {t("SQL query")}
      </button>
      {expanded && (
        <>
          <textarea
            data-testid="analysis-sql-input"
            aria-label={t("SQL query")}
            className="min-h-16 w-full resize-y rounded-md border border-border bg-background p-2 font-mono"
            spellCheck={false}
            rows={3}
            maxLength={16384}
            value={sql}
            onChange={(event) => setSql(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                run()
              }
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="analysis-sql-run"
              disabled={result.isPending || !sql.trim()}
              className="rounded-md bg-primary px-2 py-1 text-primary-foreground hover:opacity-90 disabled:opacity-50"
              onClick={run}
            >
              {result.isPending ? t("Running…") : t("Run query")}
            </button>
            <span className="text-muted-foreground">
              {t("Read-only · up to 500 rows · 3 seconds")}
            </span>
          </div>
          {result.variables?.sql === sql && result.isError && (
            <p role="alert" className="select-text text-destructive">
              {result.error.message}
            </p>
          )}
          {result.variables?.sql === sql && result.data && (
            <div data-testid="analysis-sql-results" className="max-h-80 overflow-auto">
              <TableBody preview={result.data} />
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** A sampled CSV/TSV table. */
function TableBody({
  preview,
}: {
  preview: Pick<
    Extract<DataFilePreview, { type: "table" }>,
    "headers" | "rows" | "totalRows" | "partial" | "truncated"
  >
}) {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-auto rounded-md border border-border">
        <table data-testid="analysis-preview-table" className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-border border-b bg-muted/40">
              {preview.headers.map((header, i) => (
                // Header cells are positional; a CSV may repeat or omit names.
                // biome-ignore lint/suspicious/noArrayIndexKey: positional columns
                <th key={i} className="px-2 py-1.5 text-left font-medium">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row, rowIndex) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: positional rows
              <tr key={rowIndex} className="border-border border-b last:border-b-0">
                {row.map((cell, cellIndex) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: positional cells
                  <td key={cellIndex} className="select-text cursor-text px-2 py-1 font-mono">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p data-testid="analysis-preview-rowcount" className="text-muted-foreground text-xs">
        {preview.truncated
          ? `${t("Showing first")} ${preview.rows.length} ${t("of")} ${preview.totalRows}${preview.partial ? "+" : ""} ${t("rows")}`
          : `${preview.totalRows} ${preview.totalRows === 1 ? t("row") : t("rows")}`}
      </p>
    </div>
  )
}

/** Metadata-only fallback for kinds without an inline renderer. */
function MetadataBody({ preview }: { preview: Extract<DataFilePreview, { type: "metadata" }> }) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  return (
    <div
      data-testid="analysis-preview-metadata"
      className="flex flex-col gap-2 rounded-md border border-border bg-card/40 p-4 text-sm"
    >
      <Row label={t("Kind")} value={t(DATA_FILE_KIND_LABELS[preview.kind])} />
      <Row label={t("Size")} value={formatSize(preview.size)} />
      <Row label={t("Modified")} value={new Date(preview.mtime).toLocaleString(language)} />
      {preview.note ? <Row label={t("Note")} value={preview.note} /> : null}
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <span className="w-20 shrink-0 text-muted-foreground text-xs uppercase tracking-wide">
        {label}
      </span>
      <span className="select-text cursor-text text-foreground text-xs">{value}</span>
    </div>
  )
}

function TruncatedNote() {
  const t = useTranslate()
  return (
    <p className="mt-2 text-right text-muted-foreground text-xs">{t("Start of the file only")}</p>
  )
}

/** Bytes as decimal megabytes, the unit of the Large file prompt (e.g. `40.0 MB`). */
function formatMegabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** What a new-pane button opens in the Sessions panel. */
export type NewPaneKind = "agentChooser" | "agent" | "terminal" | "markdown"

/**
 * The project view's pane buttons (+ menu, new agent, new terminal, new
 * document), here opening their pane in the Sessions panel on the right.
 */
function NewPaneButtons({ onNewPane }: { onNewPane: (create: NewPaneKind) => void }) {
  const t = useTranslate()
  const iconButton =
    "flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
  return (
    <div className="-my-1 flex shrink-0 items-center gap-0.5">
      <AddPaneMenu
        panel="analysis"
        onAgent={() => onNewPane("agentChooser")}
        onTerminal={() => onNewPane("terminal")}
        onFile={() => onNewPane("markdown")}
      />
      <button
        type="button"
        data-testid="analysis-new-agent"
        title={t("New agent")}
        aria-label={t("New agent")}
        data-feature-help={t("Start a coding agent in this project workspace.")}
        onClick={() => onNewPane("agent")}
        className={iconButton}
      >
        <Bot className="size-4" aria-hidden />
      </button>
      <button
        type="button"
        data-testid="analysis-new-terminal"
        title={t("New terminal")}
        aria-label={t("New terminal")}
        data-feature-help={t("Open an interactive shell in this project workspace")}
        onClick={() => onNewPane("terminal")}
        className={iconButton}
      >
        <TerminalSquare className="size-4" aria-hidden />
      </button>
      <button
        type="button"
        data-testid="analysis-new-markdown"
        title={t("New markdown")}
        aria-label={t("New markdown")}
        data-feature-help={t("Create an untitled Markdown file in the built-in editor")}
        onClick={() => onNewPane("markdown")}
        className={iconButton}
      >
        <FileText className="size-4" aria-hidden />
      </button>
    </div>
  )
}
