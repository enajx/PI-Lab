import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Plus, Trash2 } from "lucide-react"
import { useState } from "react"
import type { ExperimentAlerts } from "../../../shared/experimentAlerts"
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
export function Alerts({ projectId }: { projectId: string }) {
  const t = useTranslate()
  const api = useTRPC().science.experiments
  const client = useQueryClient()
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
  const update = (next: ExperimentAlerts) => {
    save.reset()
    setDraft(next)
  }
  const rules = settings.rules
  const replace = (index: number, rule: ExperimentAlerts["rules"][number]) =>
    update({ ...settings, rules: rules.map((old, i) => (index === i ? rule : old)) })
  return (
    <form
      className="grid gap-2 border-t border-border p-1.5 text-xs"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate({ projectId, settings })
      }}
    >
      <h3 className="font-medium">{t("Alerts")}</h3>
      <fieldset disabled={save.isPending} className="grid min-w-0 gap-2">
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {events.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={settings[key]}
                onChange={(event) => update({ ...settings, [key]: event.target.checked })}
              />
              {t(label)}
            </label>
          ))}
        </div>
        <div className="grid gap-2">
          {rules.map((rule, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: All fields are controlled and the rows do not hold private state.
            <div key={index} className="flex flex-wrap items-center gap-2">
              <input
                className={`${field} w-32 flex-1`}
                aria-label={t("Metric")}
                placeholder={t("Metric")}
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
                rules: [...rules, { metric: "", op: "above", value: 0 }],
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
