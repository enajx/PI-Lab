import { useQuery } from "@tanstack/react-query"
import { useTranslate } from "../../../../../../i18n/language"
import { WindowNotice } from "../../../../../../notifications/WindowNotice"
import { sourceLabels } from "../../../../../../triggerLabels"
import { useTRPC } from "../../../../../../trpc/react"

/** List enabled routines and routines with a run record for this project. */
export function RoutinesPanel({ projectId }: { projectId: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const result = useQuery(trpc.automations.list.queryOptions({ projectId }, { staleTime: 0 }))

  return (
    <div data-testid="panel-routines" className="min-h-0 flex-1 overflow-y-auto p-2 text-xs">
      {result.isPending ? (
        <p>{t("Loading…")}</p>
      ) : result.isError ? (
        <WindowNotice role="alert" testId="panel-routines-error" message={result.error.message} />
      ) : result.data.length === 0 ? (
        <p className="p-2 text-muted-foreground">{t("No routines yet")}</p>
      ) : (
        <ul className="divide-y divide-border">
          {result.data.map((routine) => {
            const source = routine.trigger?.source
            const schedule =
              source && source !== "time" ? t(sourceLabels[source]) : routine.scheduleSummary
            return (
              <li key={routine.id} className="flex flex-col gap-0.5 px-2 py-1.5">
                <span className="break-words font-medium">{routine.name}</span>
                <span className="text-muted-foreground">
                  {routine.projectId !== projectId
                    ? t("Past runs")
                    : routine.enabled
                      ? schedule
                      : t("Paused")}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
