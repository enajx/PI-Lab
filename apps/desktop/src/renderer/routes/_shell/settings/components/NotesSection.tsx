import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { Button, Input } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { useTranslate } from "../../../../i18n/language"
import { useDisplayPath } from "../../../../trpc/displayPath"
import { useTRPC, useTRPCClient } from "../../../../trpc/react"
import { SettingsSection } from "./SettingsControls"

/**
 * Notes settings: the default notes folder, where Notes mode saves new notes and
 * which it opens as the vault until the user opens another folder (typed, with
 * `~` for the home folder, or chosen with Choose…).
 */
export function NotesSection() {
  const t = useTranslate()
  const trpc = useTRPC()
  const client = useTRPCClient()
  const queryClient = useQueryClient()
  const display = useDisplayPath()
  const settings = useQuery(trpc.settings.get.queryOptions())
  const editor = settings.data?.editor ?? DEFAULT_EDITOR_SETTINGS
  // The typed folder, or null while it shows the saved one.
  const [draft, setDraft] = useState<string | null>(null)
  const update = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () => {
        setDraft(null)
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
      },
    }),
  )
  const choose = useMutation({
    mutationFn: () => client.system.pickDirectory.mutate(),
    onSuccess: (dir) => {
      if (dir) update.mutate({ notesFolder: display(dir) })
    },
  })
  const error = update.error ?? choose.error

  return (
    <SettingsSection
      testId="settings-section-notes"
      title="Notes"
      description="Choose where Notes mode keeps your notes."
    >
      <div className="flex flex-col gap-2 px-4 py-3 text-sm">
        <span>{t("Default notes folder")}</span>
        <p className="text-muted-foreground text-xs">
          {t(
            "New notes are saved here unless you choose a project or another folder. Notes opens it as the vault until you open another folder.",
          )}
        </p>
        <div className="flex items-center gap-2">
          <Input
            data-testid="settings-notes-folder"
            aria-label={t("Default notes folder")}
            className="font-mono text-xs"
            value={draft ?? editor.notesFolder}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button
            data-testid="settings-notes-folder-save"
            variant="outline"
            size="sm"
            disabled={draft === null || draft.trim() === "" || update.isPending}
            onClick={() => {
              if (draft !== null) update.mutate({ notesFolder: draft.trim() })
            }}
          >
            {t("Save")}
          </Button>
          <Button
            data-testid="settings-notes-folder-choose"
            variant="outline"
            size="sm"
            disabled={choose.isPending || update.isPending}
            onClick={() => choose.mutate()}
          >
            {t("Choose…")}
          </Button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="cursor-text select-text px-4 py-3 text-destructive text-sm">
          {error.message}
        </p>
      ) : null}
    </SettingsSection>
  )
}
