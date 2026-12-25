import { useQuery } from "@tanstack/react-query"
import { useTranslate } from "../../../../../../i18n/language"
import { useTRPC } from "../../../../../../trpc/react"

/** Open recently modified project figures and reports through the workspace editor. */
export function ArtefactsPanel({
  workspaceId,
  onOpenFile,
}: {
  workspaceId: string
  onOpenFile: (path: string) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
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
          {result.data.paths.map((path) => (
            <button
              type="button"
              key={path}
              title={path}
              className="block w-full truncate rounded px-2 py-1.5 text-left hover:bg-accent"
              onClick={() => onOpenFile(path)}
            >
              {path}
            </button>
          ))}
        </>
      )}
    </div>
  )
}
