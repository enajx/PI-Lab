import { Button } from "@pi-lab/ui"
import { useRef, useState } from "react"
import { ConfirmDialog } from "../components/ConfirmDialog"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"

/**
 * Open a folder of notes as the vault (for example an Obsidian vault). On this
 * Mac the folder is chosen with Choose… or typed; on another machine it is typed
 * (a full path, or one starting with `~`). An empty path goes back to the
 * default notes folder.
 */
export function OpenVaultDialog({
  current,
  defaultFolder,
  pickFolder,
  displayPath,
  onClose,
  onOpen,
}: {
  current: string | null
  /** The default notes folder (full path), or null while it loads. */
  defaultFolder: string | null
  pickFolder: (() => Promise<string | null>) | null
  displayPath: (path: string) => string
  onClose: () => void
  /** The folder to open, or "" for the default notes folder. */
  onOpen: (dir: string) => void
}) {
  const t = useTranslate()
  const field = useRef<HTMLInputElement>(null)
  const [dir, setDir] = useState(current ? displayPath(current) : "")
  const [error, setError] = useState<string | null>(null)
  /** Open `folder`; the default notes folder is stored as "" so the vault follows later changes to it. */
  const openFolder = (folder: string) => {
    const isDefault =
      defaultFolder !== null && (folder === defaultFolder || folder === displayPath(defaultFolder))
    onOpen(isDefault ? "" : folder)
  }
  return (
    <ConfirmDialog
      testId="open-vault-dialog"
      title={t("Open vault")}
      body={t(
        "Open a folder where you keep notes that are useful across projects, such as an Obsidian vault. Leave it empty for the default notes folder.",
      )}
      confirmLabel={t("Open")}
      confirmTestId="open-vault-submit"
      wide
      pending={false}
      field={field}
      onCancel={onClose}
      onConfirm={() => openFolder(dir.trim())}
    >
      <div className="flex items-center gap-2">
        <input
          data-testid="open-vault-path"
          ref={field}
          aria-label={t("Folder")}
          placeholder="~/Notes"
          value={dir}
          onChange={(event) => setDir(event.target.value)}
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-ring"
        />
        {pickFolder ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2.5"
            data-testid="open-vault-choose"
            onClick={() =>
              void pickFolder().then(
                (picked) => {
                  if (picked) openFolder(picked)
                },
                (cause: Error) => setError(cause.message),
              )
            }
          >
            {t("Choose…")}
          </Button>
        ) : null}
      </div>
      {error ? (
        <WindowNotice
          role="alert"
          testId="open-vault-error"
          onDismiss={() => setError(null)}
          message={error}
        />
      ) : null}
    </ConfirmDialog>
  )
}
