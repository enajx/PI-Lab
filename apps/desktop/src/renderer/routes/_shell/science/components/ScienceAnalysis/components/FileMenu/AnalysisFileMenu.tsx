import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { Input } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { ConfirmDialog } from "../../../../../../../components/ConfirmDialog"
import { validateEntryName } from "../../../../../../../Editor/components/FileTree/FileTree"
import {
  DeleteConfirmDialog,
  FileTreeContextMenu,
  parentRelPath,
  type TreeEntryRef,
  type TreeMenuState,
} from "../../../../../../../Editor/components/FileTree/FileTreeManage"
import { useTranslate } from "../../../../../../../i18n/language"
import { useMachineScope } from "../../../../../../../machines/machines"
import { useCopyPath } from "../../../../../../../machines/useCopyPath"
import { WindowNotice } from "../../../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../../../trpc/react"

/**
 * The right-click menu of an Analysis file: the project file tree's menu (Open,
 * Reveal in Finder, Copy Path, Copy Relative Path, Rename, Duplicate, Delete),
 * acting on the project's main workspace. Open previews the file here. After a
 * rename, duplicate or delete the file list is read again.
 */
export function AnalysisFileMenu({
  projectId,
  menu,
  onClose,
  onOpen,
  onMoved,
}: {
  projectId: string
  menu: TreeMenuState | null
  onClose: () => void
  /** Preview this file. */
  onOpen: (relPath: string) => void
  /** A file was renamed (`to` is its new path) or deleted (`to` is null). */
  onMoved: (from: string, to: string | null) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const workspaceId = useMainWorkspaceId(projectId)
  const settings = useQuery(trpc.settings.get.queryOptions())
  const editor = settings.data?.editor ?? DEFAULT_EDITOR_SETTINGS
  const confirmDelete = editor.confirmFileDelete ?? DEFAULT_EDITOR_SETTINGS.confirmFileDelete
  const [error, setError] = useState<{ message: string; id: number } | null>(null)
  const errorSequence = useRef(0)
  const [pendingDelete, setPendingDelete] = useState<TreeEntryRef | null>(null)
  const [renaming, setRenaming] = useState<TreeEntryRef | null>(null)
  const relist = () =>
    void queryClient.invalidateQueries({ queryKey: trpc.science.analysis.listFiles.queryKey() })
  const report = ({ message }: { message: string }) => {
    errorSequence.current += 1
    setError({ message, id: errorSequence.current })
  }
  const reveal = useMutation(trpc.files.reveal.mutationOptions({ onError: report }))
  const copyPath = useCopyPath(report)
  const onAnotherMachine = useMachineScope() !== null
  const duplicate = useMutation(
    trpc.files.duplicate.mutationOptions({ onError: report, onSuccess: relist }),
  )
  const updateEditor = useMutation(trpc.settings.updateEditor.mutationOptions({ onError: report }))
  const trash = useMutation(
    trpc.files.trash.mutationOptions({
      onSuccess: (_result, input) => {
        setPendingDelete(null)
        onMoved(input.relPath, null)
        relist()
      },
    }),
  )
  const rename = useMutation(
    trpc.files.rename.mutationOptions({
      onSuccess: (_result, input) => {
        setRenaming(null)
        onMoved(input.relPath, input.newRelPath)
        relist()
      },
    }),
  )
  // Every action needs the workspace; until it is known, the menu says so.
  const withWorkspace = (action: (id: string) => void) => {
    setError(null)
    if (workspaceId === null)
      report({ message: t("The project's workspace is still opening; try again.") })
    else action(workspaceId)
  }
  const requestDelete = (entry: TreeEntryRef) =>
    withWorkspace((id) => {
      trash.reset()
      if (confirmDelete) setPendingDelete(entry)
      else trash.mutate({ workspaceId: id, relPath: entry.relPath }, { onError: report })
    })

  return (
    <>
      <FileTreeContextMenu
        menu={menu}
        onClose={onClose}
        actions={{
          onOpen: (entry) => onOpen(entry.relPath),
          // Folders are not listed in Analysis menus, so there is nothing to create in.
          onNewFile: () => undefined,
          onNewFolder: () => undefined,
          onReveal: onAnotherMachine
            ? undefined
            : (entry) =>
                withWorkspace((id) => reveal.mutate({ workspaceId: id, relPath: entry.relPath })),
          onCopyPath: (entry, form) =>
            withWorkspace((id) =>
              copyPath.mutate({ workspaceId: id, relPath: entry.relPath, form }),
            ),
          onRename: (entry) => {
            rename.reset()
            setRenaming(entry)
          },
          onDuplicate: (entry) =>
            withWorkspace((id) => duplicate.mutate({ workspaceId: id, relPath: entry.relPath })),
          onDelete: requestDelete,
        }}
      />
      {error ? (
        <WindowNotice
          key={error.id}
          message={error.message}
          role="alert"
          testId="analysis-file-action-error"
        />
      ) : null}
      {pendingDelete ? (
        <DeleteConfirmDialog
          entry={pendingDelete}
          unsavedPaths={[]}
          pending={trash.isPending}
          error={trash.error?.message ?? null}
          onCancel={() => setPendingDelete(null)}
          onConfirm={(dontAskAgain) =>
            withWorkspace((id) => {
              if (dontAskAgain) updateEditor.mutate({ confirmFileDelete: false })
              trash.mutate({ workspaceId: id, relPath: pendingDelete.relPath })
            })
          }
        />
      ) : null}
      {renaming ? (
        <RenameDialog
          entry={renaming}
          pending={rename.isPending}
          serverError={rename.error?.message ?? null}
          onCancel={() => setRenaming(null)}
          onSubmit={(name) =>
            withWorkspace((id) => {
              const parent = parentRelPath(renaming.relPath)
              rename.mutate({
                workspaceId: id,
                relPath: renaming.relPath,
                newRelPath: parent ? `${parent}/${name}` : name,
              })
            })
          }
        />
      ) : null}
    </>
  )
}

/** The project's main workspace id (made if needed), or null while it opens. */
function useMainWorkspaceId(projectId: string): string | null {
  const trpc = useTRPC()
  const ensureMain = useMutation(trpc.workspaces.ensureMain.mutationOptions())
  const ensure = useRef(ensureMain.mutateAsync)
  ensure.current = ensureMain.mutateAsync
  const [workspaceId, setWorkspaceId] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    setWorkspaceId(null)
    ensure.current({ projectId }).then(
      (workspace) => {
        if (active) setWorkspaceId(workspace.id)
      },
      // The error shows when an action needs the workspace.
      () => undefined,
    )
    return () => {
      active = false
    }
  }, [projectId])
  return workspaceId
}

/** Ask for a file's new name. Enter renames, Escape cancels. */
function RenameDialog({
  entry,
  pending,
  serverError,
  onCancel,
  onSubmit,
}: {
  entry: TreeEntryRef
  pending: boolean
  serverError: string | null
  onCancel: () => void
  onSubmit: (name: string) => void
}) {
  const t = useTranslate()
  const field = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(entry.name)
  const [error, setError] = useState<string | null>(null)
  const submit = () => {
    const trimmed = name.trim()
    if (trimmed === entry.name) {
      onCancel()
      return
    }
    const problem = validateEntryName(trimmed)
    if (problem) setError(t(problem))
    else onSubmit(trimmed)
  }
  return (
    <ConfirmDialog
      testId="analysis-rename-dialog"
      title={t("Rename")}
      body="{name}"
      name={entry.relPath}
      confirmLabel={t("Rename")}
      confirmTestId="analysis-rename-confirm"
      pending={pending}
      field={field}
      onCancel={onCancel}
      onConfirm={submit}
    >
      <Input
        ref={field}
        data-testid="analysis-rename-input"
        aria-label={t("File name")}
        value={name}
        onChange={(event) => {
          setName(event.target.value)
          setError(null)
        }}
        className="h-7 font-mono text-xs"
      />
      {error ? (
        <p role="alert" className="cursor-text select-text text-destructive">
          {error}
        </p>
      ) : null}
      {serverError ? (
        <WindowNotice role="alert" testId="analysis-rename-error" message={serverError} />
      ) : null}
    </ConfirmDialog>
  )
}
