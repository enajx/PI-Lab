import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { FileText, ListTodo } from "lucide-react"
import { type Ref, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react"
import { CodeMirrorBuffer } from "../../../../../Editor/components/CodeMirrorBuffer"
import { MarkdownModeToggle } from "../../../../../Editor/components/MarkdownModeToggle"
import { translateKnownError } from "../../../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../../../i18n/language"
import { useTRPC, useTRPCClient } from "../../../../../trpc/react"

/** How often the Markdown view reads the TODO file again, to follow edits made elsewhere. */
const MARKDOWN_POLL_MS = 2_000

/** The TODO file as last read or saved: its text and the revision the server gave it. */
interface LoadedMarkdown {
  content: string
  revision: string
}

/**
 * Unsaved edits of a closed Markdown view whose save on close was refused, by
 * "projectId:relPath". The view shows them again when it opens on that file.
 */
const keptEdits = new Map<string, { loaded: LoadedMarkdown; draft: string }>()

/** What Tasks asks of the Markdown view before it switches back to the task view. */
export interface TasksMarkdownHandle {
  /** Save unsaved edits; false when the save was refused (the edits stay in the editor). */
  save: () => Promise<boolean>
}

/**
 * The Tasks header switch: the task view (list or Kanban) or the Markdown
 * editor on the selected project's TODO file. Off (`disabled`) with All projects.
 */
export function TasksMarkdownSwitch({
  markdown,
  disabled,
  onChange,
}: {
  markdown: boolean
  disabled: boolean
  onChange: (markdown: boolean) => void
}) {
  const t = useTranslate()
  const button = (on: boolean) =>
    on
      ? "flex size-6 items-center justify-center rounded-sm bg-accent text-foreground"
      : "flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent/60 disabled:opacity-50"
  return (
    <fieldset
      data-testid="tasks-markdown-switch"
      aria-label={t("Tasks or Markdown")}
      className="flex shrink-0 items-center rounded-md border border-border bg-background p-0.5"
    >
      <button
        type="button"
        aria-label={t("Task view")}
        data-feature-help={t("Show the tasks as a list or board.")}
        aria-pressed={!markdown}
        onClick={() => onChange(false)}
        className={button(!markdown)}
      >
        <ListTodo className="size-3.5" aria-hidden />
      </button>
      <button
        type="button"
        aria-label={t("Markdown")}
        data-feature-help={
          disabled
            ? t("Choose one project to edit its TODO file as Markdown.")
            : t("Edit the TODO file as Markdown.")
        }
        aria-pressed={markdown}
        disabled={disabled}
        onClick={() => onChange(true)}
        className={button(markdown)}
      >
        <FileText className="size-3.5" aria-hidden />
      </button>
    </fieldset>
  )
}

/**
 * PI Lab's Markdown editor on a project's TODO file, in place of the task view.
 * It reads the file every {@link MARKDOWN_POLL_MS} and shows the new text while
 * there are no unsaved edits. ⌘S writes the whole file with the revision that
 * was read (`science.tasks.writeMarkdown`); the server refuses it when the file
 * has changed since, and the edits stay in the editor with the error. When the
 * file changes on disk while there are unsaved edits, it says so and offers
 * Reload from file (which drops the edits). Unsaved edits are saved, with the
 * same check, when the view closes; when that save is refused they are kept in
 * memory and shown again (with the changed-on-disk notice) when the view opens on
 * the same file.
 */
export function TasksMarkdown({
  projectId,
  relPath,
  hidden,
  ref,
}: {
  projectId: string
  relPath: string
  /** True while an agent session fills the central area; the view stays mounted with its edits. */
  hidden: boolean
  ref: Ref<TasksMarkdownHandle>
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const client = useTRPCClient()
  const queryClient = useQueryClient()
  const settings = useQuery(trpc.settings.get.queryOptions())
  const editorSettings = settings.data?.editor ?? DEFAULT_EDITOR_SETTINGS
  const input = { projectId, relPath }
  const read = useQuery({
    ...trpc.science.tasks.readMarkdown.queryOptions(input),
    staleTime: 0,
    refetchInterval: MARKDOWN_POLL_MS,
  })
  const write = useMutation(trpc.science.tasks.writeMarkdown.mutationOptions())
  const fileKey = `${projectId}:${relPath}`
  // Edits kept from a refused save on close, read once when the view opens.
  const [kept] = useState(() => keptEdits.get(fileKey) ?? null)
  const [loaded, setLoaded] = useState<LoadedMarkdown | null>(kept?.loaded ?? null)
  const [draft, setDraft] = useState(kept?.draft ?? "")
  // Remounts the editor when the text comes from the file instead of from typing.
  const [epoch, setEpoch] = useState(0)
  // A save in flight; a second ⌘S or a switch back waits for it instead of sending the old revision.
  const saving = useRef<Promise<boolean> | null>(null)
  const [mode, setMode] = useState<"render" | "source">("render")
  const [saveError, setSaveError] = useState<string | null>(null)
  // The latest state, for the save on close (state set in the same tick is not rendered yet).
  const latest = useRef({ loaded, draft })
  latest.current.draft = draft

  const show = useCallback((file: LoadedMarkdown): void => {
    latest.current = { loaded: file, draft: file.content }
    setLoaded(file)
    setDraft(file.content)
    setEpoch((value) => value + 1)
    setSaveError(null)
  }, [])

  const onDisk = read.data
  const dirty = loaded !== null && draft !== loaded.content
  const changedOnDisk =
    loaded !== null && onDisk !== undefined && onDisk.revision !== loaded.revision
  // Follow the file while there is nothing unsaved.
  useEffect(() => {
    if (!onDisk) return
    const current = latest.current
    if (!current.loaded) show(onDisk)
    else if (
      onDisk.revision !== current.loaded.revision &&
      current.draft === current.loaded.content
    )
      show(onDisk)
  }, [onDisk, show])

  const save = async (): Promise<boolean> => {
    if (saving.current && !(await saving.current)) return false
    const { loaded: base, draft: content } = latest.current
    if (!base) return false
    if (content === base.content) return true
    setSaveError(null)
    const pending = write
      .mutateAsync({ projectId, relPath, expectedRevision: base.revision, content })
      .then(
        async (result) => {
          const saved = { content, revision: result.revision }
          latest.current.loaded = saved
          setLoaded(saved)
          // A read started before the save must not bring the old text back.
          const key = trpc.science.tasks.readMarkdown.queryKey(input)
          await queryClient.cancelQueries({ queryKey: key })
          queryClient.setQueryData(key, saved)
          return true
        },
        (error: Error) => {
          setSaveError(error.message)
          return false
        },
      )
    saving.current = pending
    const ok = await pending
    if (saving.current === pending) saving.current = null
    return ok
  }
  useImperativeHandle(ref, () => ({ save }))

  // Closing the view (another project, or leaving Tasks): save the unsaved edits, and
  // keep them for the next opening when the save is refused.
  useEffect(() => {
    keptEdits.delete(fileKey)
    return () => {
      const { loaded: base, draft: content } = latest.current
      if (!base || content === base.content) return
      const edits = { loaded: base, draft: content }
      keptEdits.set(fileKey, edits)
      client.science.tasks.writeMarkdown
        .mutate({ projectId, relPath, expectedRevision: base.revision, content })
        .then(
          () => {
            if (keptEdits.get(fileKey) === edits) keptEdits.delete(fileKey)
          },
          (error: Error) =>
            console.error("TODO Markdown save on close failed; the edits are kept:", error),
        )
    }
  }, [client, fileKey, projectId, relPath])

  const reload = async (): Promise<void> => {
    const result = await read.refetch()
    if (result.data) show(result.data)
  }

  return (
    <section
      data-testid="tasks-markdown"
      hidden={hidden}
      className={
        hidden
          ? "hidden"
          : "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border"
      }
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-border border-b px-3">
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
          <span className="truncate">{relPath}</span>
          {dirty ? (
            <span
              data-testid="tasks-markdown-dirty"
              title={t("Unsaved changes")}
              className="size-1.5 shrink-0 rounded-full bg-foreground/60"
            />
          ) : null}
        </span>
        {loaded ? <MarkdownModeToggle mode={mode} onChange={setMode} /> : null}
      </div>
      {changedOnDisk && dirty ? (
        <div
          role="alert"
          data-testid="tasks-markdown-changed"
          className="flex shrink-0 items-center justify-between gap-3 border-border border-b px-3 py-2 text-xs"
        >
          <span className="cursor-text select-text text-destructive">
            {t("{file} changed on disk. Your edits are kept and not saved.").replace(
              "{file}",
              relPath,
            )}
          </span>
          <Button variant="outline" size="sm" onClick={() => void reload()}>
            {t("Reload from file")}
          </Button>
        </div>
      ) : null}
      {saveError ? (
        <p
          role="alert"
          data-testid="tasks-markdown-save-error"
          className="shrink-0 cursor-text select-text border-border border-b px-3 py-2 text-destructive text-xs"
        >
          {translateKnownError(language, saveError)}
        </p>
      ) : null}
      {read.error && !loaded ? (
        <p role="alert" className="cursor-text select-text px-3 py-2 text-destructive text-xs">
          {translateKnownError(language, read.error.message)}
        </p>
      ) : !loaded ? (
        <p className="px-3 py-2 text-muted-foreground text-xs">{t("Loading…")}</p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <CodeMirrorBuffer
            key={epoch}
            // Only the first editor takes focus: a reload from the file must not take it
            // from another field (e.g. an agent session in the right panel).
            autoFocus={epoch <= 1}
            relPath={relPath}
            initialDoc={draft}
            onChange={setDraft}
            onSave={() => void save()}
            markdownMode={mode}
            vim={editorSettings.vim}
            theme={editorSettings.editorTheme}
            customThemes={editorSettings.customEditorThemes}
          />
        </div>
      )}
    </section>
  )
}
