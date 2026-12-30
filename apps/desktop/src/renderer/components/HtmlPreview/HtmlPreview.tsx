import { useQuery } from "@tanstack/react-query"
import { translateKnownError } from "../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../i18n/language"
import { WindowNotice } from "../../notifications/WindowNotice"
import { InteractivePreview } from "../../routes/_shell/science/components/ScienceAnalysis/components/AnalysisPreview/AnalysisPreview"
import { useTRPC } from "../../trpc/react"

/** How often a shown page checks its file for changes. */
const FILE_CHECK_MS = 1_000

/** Whether the file is a web page that can be shown rendered. */
export function isHtmlPath(relPath: string): boolean {
  return /\.html?$/i.test(relPath)
}

/**
 * A project's HTML file as a rendered page, through the same preview as Analysis
 * reports. It loads again when the file on disk changes. Files the page loads
 * (styles, images) are read again with it, but a change to them alone is not noticed.
 */
export function HtmlPreview({
  projectId,
  workspaceId,
  relPath,
  shown,
  unsaved,
}: {
  projectId: string
  /** The project's main workspace: the preview reads from the project folder. */
  workspaceId: string
  relPath: string
  /** Whether the page is on screen; a hidden one does not check its file. */
  shown: boolean
  /** The editor has changes that are not in the file yet. */
  unsaved: boolean
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const stat = useQuery(
    trpc.files.stat.queryOptions(
      { workspaceId, relPath },
      { staleTime: 0, refetchInterval: shown ? FILE_CHECK_MS : false },
    ),
  )
  if (stat.isPending) return null
  return (
    <div data-testid="html-preview" className="flex min-h-0 flex-1 flex-col">
      {stat.error ? (
        <WindowNotice
          role="alert"
          testId="html-preview-error"
          message={translateKnownError(language, stat.error.message)}
        />
      ) : null}
      {unsaved ? (
        <p role="status" className="shrink-0 px-3 py-1 text-muted-foreground text-xs">
          {t("The preview shows the saved file, without your unsaved changes.")}
        </p>
      ) : null}
      {stat.data?.exists === false ? (
        <p role="status" className="p-3 text-muted-foreground text-xs">
          {t("Waiting for file to reappear.")}
        </p>
      ) : stat.data ? (
        <div className="min-h-0 flex-1">
          <InteractivePreview
            key={relPath}
            projectId={projectId}
            relPath={relPath}
            kind="report"
            version={`${stat.data.mtimeMs}:${stat.data.size}`}
          />
        </div>
      ) : null}
    </div>
  )
}
