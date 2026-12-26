import { Button } from "@pi-lab/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useEffect, useId, useRef, useState } from "react"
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
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const titleId = useId()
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
  useEffect(() => {
    if (source !== null) return
    const node = dialog.current
    if (node?.showModal) node.showModal()
    else node?.setAttribute("open", "")
    const field = input.current
    field?.focus()
    if (field) {
      const dot = field.value.lastIndexOf(".")
      field.setSelectionRange(0, dot > 0 ? dot : field.value.length)
    }
    return () => node?.close?.()
  }, [source])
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
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      className="m-auto w-[min(26rem,90vw)] rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl backdrop:bg-background/45"
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onCancel()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!disabled) create.mutate({ workspaceId, relPath: destination })
        }}
        className="flex flex-col gap-3"
      >
        <h2 id={titleId} className="font-semibold text-sm">
          {t("New file")}
        </h2>
        <label className="flex flex-col gap-1 text-xs">
          {t("File name")}
          <input
            ref={input}
            value={name}
            disabled={pending}
            placeholder="notes.md"
            className="rounded-md border border-border bg-background px-2 py-2 text-sm"
            onChange={(event) => {
              setName(event.target.value)
              create.reset()
            }}
          />
        </label>
        {notice}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
            {t("Cancel")}
          </Button>
          <Button type="submit" disabled={disabled}>
            {t("Create and open")}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
