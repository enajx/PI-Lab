import { useMutation, useQuery } from "@tanstack/react-query"
import { FileText } from "lucide-react"
import type { ArtifactWindow } from "../../shared/threadArtifacts"
import { useTranslate } from "../i18n/language"
import { useMachineScope } from "../machines/machines"
import { WindowNotice } from "../notifications/WindowNotice"
import { desktopIpc } from "../trpc/client"
import { useTRPC } from "../trpc/react"

type Thread = Pick<ArtifactWindow, "projectId" | "sessionId" | "childId">

function ArtifactThumbnail({ thread, relPath }: { thread: Thread; relPath: string }) {
  const trpc = useTRPC()
  const query = useQuery({
    ...trpc.sessions.threadArtifactPreview.queryOptions({
      ...thread,
      relPath,
      load: false,
      dataset: null,
    }),
    staleTime: 15_000,
  })
  const preview = query.data?.preview
  return preview?.type === "image" ? (
    <img
      src={preview.dataUrl}
      alt=""
      className="size-9 shrink-0 rounded border border-border object-contain"
    />
  ) : (
    <FileText aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
  )
}

/** Artifacts recorded by the selected thread, with recent image previews. */
export function ThreadArtifacts(thread: Thread) {
  const t = useTranslate()
  const trpc = useTRPC()
  const machineId = useMachineScope()?.machineId ?? null
  const list = useQuery({
    ...trpc.sessions.threadArtifacts.queryOptions(thread),
    refetchInterval: 15_000,
  })
  const open = useMutation({
    mutationFn: (input: ArtifactWindow) => desktopIpc().desktop.openArtifactWindow.mutate(input),
  })
  if (list.error)
    return (
      <WindowNotice role="alert" testId="thread-artifacts-error" message={list.error.message} />
    )
  if (!list.data?.length) return null
  const thumbnails = new Set(
    list.data
      .filter(({ kind }) => kind === "image")
      .slice(0, 4)
      .map(({ relPath }) => relPath),
  )
  return (
    <section aria-label={t("Artefacts")} className="space-y-1 border-b border-border p-2 text-xs">
      <h3 className="font-medium">{t("Artefacts")}</h3>
      {open.error ? (
        <WindowNotice
          role="alert"
          testId="thread-artifact-open-error"
          message={open.error.message}
        />
      ) : null}
      <ul className="max-h-44 space-y-1 overflow-auto">
        {list.data.map(({ relPath }) => (
          <li key={relPath} className="flex items-center gap-2">
            <button
              type="button"
              title={relPath}
              className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1 text-left hover:bg-accent"
              onClick={() => open.mutate({ ...thread, relPath, machineId, showContext: false })}
            >
              {thumbnails.has(relPath) ? (
                <ArtifactThumbnail thread={thread} relPath={relPath} />
              ) : (
                <FileText aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">{relPath}</span>
            </button>
            <button
              type="button"
              title={relPath}
              className="shrink-0 rounded px-1.5 py-1 text-muted-foreground hover:bg-accent"
              onClick={() => open.mutate({ ...thread, relPath, machineId, showContext: true })}
            >
              {t("Show artifact context")}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
