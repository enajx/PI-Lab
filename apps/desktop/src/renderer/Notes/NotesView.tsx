import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { Button } from "@pi-lab/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { FilePlus2, FolderOpen, LayoutList, NotebookPen, Save } from "lucide-react"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { ConfirmDialog } from "../components/ConfirmDialog"
import { CodeMirrorBuffer } from "../Editor/components/CodeMirrorBuffer"
import { MarkdownModeToggle } from "../Editor/components/MarkdownModeToggle"
import { useWatchScroll, WATCH_INTERVAL_MS, WatchButton } from "../Editor/WatchButton"
import { translateKnownError } from "../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useNotesPanel, useNotesVault, useNotesView } from "../preferences/preferences"
import { useTRPC, useTRPCClient } from "../trpc/react"
import { NotesList } from "./NotesList"
import { NotesSidePanel, type PanelRoot } from "./NotesSidePanel"
import { type NoteState, newNote, noteFileTitle, readDraft, writeDraft } from "./noteState"
import { OpenVaultDialog } from "./OpenVaultDialog"
import { SaveNoteDialog } from "./SaveNoteDialog"

/**
 * Notes mode. The center is the note editor (PI Lab's Markdown editor with a
 * title field) or the list of notes with author and dates; the right panel shows
 * the files of the opened vault, or of a project, or the projects list. A new
 * note is saved to the default notes folder, a project or another folder
 * (SaveNoteDialog); an opened note saves in place (⌘S) with the editor's
 * changed-on-disk check. All calls go to the machine of the surrounding
 * MachineScope. The note being written is kept per machine while the app runs,
 * so leaving Notes and coming back does not lose it.
 */
export function NotesView({
  machineKey,
  machineId,
  action,
  onActionDone,
  pickFolder,
  displayPath,
  machineChoice,
}: {
  machineKey: string
  machineId: string | null
  action: "new" | "open-vault" | null
  onActionDone: () => void
  /** This Mac's folder picker, or null on another machine (the path is typed). */
  pickFolder: (() => Promise<string | null>) | null
  displayPath: (path: string) => string
  machineChoice: ReactNode
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const client = useTRPCClient()
  const queryClient = useQueryClient()
  const settings = useQuery(trpc.settings.get.queryOptions())
  const editorSettings = settings.data?.editor ?? DEFAULT_EDITOR_SETTINGS
  const defaultFolder = useQuery(trpc.notes.defaultFolder.queryOptions())
  const [vaultSetting, setVault] = useNotesVault(machineKey)
  const vault = vaultSetting || defaultFolder.data?.path || null
  const [view, setView] = useNotesView()
  const [panel, setPanel] = useNotesPanel()
  const [panelRoot, setPanelRoot] = useState<PanelRoot | null>(null)
  // The default notes folder could not be read (e.g. a setting that is not a full path).
  const folderError = !vaultSetting && defaultFolder.isError ? defaultFolder.error.message : null
  const root: PanelRoot | null =
    panelRoot ?? (vault ? { kind: "vault", dir: vault, label: displayPath(vault) } : null)

  const [note, setNoteState] = useState<NoteState>(() => readDraft(machineKey))
  const setNote = useCallback(
    (next: NoteState) => {
      writeDraft(machineKey, next)
      setNoteState(next)
    },
    [machineKey],
  )
  /**
   * Change some fields of the note as it is now. Reads the cache, not `note`, so
   * text typed while a save was running is kept.
   */
  const patchNote = (patch: Partial<NoteState>) => setNote({ ...readDraft(machineKey), ...patch })
  const dirty = note.draft !== note.saved || (note.path === null && note.title !== "")
  const [saveOpen, setSaveOpen] = useState(false)
  /** What to do once the user agrees to discard the unsaved changes. */
  const [askDiscard, setAskDiscard] = useState<(() => void) | null>(null)
  const [vaultOpen, setVaultOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<{ mtimeMs: number; size: number } | null>(null)

  const watchScroll = useWatchScroll(!!note.watching)
  const saving = useRef(false)
  const [watchError, setWatchError] = useState<string | null>(null)
  useEffect(() => {
    setWatchError(null)
    const path = note.path
    const baseline = note.baseline
    if (!note.watching || !path || !baseline || conflict || view !== "editor") return

    let stopped = false
    // A replacement can have the same size and timestamp as the missing file.
    let missing = false
    let timer: number
    const check = async () => {
      if (saving.current) return
      const disk = await client.notes.stat.query({ path })
      const current = readDraft(machineKey)
      if (stopped || saving.current || current.baseline !== baseline) return
      if (!missing && disk.mtimeMs === baseline.mtimeMs && disk.size === baseline.size) {
        setWatchError(null)
        return
      }
      if (current.draft !== current.saved) {
        setConflict(disk)
        return
      }
      if (!disk.exists) {
        missing = true
        setWatchError(t("Waiting for file to reappear."))
        return
      }
      const snapshot = await client.notes.read.query({ path })
      if (stopped || saving.current || readDraft(machineKey) !== current) return
      if (snapshot.status !== "text") {
        missing = !snapshot.exists
        setWatchError(
          t(
            snapshot.exists
              ? "This file cannot be opened as a note."
              : "Waiting for file to reappear.",
          ),
        )
        return
      }
      setNote({
        ...current,
        key: current.key + Number(snapshot.content !== current.draft),
        draft: snapshot.content,
        saved: snapshot.content,
        baseline: snapshot.baseline,
      })
    }
    // Wait for each round trip before scheduling another check on remote machines.
    const poll = () => {
      void check()
        .catch((cause: Error) => {
          if (!stopped) setWatchError(cause.message)
        })
        .finally(() => {
          if (!stopped) timer = window.setTimeout(poll, WATCH_INTERVAL_MS)
        })
    }
    timer = window.setTimeout(poll, WATCH_INTERVAL_MS)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [client, machineKey, note.path, note.baseline, note.watching, conflict, view, setNote, t])

  /** Run `leave` (it replaces the note), asking first when that loses unsaved changes. */
  const leaveNote = (leave: () => void) => {
    if (dirty) setAskDiscard(() => leave)
    else leave()
  }

  const startNewNote = () =>
    leaveNote(() => {
      setNote(newNote())
      setError(null)
      setConflict(null)
      setView("editor")
    })

  const openNote = (path: string) => {
    if (path === note.path) setView("editor")
    else leaveNote(() => void loadNote(path, false))
  }

  /** Read a note's file; `reload` reads the open note again. */
  const loadNote = async (path: string, reload: boolean) => {
    const before = readDraft(machineKey)
    setError(null)
    const snapshot = await client.notes.read.query({ path }).catch((cause: Error) => {
      setError(cause.message)
      return null
    })
    if (!snapshot || readDraft(machineKey) !== before) return
    if (snapshot.status !== "text") {
      setError(t("This file cannot be opened as a note."))
      return
    }
    setConflict(null)
    setNote({
      key: note.key + 1,
      watching: reload && note.watching,
      path,
      title: noteFileTitle(path),
      draft: snapshot.content,
      saved: snapshot.content,
      baseline: snapshot.baseline,
      mode: note.mode,
    })
    setView("editor")
  }

  const refreshFiles = () => queryClient.invalidateQueries({ queryKey: trpc.notes.pathKey() })

  /** Write the opened note over the version on disk `expected`. */
  const saveInPlace = async (expected: { mtimeMs: number; size: number }) => {
    if (note.path === null || saving.current) return
    saving.current = true
    const content = note.draft
    setError(null)
    const result = await client.notes.write
      .mutate({ path: note.path, content, expected })
      .catch((cause: Error) => {
        setError(cause.message)
        return null
      })
    saving.current = false
    if (!result || readDraft(machineKey).baseline !== note.baseline) return
    if (result.status === "conflict" || !result.matchesWrittenContent) {
      setConflict(result.baseline)
      return
    }
    setConflict(null)
    patchNote({ saved: content, baseline: result.baseline })
    void refreshFiles()
  }

  const save = () => {
    if (note.path === null) setSaveOpen(true)
    else if (note.baseline) void saveInPlace(note.baseline)
  }

  // A palette command or the New note shortcut asked for something: do it once, then clear it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when a new action arrives.
  useEffect(() => {
    if (action === null) return
    if (action === "new") startNewNote()
    else setVaultOpen(true)
    onActionDone()
  }, [action])

  return (
    <div
      data-testid="notes-view"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-border border-b px-3">
        <NotebookPen className="size-4 text-muted-foreground" />
        <h1
          className="font-medium text-sm"
          data-feature-label={t("Notes")}
          data-feature-help={t(
            "Markdown notes outside your projects. Keep them in a notes folder that is useful across projects, like an Obsidian vault, or save a note into a project.",
          )}
        >
          {t("Notes")}
        </h1>
        <div className="ml-auto flex items-center gap-1.5">
          {machineChoice}
          <Button
            data-testid="notes-view-toggle"
            variant="ghost"
            size="sm"
            onClick={() => setView(view === "list" ? "editor" : "list")}
            data-feature-help={t(
              "Switch between the note editor and the list of notes with their author and dates.",
            )}
          >
            {view === "list" ? (
              <NotebookPen className="size-3.5" />
            ) : (
              <LayoutList className="size-3.5" />
            )}
            {view === "list" ? t("Editor") : t("All notes")}
          </Button>
          <Button
            data-testid="notes-new"
            variant="ghost"
            size="sm"
            onClick={startNewNote}
            data-feature-help={t(
              "Start a new note. Save asks where it goes: the default notes folder, a project or another folder.",
            )}
          >
            <FilePlus2 className="size-3.5" />
            {t("New note")}
          </Button>
          <Button
            data-testid="notes-open-vault"
            variant="ghost"
            size="sm"
            onClick={() => setVaultOpen(true)}
            data-feature-help={t(
              "Open a folder of notes, such as an Obsidian vault, to browse and edit its notes here.",
            )}
          >
            <FolderOpen className="size-3.5" />
            {t("Open vault…")}
          </Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {folderError ? (
            <WindowNotice
              role="alert"
              testId="notes-folder-error"
              message={`${t("The default notes folder cannot be opened:")} ${folderError}`}
            />
          ) : null}
          {error || watchError ? (
            <WindowNotice
              role="alert"
              testId="notes-error"
              message={translateKnownError(language, error ?? watchError ?? "")}
            />
          ) : null}
          {conflict ? (
            <WindowNotice
              role="alert"
              testId="notes-conflict"
              persistent
              message={t("This note changed on disk since it was opened. Your edit was not saved.")}
              action={
                <>
                  <Button
                    data-testid="notes-reload"
                    variant="outline"
                    size="sm"
                    onClick={() => note.path && void loadNote(note.path, true)}
                  >
                    {t("Reload from disk")}
                  </Button>
                  <Button
                    data-testid="notes-overwrite"
                    variant="outline"
                    size="sm"
                    onClick={() => void saveInPlace(conflict)}
                  >
                    {t("Overwrite")}
                  </Button>
                </>
              }
            />
          ) : null}
          {view === "list" ? (
            <NotesList
              root={root}
              rootFailed={folderError !== null}
              displayPath={displayPath}
              onOpen={openNote}
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex shrink-0 items-center gap-2 px-6 pt-5 pb-2">
                {note.path === null ? (
                  <input
                    data-testid="notes-title"
                    aria-label={t("Title")}
                    value={note.title}
                    placeholder={t("Untitled")}
                    onChange={(event) => patchNote({ title: event.target.value })}
                    className="min-w-0 flex-1 bg-transparent font-semibold text-2xl outline-none placeholder:text-muted-foreground/60"
                  />
                ) : (
                  <h2
                    data-testid="notes-title-saved"
                    title={displayPath(note.path)}
                    className="min-w-0 flex-1 truncate font-semibold text-2xl"
                  >
                    {note.title}
                  </h2>
                )}
                {dirty ? (
                  <span
                    data-testid="notes-dirty"
                    title={t("Unsaved changes")}
                    className="size-2 shrink-0 rounded-full bg-foreground/60"
                  />
                ) : null}
                {note.path ? (
                  <WatchButton
                    testId="notes-watch"
                    active={!!note.watching}
                    onChange={(watching) => patchNote({ watching })}
                  />
                ) : null}
                <MarkdownModeToggle
                  format="markdown"
                  mode={note.mode}
                  onChange={(mode) => patchNote({ mode })}
                />
                <Button data-testid="notes-save" variant="outline" size="sm" onClick={save}>
                  <Save className="size-3.5" />
                  {note.path === null ? t("Save…") : t("Save")}
                </Button>
              </div>
              {note.path ? (
                <p className="shrink-0 truncate px-6 pb-2 text-muted-foreground text-xs">
                  {displayPath(note.path)}
                </p>
              ) : null}
              <div
                data-testid="notes-editor"
                className="flex min-h-0 flex-1 flex-col overflow-hidden px-3"
              >
                <CodeMirrorBuffer
                  key={note.key}
                  watchScroll={watchScroll}
                  autoFocus={note.path !== null}
                  relPath={note.path ?? "note.md"}
                  initialDoc={note.draft}
                  onChange={(draft) => patchNote({ draft })}
                  onSave={save}
                  markdownMode={note.mode}
                  vim={editorSettings.vim}
                  theme={editorSettings.editorTheme}
                  customThemes={editorSettings.customEditorThemes}
                />
              </div>
            </div>
          )}
        </main>
        <NotesSidePanel
          machineId={machineId}
          panel={panel}
          onPanel={setPanel}
          root={root}
          rootFailed={folderError !== null}
          onRoot={setPanelRoot}
          activePath={note.path}
          displayPath={displayPath}
          onOpen={openNote}
        />
      </div>
      {askDiscard ? (
        <ConfirmDialog
          testId="discard-note-dialog"
          title={t("Unsaved changes")}
          body={t("Discard the unsaved changes?")}
          confirmLabel={t("Discard")}
          destructive
          pending={false}
          onCancel={() => setAskDiscard(null)}
          onConfirm={() => {
            setAskDiscard(null)
            askDiscard()
          }}
        />
      ) : null}
      {saveOpen ? (
        <SaveNoteDialog
          title={note.title}
          content={note.draft}
          defaultFolder={defaultFolder.data?.path ?? null}
          vault={vaultSetting || null}
          pickFolder={pickFolder}
          displayPath={displayPath}
          onClose={() => setSaveOpen(false)}
          onSaved={(saved) => {
            setSaveOpen(false)
            // No reload of the editor: text typed while saving stays (and stays unsaved).
            patchNote({
              path: saved.path,
              title: noteFileTitle(saved.path),
              saved: saved.content,
              baseline: saved.baseline,
            })
            void refreshFiles()
          }}
        />
      ) : null}
      {vaultOpen ? (
        <OpenVaultDialog
          current={vault}
          defaultFolder={defaultFolder.data?.path ?? null}
          pickFolder={pickFolder}
          displayPath={displayPath}
          onClose={() => setVaultOpen(false)}
          onOpen={(dir) => {
            setVaultOpen(false)
            setVault(dir)
            setPanelRoot(null)
            setPanel("files")
          }}
        />
      ) : null}
    </div>
  )
}
