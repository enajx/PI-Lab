import { classifyAnalysisArtifact } from "@pi-lab/shared"
import { useNavigate } from "@tanstack/react-router"
import { ChartLine, Database, FileSpreadsheet } from "lucide-react"
import type { ExperimentRun } from "../../../shared/experimentPanel"
import { useTranslate } from "../../i18n/language"
import { useMachineScope } from "../../machines/machines"
import { useShowAnalysisSection } from "../../preferences/preferences"

interface RunFilesProps {
  projectId: string
  item: { runs: Pick<ExperimentRun, "name" | "files">[] }
  onClose: () => void
}

/** Use Analysis for the selected file, keeping its project and machine when navigating. */
export function RunFiles({ projectId, item, onClose }: RunFilesProps) {
  const t = useTranslate()
  const navigate = useNavigate()
  const machineId = useMachineScope()?.machineId
  const [enabled] = useShowAnalysisSection()
  if (!enabled)
    return (
      <p className="text-muted-foreground text-sm">
        {t("Enable Analysis in Settings > Sections to open run files.")}
      </p>
    )

  const open = (file: string) => {
    void navigate({
      to: "/science/analysis",
      search: { projectId, file, ...(machineId ? { machineId } : {}) },
    })
    onClose()
  }
  const runs = item.runs.map(({ name, files }) => ({
    name,
    files: files?.filter((file) => classifyAnalysisArtifact(file, "file") !== null) ?? [],
  }))
  return (
    <section className="flex min-w-0 flex-col gap-3 text-xs">
      <h3 className="flex items-center gap-1.5 text-sm font-medium">
        <ChartLine className="size-4" aria-hidden />
        {t("Open in Analysis")}
      </h3>
      {!runs.length && <p className="text-muted-foreground">{t("No runs recorded yet.")}</p>}
      {runs.map(({ name, files }) => (
        <div key={name}>
          <h4 className="mb-1 break-all font-medium">{name}</h4>
          {files.length === 0 ? (
            <span className="text-muted-foreground">
              {t("No files available in Analysis for this run.")}
            </span>
          ) : (
            <div className="divide-y divide-border overflow-hidden rounded-md border border-border">
              {files.map((file) => {
                const Icon = /\.(sqlite3?|db)$/i.test(file) ? Database : FileSpreadsheet
                return (
                  <button
                    key={file}
                    type="button"
                    aria-label={`${t("Open in Analysis")}: ${file}`}
                    onClick={() => open(file)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted"
                  >
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 break-all font-mono">{file}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      ))}
    </section>
  )
}
