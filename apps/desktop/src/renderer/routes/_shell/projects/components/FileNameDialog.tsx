import { Button } from "@pi-lab/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { type FormEvent, useEffect, useId, useRef, useState } from "react"
import type { FileTreeEditorTabs } from "../../../../Editor/components/FileTree"
import { useTranslate } from "../../../../i18n/language"
import { useTRPC } from "../../../../trpc/react"

interface FileNameDialogProps {
  workspaceId: string
  source: string | null
  editorTabs?: FileTreeEditorTabs
  onComplete: (relPath: string) => void
  onCancel: () => void
}

/** Name a new workspace file, or rename an existing file in its folder. */
export function FileNameDialog({
  workspaceId,
  source,
  editorTabs,
  onComplete,
  onCancel,
}: FileNameDialogProps) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const [name, setName] = useState(source?.split("/").at(-1) ?? "")
  const folder = source?.slice(0, source.lastIndexOf("/") + 1) ?? ""
  const destination = folder + name.trim()
  const tabs = editorTabs?.tabs ?? []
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
  }, [])
  const finish = ({ relPath }: { relPath: string }) => {
    void queryClient.invalidateQueries({ queryKey: trpc.files.tree.queryKey() })
    void queryClient.invalidateQueries({ queryKey: trpc.files.search.queryKey() })
    void queryClient.invalidateQueries({
      queryKey: trpc.files.read.queryKey({ workspaceId, relPath }),
    })
    onComplete(relPath)
  }
  const create = useMutation(trpc.files.createFile.mutationOptions({ onSuccess: finish }))
  const rename = useMutation(trpc.files.rename.mutationOptions({ onSuccess: finish }))
  const pending = create.isPending || rename.isPending
  const disabled = pending || !!error || !name.trim() || destination === source
  const message = error ?? create.error?.message ?? rename.error?.message
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (disabled) return
    if (source === null) create.mutate({ workspaceId, relPath: destination })
    else rename.mutate({ workspaceId, relPath: source, newRelPath: destination })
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
      <form onSubmit={submit} className="flex flex-col gap-3">
        <h2 id={titleId} className="font-semibold text-sm">
          {source ? t("Rename file") : t("New file")}
        </h2>
        <label className="flex flex-col gap-1 text-xs">
          {t("File name")}
          <input
            ref={input}
            value={name}
            disabled={pending}
            placeholder={source ?? "notes.md"}
            className="rounded-md border border-border bg-background px-2 py-2 text-sm"
            onChange={(event) => {
              setName(event.target.value)
              create.reset()
              rename.reset()
            }}
          />
        </label>
        {message && (
          <p role="alert" className="text-destructive text-xs">
            {message}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
            {t("Cancel")}
          </Button>
          <Button type="submit" disabled={disabled}>
            {source ? t("Rename") : t("Create and open")}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
