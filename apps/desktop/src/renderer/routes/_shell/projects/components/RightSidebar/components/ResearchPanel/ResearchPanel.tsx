import { useQuery } from "@tanstack/react-query"
import { translateKnownError } from "../../../../../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../../../../../i18n/language"
import { useTRPC } from "../../../../../../../trpc/react"
import { DocPanel } from "../DocPanel"

/** Observe the main Markdown path, including files created outside the app. */
export function useMainDocument(workspaceId: string) {
  const trpc = useTRPC()
  return useQuery(
    trpc.projects.getMainDocument.queryOptions(
      { workspaceId },
      { enabled: Boolean(workspaceId), refetchInterval: 5_000 },
    ),
  )
}

/** Render the main Markdown file in the current workspace. */
export function ResearchPanel({ workspaceId }: { workspaceId: string }) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const document = useMainDocument(workspaceId)
  if (document.isPending)
    return <p className="px-4 py-3 text-muted-foreground text-sm">{t("Loading main readme…")}</p>
  if (document.isError)
    return (
      <p role="alert" className="px-4 py-3 text-destructive text-sm">
        {translateKnownError(language, document.error.message)}
      </p>
    )
  const relPath = document.data
  if (!relPath) return null
  return (
    <DocPanel
      workspaceId={workspaceId}
      relPath={relPath}
      testId="panel-research"
      emptyTitle={t("No {path} yet").replace("{path}", relPath)}
      emptyHint={t("Add {path} to the project to see it here.").replace("{path}", relPath)}
    />
  )
}
