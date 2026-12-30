import { lazy, Suspense } from "react"
import { useTranslate } from "../../../../i18n/language"
import { useTRPCClient } from "../../../../trpc/react"

/** The app's bundled PDF.js viewer (the one PDF tabs use), loaded on first use. */
const PdfViewer = lazy(() =>
  import("../../../../Editor/components/PdfViewer/PdfViewer").then((module) => ({
    default: module.PdfViewer,
  })),
)

/** A project PDF in the bundled PDF.js viewer, read through `science.analysis.pdf`. */
export function ProjectPdf({
  projectId,
  relPath,
  onMessage,
}: {
  projectId: string
  relPath: string
  /** The viewer's status, e.g. "Loading PDF…" or "Page 2 / 5". */
  onMessage: (message: string) => void
}) {
  const t = useTranslate()
  const client = useTRPCClient()
  return (
    <Suspense
      fallback={<p className="p-4 text-muted-foreground text-xs">{t("Loading PDF viewer…")}</p>}
    >
      <PdfViewer
        source={{
          stat: () => client.science.analysis.pdfStat.query({ projectId, relPath }),
          read: () => client.science.analysis.pdf.query({ projectId, relPath }),
          reverseSync: null,
        }}
        sourceKey={projectId}
        relPath={relPath}
        location={null}
        onSource={() => undefined}
        build={null}
        onMessage={onMessage}
      />
    </Suspense>
  )
}
