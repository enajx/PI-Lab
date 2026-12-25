import { Button } from "@pi-lab/ui"
import { type FormEvent, useId, useState } from "react"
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
  const titleId = useId()
  const [dir, setDir] = useState(current ? displayPath(current) : "")
  const [error, setError] = useState<string | null>(null)
  /** Open `folder`; the default notes folder is stored as "" so the vault follows later changes to it. */
  const openFolder = (folder: string) => {
    const isDefault =
      defaultFolder !== null && (folder === defaultFolder || folder === displayPath(defaultFolder))
    onOpen(isDefault ? "" : folder)
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    openFolder(dir.trim())
  }
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-background/45 pt-[12vh] backdrop-blur-[1px]">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="open-vault-dialog"
        onSubmit={submit}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose()
        }}
        className="flex w-[min(30rem,calc(100vw-2rem))] flex-col gap-4 rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl"
      >
        <div>
          <h2 id={titleId} className="font-semibold text-sm">
            {t("Open vault")}
          </h2>
          <p className="mt-1 text-muted-foreground text-xs">
            {t(
              "Open a folder where you keep notes that are useful across projects, such as an Obsidian vault. Leave it empty for the default notes folder.",
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            data-testid="open-vault-path"
            // biome-ignore lint/a11y/noAutofocus: the dialog must take the keys from the note editor behind it.
            autoFocus
            aria-label={t("Folder")}
            placeholder="~/Notes"
            value={dir}
            onChange={(event) => setDir(event.target.value)}
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-2 text-sm outline-none focus:border-ring"
          />
          {pickFolder ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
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
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button type="submit" data-testid="open-vault-submit">
            {t("Open")}
          </Button>
        </div>
      </form>
    </div>
  )
}
