import { Input } from "@pi-lab/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useId, useRef, useState } from "react"
import { ConfirmDialog } from "../../../../components/ConfirmDialog"
import type { FileTreeEditorTabs } from "../../../../Editor/components/FileTree"
import { useTranslate } from "../../../../i18n/language"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../trpc/react"
import { moveWorkspaceFile, workspaceFileViews } from "../-workspaceEditorOperations"
import { isDirtyBuffer } from "../-workspaceRecovery"
import { InlineName } from "./InlineName"

interface FileNameFormProps {
  projectId: string
  workspaceId: string
  source: string | null
  editorTabs?: FileTreeEditorTabs
  onComplete: (relPath: string) => void
  onCancel: () => void
}

/** Name a new workspace file, or rename an existing file in its folder. */
export function FileNameForm({
  workspaceId,
  projectId,
  source,
  editorTabs,
  onComplete,
  onCancel,
}: FileNameFormProps) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const fieldId = useId()
  const [name, setName] = useState(source?.split("/").at(-1) ?? "")
  const folder = source?.slice(0, source.lastIndexOf("/") + 1) ?? ""
  const destination = folder + name.trim()
  const tabs = [
    ...(editorTabs?.tabs ?? []),
    ...workspaceFileViews(projectId, workspaceId).flatMap(({ state }) =>
      state.buffers.map((buffer) => ({ relPath: buffer.relPath, dirty: isDirtyBuffer(buffer) })),
    ),
  ]
  const hasDraft = (path: string) =>
    Boolean(queryClient.getQueryData(["right-sidebar-doc-draft", workspaceId, path]))
  const dirty =
    (source !== null && hasDraft(source)) || tabs.some((tab) => tab.relPath === source && tab.dirty)
  const occupied =
    destination !== source &&
    (hasDraft(destination) || tabs.some((tab) => tab.relPath === destination))
  const invalid = source !== null && /[/\\]/.test(name)
  const error = dirty
    ? t("Save your changes before renaming this file.")
    : occupied
      ? t("A tab with this name is already open.")
      : invalid
        ? t("Enter a file name without a folder.")
        : null
  const finish = ({ relPath }: { relPath: string }) => {
    void queryClient.invalidateQueries({ queryKey: trpc.files.tree.queryKey() })
    void queryClient.invalidateQueries({ queryKey: trpc.files.search.queryKey() })
    void queryClient.invalidateQueries({
      queryKey: trpc.files.read.queryKey({ workspaceId, relPath }),
    })
    if (source !== null) {
      moveWorkspaceFile(projectId, workspaceId, source, relPath)
      const draftKey = ["right-sidebar-doc-draft", workspaceId, source]
      const draft = queryClient.getQueryData(draftKey)
      if (draft) {
        queryClient.setQueryData(["right-sidebar-doc-draft", workspaceId, relPath], draft)
        queryClient.setQueryData(draftKey, null)
      }
      void queryClient.invalidateQueries({ queryKey: trpc.projects.get.queryKey() })
      void queryClient.invalidateQueries({ queryKey: trpc.projects.list.queryKey() })
      void queryClient.invalidateQueries({
        queryKey: trpc.projects.getMainDocument.queryKey({ workspaceId }),
      })
      void queryClient.invalidateQueries({ queryKey: trpc.science.tasks.list.queryKey() })
      void queryClient.invalidateQueries({ queryKey: trpc.sessions.taskSessions.queryKey() })
    }
    onComplete(relPath)
  }
  const create = useMutation(trpc.files.createFile.mutationOptions({ onSuccess: finish }))
  const rename = useMutation(trpc.files.rename.mutationOptions({ onSuccess: finish }))
  const pending = create.isPending || rename.isPending
  const disabled = pending || !!error || !name.trim() || destination === source
  const message = error ?? create.error?.message ?? rename.error?.message
  const notice = message && <WindowNotice role="alert" testId="file-name-error" message={message} />
  if (source !== null) {
    return (
      <>
        <InlineName
          label={t("File name")}
          name={name}
          file
          pending={pending}
          onCancel={onCancel}
          onChange={(next) => {
            setName(next)
            rename.reset()
          }}
          onSave={() => {
            if (destination === source) onCancel()
            else if (!disabled)
              rename.mutate({ workspaceId, relPath: source, newRelPath: destination })
          }}
        />
        {notice}
      </>
    )
  }
  return (
    <ConfirmDialog
      testId="file-name-dialog"
      title={t("New file")}
      confirmLabel={t("Create and open")}
      confirmDisabled={disabled}
      pending={pending}
      field={input}
      onCancel={onCancel}
      onConfirm={() => create.mutate({ workspaceId, relPath: destination })}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={fieldId}>{t("File name")}</label>
        <Input
          ref={input}
          id={fieldId}
          value={name}
          disabled={pending}
          placeholder="notes.md"
          className="h-7 text-xs"
          onChange={(event) => {
            setName(event.target.value)
            create.reset()
          }}
        />
      </div>
      {notice}
    </ConfirmDialog>
  )
}
