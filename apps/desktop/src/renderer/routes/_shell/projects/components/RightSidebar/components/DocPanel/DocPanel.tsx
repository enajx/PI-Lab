import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { Button } from "@pi-lab/ui"
import type { TextSnapshot } from "@pi-lab/workspace-fs"
import {
  skipToken,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { type ReactNode, useRef, useState } from "react"
import { CodeMirrorBuffer } from "../../../../../../../Editor/components/CodeMirrorBuffer"
import { WindowNotice } from "../../../../../../../notifications/WindowNotice"
import "../../../../../../../Editor/components/CodeMirrorBuffer/markdownPanel.css"
import { MarkdownModeToggle } from "../../../../../../../Editor/components/MarkdownModeToggle"
import { rejectedReadMessage } from "../../../../../../../Editor/utils/rejectedRead"
import { translateKnownError } from "../../../../../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../../../../../i18n/language"
import { useMachineScope } from "../../../../../../../machines/machines"
import { useTRPC } from "../../../../../../../trpc/react"

interface DocPanelProps {
  /** Workspace whose working dir the file is read from. */
  workspaceId: string
  /** File to read, relative to the workspace working dir (e.g. `RESEARCH.md`). */
  relPath: string
  /** Stable hook for E2E/component assertions (e.g. `panel-research`). */
  testId: string
  /** Heading shown when the doc is absent. */
  emptyTitle: string
  /** Supporting line under the empty heading. */
  emptyHint: ReactNode
  /** Non-Markdown pins are shown as plain text. */
  plainText?: boolean
  /** An HTML file's rendered page, shown instead of its text in the Render view. */
  page?: (state: { unsaved: boolean }) => ReactNode
}

/** Where a file's unsaved edits are kept while its panel is not shown. */
export function docDraftKey(workspaceId: string, relPath: string): string[] {
  return ["right-sidebar-doc-draft", workspaceId, relPath]
}

type OpenFile = Extract<TextSnapshot, { status: "text" }>

interface Draft {
  base: OpenFile
  text: string
  error: { message: string; dismissed: boolean } | null
}

/** Keep the view state specific to each file, even when the panel is reused. */
export function DocPanel(props: DocPanelProps) {
  return <DocPanelFile key={JSON.stringify([props.workspaceId, props.relPath])} {...props} />
}

/** Edit the workspace Markdown file in place, using the same buffer as the research journal. */
function DocPanelFile({
  workspaceId,
  relPath,
  testId,
  emptyTitle,
  emptyHint,
  plainText,
  page,
}: DocPanelProps) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const reveal = useMutation(trpc.files.reveal.mutationOptions())
  const onAnotherMachine = useMachineScope() !== null
  const input = { workspaceId, relPath }
  const fileKey = trpc.files.read.queryKey(input)
  const docQuery = useQuery(
    trpc.files.read.queryOptions(input, { staleTime: 15_000, refetchOnWindowFocus: true }),
  )
  const settings =
    useQuery(trpc.settings.get.queryOptions()).data?.editor ?? DEFAULT_EDITOR_SETTINGS
  const [mode, setMode] = useState<"render" | "source">("render")

  // This cache belongs to the current machine. Keep drafts while the user switches panels.
  const draftKey = docDraftKey(workspaceId, relPath)
  const { data: draft } = useQuery<Draft | null>({
    queryKey: draftKey,
    queryFn: skipToken,
    gcTime: Infinity,
  })
  const mutationKey = [...trpc.files.write.mutationKey(), input]
  const saving = useIsMutating({ mutationKey, exact: true }) > 0
  const write = useMutation({
    ...trpc.files.write.mutationOptions(),
    mutationKey,
    onSuccess: async (result, { content }) => {
      if (result.status === "conflict" || !result.matchesWrittenContent) {
        setError(
          t("{file} changed on disk. Your edits are kept and not saved.").replace(
            "{file}",
            relPath,
          ),
        )
        return
      }
      const saved: OpenFile = { status: "text", exists: true, content, baseline: result.baseline }
      await queryClient.cancelQueries({ queryKey: fileKey, exact: true })
      queryClient.setQueryData(fileKey, saved)
      queryClient.setQueryData<Draft | null>(draftKey, (current) =>
        current && current.text !== editorText(content)
          ? { ...current, base: saved, error: null }
          : null,
      )
      void queryClient.invalidateQueries({ queryKey: trpc.science.tasks.list.queryKey() })
    },
    onError: (error) => setError(translateKnownError(language, error.message)),
  })

  const snapshot = docQuery.data
  const file = isOpenFile(snapshot) ? snapshot : null
  const base = plainText ? null : (draft?.base ?? file)
  const text = draft?.text ?? editorText(base?.content ?? "")
  // A clean read can update the document; typing and saving should preserve the cursor and undo.
  const buffer = useRef({ version: 0, base, text })
  if (buffer.current.base !== base) {
    const version = buffer.current.version + Number(buffer.current.text !== text)
    buffer.current = { version, base, text }
  }

  function setError(error: string): void {
    queryClient.setQueryData<Draft | null>(draftKey, (current) =>
      current ? { ...current, error: { message: error, dismissed: false } } : current,
    )
  }

  /** Keep Reload available without repeating a dismissed warning when tabs change. */
  function dismissError(): void {
    queryClient.setQueryData<Draft | null>(draftKey, (current) =>
      current?.error ? { ...current, error: { ...current.error, dismissed: true } } : current,
    )
  }

  function change(next: string): void {
    if (!base) return
    buffer.current.text = next
    queryClient.setQueryData<Draft | null>(draftKey, (current) => {
      const editBase = current?.base ?? base
      const inFlight = queryClient.isMutating({ mutationKey, exact: true }) > 0
      return next === editorText(editBase.content) && !inFlight
        ? null
        : { base: editBase, text: next, error: current?.error ?? null }
    })
  }

  function save(): void {
    const current = queryClient.getQueryData<Draft | null>(draftKey)
    if (!current || queryClient.isMutating({ mutationKey, exact: true })) return
    const newline = current.base.content.match(/\r\n|\n|\r/)?.[0] ?? "\n"
    const content = newline === "\n" ? current.text : current.text.replaceAll("\n", newline)
    write.mutate({ ...input, content, expected: current.base.baseline })
  }

  function changeMode(next: "render" | "source"): void {
    setMode(next)
    // The page follows the file, so its code must not be an older read of it.
    if (page && next === "source") void docQuery.refetch()
  }

  async function reload(): Promise<void> {
    const result = await docQuery.refetch()
    if (result.isError) {
      setError(translateKnownError(language, result.error.message))
    } else if (result.isSuccess && queryClient.getQueryData(draftKey) === draft) {
      queryClient.setQueryData(draftKey, null)
    }
  }

  return (
    <section
      data-testid={testId}
      className="markdown-panel-compact flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {base || page ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-border border-b px-3 py-1">
          <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
            <span className="truncate" title={relPath}>
              {relPath}
            </span>
            {draft ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-foreground/60"
                title={t("Unsaved changes")}
              />
            ) : null}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <MarkdownModeToggle
              format={page ? "html" : "markdown"}
              mode={mode}
              onChange={changeMode}
            />
            <Button
              variant="ghost"
              size="sm"
              className="h-6"
              disabled={!draft || saving}
              onClick={save}
            >
              {t("Save")}
            </Button>
          </div>
        </div>
      ) : null}
      {draft?.error ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-border border-b px-3 py-2 text-xs">
          {!draft.error.dismissed && (
            <WindowNotice
              role="alert"
              testId={`${testId}-save-error`}
              message={draft.error.message}
              onDismiss={dismissError}
            />
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={saving || docQuery.isFetching}
            onClick={() => void reload()}
          >
            {t("Reload from file")}
          </Button>
        </div>
      ) : null}
      {page && mode === "render" ? (
        page({ unsaved: Boolean(draft) })
      ) : base ? (
        <>
          {text.trim().length === 0 ? (
            <p data-testid={`${testId}-empty`} className="px-3 pt-2 text-muted-foreground text-xs">
              {emptyTitle}
            </p>
          ) : null}
          <CodeMirrorBuffer
            key={buffer.current.version}
            relPath={relPath}
            initialDoc={text}
            autoFocus={false}
            onChange={change}
            onSave={save}
            markdownMode={mode}
            vim={settings.vim}
            theme={settings.editorTheme}
            customThemes={settings.customEditorThemes}
          />
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {docQuery.isPending ? (
            <p data-testid={`${testId}-loading`} className="text-muted-foreground text-sm">
              {t("Loading")} {relPath}…
            </p>
          ) : docQuery.isError ? (
            <WindowNotice
              role="alert"
              testId={`${testId}-error`}
              message={translateKnownError(language, docQuery.error.message)}
            />
          ) : docQuery.data?.status === "oversized" || docQuery.data?.status === "binary" ? (
            <div data-testid={`${testId}-rejected`} className="text-sm">
              <p>{rejectedReadMessage({ ...docQuery.data, relPath })}</p>
              {onAnotherMachine ? null : (
                <button
                  type="button"
                  className="underline"
                  onClick={() => reveal.mutate({ workspaceId, relPath })}
                >
                  {t("Reveal in Finder")}
                </button>
              )}
              {reveal.error ? (
                <WindowNotice
                  role="alert"
                  testId={`${testId}-reveal-error`}
                  message={translateKnownError(language, reveal.error.message)}
                  key={reveal.submittedAt}
                />
              ) : null}
            </div>
          ) : plainText && file?.content.trim() ? (
            <pre className="select-text whitespace-pre-wrap break-words font-mono text-xs">
              {file.content}
            </pre>
          ) : (
            <div
              data-testid={`${testId}-empty`}
              className="flex flex-col gap-1 text-muted-foreground text-sm"
            >
              <p className="text-foreground/80">{emptyTitle}</p>
              <p className="text-muted-foreground/70 text-xs">{emptyHint}</p>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/** Only a successful text read supplies a document the editor can open. */
function isOpenFile(snapshot: TextSnapshot | undefined): snapshot is OpenFile {
  return snapshot?.status === "text"
}

/** CodeMirror uses LF internally, regardless of the file's line endings. */
function editorText(content: string): string {
  return content.replace(/\r\n?/g, "\n")
}
