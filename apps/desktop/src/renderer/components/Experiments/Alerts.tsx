import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Plus, Trash2 } from "lucide-react"
import { useId, useState } from "react"
import type { ExperimentAlerts } from "../../../shared/experimentAlerts"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import { useTranslate } from "../../i18n/language"
import { WindowNotice } from "../../notifications/WindowNotice"
import { useTRPC } from "../../trpc/react"

const field = "h-8 min-w-0 rounded-md border border-border bg-background px-2 text-xs"
const events = [
  ["completed", "Run completed"],
  ["failed", "Run failed"],
  ["stalled", "Run stalled"],
] as const

/** One opt-in policy applies to all experiments in this project. */
export function Alerts({ projectId, item }: { projectId: string; item: ExperimentItem }) {
  const t = useTranslate()
  const api = useTRPC().science.experiments
  const client = useQueryClient()
  const list = useId()
  const query = api.alerts.queryOptions({ projectId })
  const saved = useQuery(query)
  const [draft, setDraft] = useState<ExperimentAlerts | null>(null)
  const save = useMutation(
    api.saveAlerts.mutationOptions({
      onSuccess: (settings) => {
        client.setQueryData(query.queryKey, settings)
        setDraft(null)
      },
    }),
  )
  const settings = draft ?? saved.data
  if (!settings)
    return saved.isError ? (
      <WindowNotice role="alert" message={saved.error.message} />
    ) : (
      <p>{t("Loading…")}</p>
    )
  const names = [
    ...new Set(item.runs.flatMap((run) => run.metrics.map((metric) => metric.name))),
  ].sort()
  const update = (next: ExperimentAlerts) => {
    save.reset()
    setDraft(next)
  }
  const rules = settings.rules
  const replace = (index: number, rule: ExperimentAlerts["rules"][number]) =>
    update({ ...settings, rules: rules.map((old, i) => (index === i ? rule : old)) })
  return (
    <form
      className="mx-auto grid max-w-2xl gap-5 p-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate({ projectId, settings })
      }}
    >
      <header className="grid gap-1">
        <h2 className="font-medium">{t("Project alerts")}</h2>
        <p className="text-muted-foreground text-xs">
          {t(
            "Applies to every experiment in this project. Each alert fires once per run. Changes to the experiment index alone never trigger alerts.",
          )}
        </p>
      </header>
      <fieldset disabled={save.isPending} className="grid min-w-0 gap-4">
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {events.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={settings[key]}
                onChange={(event) => update({ ...settings, [key]: event.target.checked })}
              />
              {t(label)}
            </label>
          ))}
        </div>
        <div className="grid gap-2 border-y border-border py-4">
          <h3 className="font-medium text-xs">{t("Metric thresholds")}</h3>
          <p className="text-muted-foreground text-xs">
            {t(
              "Each check uses the latest recorded value. Choose a metric from this experiment or enter its exact name.",
            )}
          </p>
          <datalist id={list}>
            {names.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          {rules.map((rule, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: All fields are controlled and the rows do not hold private state.
            <div key={index} className="flex flex-wrap items-center gap-2">
              <input
                className={`${field} w-32 flex-1`}
                aria-label={t("Metric")}
                placeholder={t("Metric")}
                list={list}
                required
                pattern=".*\S.*"
                value={rule.metric}
                onChange={(event) => replace(index, { ...rule, metric: event.target.value })}
              />
              <select
                className={field}
                aria-label={t("Condition")}
                value={rule.op}
                onChange={(event) => {
                  const op = event.target.value
                  replace(
                    index,
                    op === "nan"
                      ? { metric: rule.metric, op, value: null }
                      : {
                          metric: rule.metric,
                          op: op === "above" ? "above" : "below",
                          value: rule.value ?? 0,
                        },
                  )
                }}
              >
                <option value="above">{t("Above")}</option>
                <option value="below">{t("Below")}</option>
                <option value="nan">{t("Is NaN")}</option>
              </select>
              {rule.op !== "nan" && (
                <input
                  className={`${field} w-24`}
                  aria-label={t("Threshold")}
                  type="number"
                  step="any"
                  required
                  value={Number.isNaN(rule.value) ? "" : rule.value}
                  onChange={(event) =>
                    replace(index, { ...rule, value: event.target.valueAsNumber })
                  }
                />
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t("Remove threshold")}
                onClick={() => update({ ...settings, rules: rules.filter((_, i) => i !== index) })}
              >
                <Trash2 className="size-3.5" aria-hidden />
              </Button>
            </div>
          ))}
          <Button
            className="justify-self-start"
            type="button"
            variant="outline"
            size="sm"
            disabled={rules.length >= 32}
            onClick={() =>
              update({
                ...settings,
                rules: [...rules, { metric: names[0] ?? "", op: "above", value: 0 }],
              })
            }
          >
            <Plus className="size-3.5" aria-hidden />
            {t("Add threshold")}
          </Button>
        </div>
        <div className="flex items-center justify-end gap-3">
          {save.isSuccess && (
            <span className="text-muted-foreground text-xs" role="status">
              {t("Alerts saved")}
            </span>
          )}
          <Button type="submit" size="sm" disabled={!draft}>
            {t("Save alerts")}
          </Button>
        </div>
      </fieldset>
      {save.error && <WindowNotice role="alert" message={save.error.message} />}
    </form>
  )
}
