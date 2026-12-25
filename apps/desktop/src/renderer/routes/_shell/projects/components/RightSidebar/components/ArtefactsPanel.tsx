import { useMutation, useQuery } from "@tanstack/react-query"
import { useTranslate } from "../../../../../../i18n/language"
import { useTRPC } from "../../../../../../trpc/react"

/** Open PDFs and SVGs in the editor. Reveal binary media in Finder. */
export function ArtefactsPanel({
  workspaceId,
  onOpenFile,
}: {
  workspaceId: string
  onOpenFile: (path: string) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const reveal = useMutation(trpc.files.reveal.mutationOptions())
  const result = useQuery(trpc.files.artefacts.queryOptions({ workspaceId }, { staleTime: 0 }))
  return (
    <div data-testid="panel-artefacts" className="min-h-0 flex-1 overflow-y-auto p-2 text-xs">
      {result.isPending ? (
        <p>{t("Loading…")}</p>
      ) : result.isError ? (
        <p role="alert">{result.error.message}</p>
      ) : (
        <>
          {result.data.partial && <p role="alert">{t("Some project files could not be read.")}</p>}
          {result.data.paths.length === 0 && (
            <p className="p-2 text-muted-foreground">{t("No figures or reports found.")}</p>
          )}
          {reveal.isError && <p role="alert">{reveal.error.message}</p>}
          {result.data.paths.map((path) => {
            const inEditor = /\.(pdf|svg)$/i.test(path)
            return (
              <button
                type="button"
                key={path}
                title={inEditor ? path : `${t("Reveal in Finder")} · ${path}`}
                className="block w-full truncate rounded px-2 py-1.5 text-left hover:bg-accent"
                onClick={() =>
                  inEditor ? onOpenFile(path) : reveal.mutate({ workspaceId, relPath: path })
                }
              >
                {path}
              </button>
            )
          })}
        </>
      )}
    </div>
  )
}
