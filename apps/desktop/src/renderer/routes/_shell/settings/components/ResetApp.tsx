import { Button } from "@pi-lab/ui"
import { useMutation, useQuery } from "@tanstack/react-query"
import {
  drainFileOperations,
  SHUTDOWN_DRAIN_MS,
} from "../../../../Editor/hooks/useEditorBuffers/fileOperations"
import { useTranslate } from "../../../../i18n/language"
import { localServerOff } from "../../../../machines/localServer"
import { useMachines, useRemoteProjects } from "../../../../machines/machines"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { projectsHaveDrafts } from "../../../../preferences/resetAlphaPreferences"
import { readDirtyQuickBuffers, readUntitledDraft } from "../../../../QuickEditor/quickEditorState"
import { useTRPC } from "../../../../trpc/react"
import { workspaceRecovery } from "../../projects/-workspaceState"

/** Confirm in the desktop app, even when Settings is showing a remote project. */
export function ResetApp() {
  const t = useTranslate()
  const trpc = useTRPC()
  const localOff = localServerOff()
  const local = useQuery({ ...trpc.projects.list.queryOptions(), enabled: !localOff })
  const remote = useRemoteProjects(useMachines(false) ?? [])
  const reset = useMutation({
    mutationFn: async () => {
      await drainFileOperations(SHUTDOWN_DRAIN_MS)
      const recovery = workspaceRecovery()
      recovery.flush()
      const ids = [...(local.data ?? []), ...remote.flatMap((machine) => machine.projects)].map(
        (project) => project.id,
      )
      if (
        recovery.affected(true).length ||
        projectsHaveDrafts(ids, recovery) ||
        readDirtyQuickBuffers().length ||
        readUntitledDraft()
      ) {
        throw new Error(t("Save or close your drafts before resetting PI Lab."))
      }
      const request = window.piLab?.shutdown.resetApp
      if (!request) throw new Error(t("Open Settings in the desktop app to reset PI Lab."))
      const reason = await request()
      if (reason) throw new Error(reason)
    },
  })
  return (
    <div className="flex items-center justify-between gap-4 border-t border-border px-4 py-3">
      <p className="text-muted-foreground text-xs">
        {t(
          "Start fresh with default settings and an empty project list. PI Lab keeps a local backup and leaves project files in place.",
        )}
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="shrink-0 text-destructive"
        onClick={() => reset.mutate()}
        disabled={reset.isPending || (!localOff && local.isPending)}
      >
        {t("Reset PI Lab")}
      </Button>
      {reset.error ? (
        <WindowNotice role="alert" message={reset.error.message} testId="reset-app-error" />
      ) : null}
    </div>
  )
}
