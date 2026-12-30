import { useMutation, useQuery } from "@tanstack/react-query"
import { List, Maximize2 } from "lucide-react"
import { isHtmlPath } from "../../../../../../components/HtmlPreview"
import { FILE_DRAG_TYPE } from "../../../../../../Editor/fileDrag"
import { useTranslate } from "../../../../../../i18n/language"
import { useMachineScope } from "../../../../../../machines/machines"
import { WindowNotice } from "../../../../../../notifications/WindowNotice"
import { useLargeArtefactThumbnails } from "../../../../../../preferences/preferences"
import { desktopIpc } from "../../../../../../trpc/client"
import { useTRPC } from "../../../../../../trpc/react"
import { type Artefact, ArtefactThumbnail } from "./ArtefactThumbnail"

/** Open pages beside this list and other reports in the current editor. Reveal or download other files from their own workspace. */
export function ArtefactsPanel({
  workspaceId,
  onOpenFile,
  onOpenPage,
}: {
  workspaceId: string
  onOpenFile: (path: string) => void
  onOpenPage: (path: string) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const machineId = useMachineScope()?.machineId
  const [large, setLarge] = useLargeArtefactThumbnails()
  const toggleLabel = large ? t("Compact thumbnails") : t("Large thumbnails")
  const ToggleIcon = large ? List : Maximize2
  const reveal = useMutation(trpc.files.reveal.mutationOptions())
  const download = useMutation({
    mutationFn: (input: { machineId: string; workspaceId: string; relPath: string }) =>
      desktopIpc().desktop.machines.download.mutate(input),
  })
  const action = machineId ? download : reveal
  const result = useQuery(
    trpc.files.artefacts.queryOptions({ workspaceId }, { staleTime: 0, refetchInterval: 15_000 }),
  )
  // Older remote servers list only paths in the current workspace.
  const entries: Artefact[] =
    result.data?.entries ??
    result.data?.paths.map((relPath) => ({
      workspaceId,
      relPath,
      mtimeMs: 0,
      worktree: null,
      size: 0,
    })) ??
    []
  return (
    <div data-testid="panel-artefacts" className="min-h-0 flex-1 overflow-y-auto p-2 text-xs">
      {result.isPending ? (
        <p>{t("Loading…")}</p>
      ) : result.isError ? (
        <WindowNotice role="alert" testId="panel-artefacts-error" message={result.error.message} />
      ) : (
        <>
          {result.data.partial && (
            <WindowNotice
              role="alert"
              testId="panel-artefacts-partial"
              message={t("Some project files could not be read.")}
            />
          )}
          {entries.length === 0 ? (
            <p className="p-2 text-muted-foreground">{t("No figures or reports found.")}</p>
          ) : (
            <div className="flex items-center justify-between px-1 pb-1">
              <span className="font-medium text-muted-foreground">
                {t("Artefacts")} · {entries.length}
              </span>
              <button
                type="button"
                title={toggleLabel}
                aria-label={toggleLabel}
                className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() => setLarge(!large)}
              >
                <ToggleIcon className="size-4" />
              </button>
            </div>
          )}
          {action.isError && (
            <WindowNotice
              role="alert"
              testId="panel-artefacts-reveal-error"
              message={action.error.message}
              key={action.submittedAt}
            />
          )}
          {entries.map((entry) => {
            const { workspaceId: source, relPath, worktree } = entry
            const page = source === workspaceId && isHtmlPath(relPath)
            const inEditor = page || (source === workspaceId && /\.(pdf|svg)$/i.test(relPath))
            const label = worktree ? `${worktree} · ${relPath}` : relPath
            const slash = relPath.lastIndexOf("/")
            const context = [worktree, relPath.substring(0, slash)].filter(Boolean).join(" · ")
            return (
              <button
                type="button"
                key={`${source}:${relPath}`}
                title={
                  inEditor
                    ? label
                    : `${machineId ? t("Download") : t("Reveal in Finder")} · ${label}`
                }
                aria-label={label}
                className={`flex w-full gap-2 rounded p-1 text-left hover:bg-accent ${large ? "flex-col pb-3" : "items-center"}`}
                // Drag a file into the central panel to open it in a split.
                draggable={inEditor}
                onDragStart={(event) => {
                  event.dataTransfer.setData(FILE_DRAG_TYPE, relPath)
                  event.dataTransfer.effectAllowed = "copyMove"
                }}
                onClick={() => {
                  if (page) onOpenPage(relPath)
                  else if (inEditor) onOpenFile(relPath)
                  else if (machineId) download.mutate({ machineId, workspaceId: source, relPath })
                  else reveal.mutate({ workspaceId: source, relPath })
                }}
              >
                <ArtefactThumbnail entry={entry} large={large} />
                <span className="min-w-0">
                  <span className="block truncate">{relPath.slice(slash + 1)}</span>
                  {context && (
                    <span className="block truncate text-muted-foreground">{context}</span>
                  )}
                </span>
              </button>
            )
          })}
        </>
      )}
    </div>
  )
}
