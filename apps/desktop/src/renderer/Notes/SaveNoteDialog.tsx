import { Button } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { useRef, useState } from "react"
import { ConfirmDialog } from "../components/ConfirmDialog"
import { translateKnownError } from "../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC, useTRPCClient } from "../trpc/react"
import { joinPath, noteFileName } from "./noteState"

/** Where a new note goes. */
type Destination = "default" | "vault" | "project" | "folder"

/** Folder inside a project that notes go in unless the user types another one. */
const PROJECT_NOTES_FOLDER = "md/notes"

const fieldClass =
  "rounded-md border border-border bg-background px-2 py-1 font-normal text-xs outline-none focus:border-ring"

/**
 * Save a new note: pick the default notes folder (Settings), the opened vault
 * (when it is another folder), a project (in its `md/notes` folder unless
 * changed) or another folder. The file name comes from the title. An existing
 * file is never replaced. A notice explains why and the dialog keeps the note.
 */
export function SaveNoteDialog({
  title,
  content,
  defaultFolder,
  vault,
  pickFolder,
  displayPath,
  onClose,
  onSaved,
}: {
  title: string
  content: string
  /** The default notes folder, with `~` expanded, or null while it loads. */
  defaultFolder: string | null
  /** The opened vault when the user opened one, else null. */
  vault: string | null
  pickFolder: (() => Promise<string | null>) | null
  displayPath: (path: string) => string
  onClose: () => void
  /** The full path written, the text written and its mtime + size. */
  onSaved: (saved: {
    path: string
    content: string
    baseline: { mtimeMs: number; size: number }
  }) => void
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const field = useRef<HTMLInputElement>(null)
  const trpc = useTRPC()
  const client = useTRPCClient()
  const projects = useQuery(trpc.projects.list.queryOptions())
  // The vault may be stored as typed (`~/Notes`): compare both forms with the default folder.
  const showVault =
    vault !== null &&
    defaultFolder !== null &&
    vault !== defaultFolder &&
    vault !== displayPath(defaultFolder)
  const [destination, setDestination] = useState<Destination>(showVault ? "vault" : "default")
  const [fileName, setFileName] = useState(noteFileName(title))
  const [projectId, setProjectId] = useState("")
  const [projectFolder, setProjectFolder] = useState(PROJECT_NOTES_FOLDER)
  const [otherFolder, setOtherFolder] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const project = projects.data?.find((candidate) => candidate.id === projectId)
  const folder: string | null =
    destination === "default"
      ? defaultFolder
      : destination === "vault"
        ? vault
        : destination === "project"
          ? project
            ? joinPath(project.repoPath, projectFolder.trim())
            : null
          : otherFolder.trim() || null
  const target = folder && fileName.trim() ? joinPath(folder, noteFileName(fileName)) : null

  const submit = async () => {
    if (!target || pending) return
    setPending(true)
    setError(null)
    const result = await client.notes.write
      .mutate({ path: target, content, expected: null })
      .catch((cause: Error) => {
        setError(cause.message)
        return null
      })
    setPending(false)
    if (!result) return
    if (result.status === "conflict") {
      setError(t("A file with this name already exists there. Choose another title or folder."))
      return
    }
    if (!result.matchesWrittenContent) {
      setError(t("The saved file differs from the note. Open it to check."))
      return
    }
    onSaved({ path: result.path, content, baseline: result.baseline })
  }

  const option = (value: Destination, label: string, detail: string | null) => (
    <label className="flex cursor-pointer items-start gap-2">
      <input
        type="radio"
        name="note-destination"
        data-testid={`save-note-${value}`}
        checked={destination === value}
        onChange={() => setDestination(value)}
        className="mt-0.5"
      />
      <span className="flex min-w-0 flex-col">
        <span>{label}</span>
        {detail ? <span className="truncate text-muted-foreground text-xs">{detail}</span> : null}
      </span>
    </label>
  )

  return (
    <ConfirmDialog
      testId="save-note-dialog"
      title={t("Save note")}
      body={t(
        "Notes are Markdown files. Keep notes that are useful across projects in your notes folder, or save this one into a project.",
      )}
      confirmLabel={pending ? t("Saving…") : t("Save")}
      confirmTestId="save-note-submit"
      confirmDisabled={!target}
      wide
      pending={pending}
      field={field}
      onCancel={onClose}
      onConfirm={() => void submit()}
    >
      <div className="flex flex-col gap-1.5">
        {option(
          "default",
          t("Default notes folder"),
          defaultFolder ? displayPath(defaultFolder) : null,
        )}
        {showVault ? option("vault", t("Opened vault"), displayPath(vault)) : null}
        {option("project", t("A project"), null)}
        {destination === "project" ? (
          <div className="ml-6 flex flex-col gap-2">
            <select
              data-testid="save-note-project-select"
              aria-label={t("Project")}
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              className={fieldClass}
            >
              <option value="">{t("Choose a project…")}</option>
              {(projects.data ?? [])
                .filter((candidate) => !candidate.archivedAt)
                .map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name} — {displayPath(candidate.repoPath)}
                  </option>
                ))}
            </select>
            <input
              data-testid="save-note-project-folder"
              aria-label={t("Folder in the project")}
              value={projectFolder}
              onChange={(event) => setProjectFolder(event.target.value)}
              className={fieldClass}
            />
          </div>
        ) : null}
        {option("folder", t("Another folder"), null)}
        {destination === "folder" ? (
          <div className="ml-6 flex items-center gap-2">
            <input
              data-testid="save-note-folder-path"
              aria-label={t("Folder")}
              placeholder="~/Documents/notes"
              value={otherFolder}
              onChange={(event) => setOtherFolder(event.target.value)}
              className={`${fieldClass} min-w-0 flex-1`}
            />
            {pickFolder ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5"
                data-testid="save-note-choose-folder"
                onClick={() =>
                  void pickFolder().then(
                    (dir) => {
                      if (dir) setOtherFolder(dir)
                    },
                    (cause: Error) => setError(cause.message),
                  )
                }
              >
                {t("Choose…")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <label className="flex flex-col gap-1 font-medium">
        {t("File name")}
        <input
          data-testid="save-note-file-name"
          ref={field}
          value={fileName}
          onChange={(event) => setFileName(event.target.value)}
          className={fieldClass}
        />
      </label>
      {target ? (
        <p data-testid="save-note-target" className="truncate text-muted-foreground text-xs">
          {displayPath(target)}
        </p>
      ) : null}
      {error ? (
        <WindowNotice
          role="alert"
          testId="save-note-error"
          onDismiss={() => setError(null)}
          message={translateKnownError(language, error)}
        />
      ) : null}
    </ConfirmDialog>
  )
}
