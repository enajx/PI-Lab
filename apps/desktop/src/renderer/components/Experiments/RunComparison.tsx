import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Pencil } from "lucide-react"
import { useState } from "react"
import type { ExperimentItem, ExperimentRun } from "../../../shared/experimentPanel"
import { workDuration } from "../../Chat/promptButtons"
import { useTranslate } from "../../i18n/language"
import { WindowNotice } from "../../notifications/WindowNotice"
import { useTRPC } from "../../trpc/react"
import { usePanelInput } from "./panelInput"

const field =
  "min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground focus-visible:ring-1 focus-visible:ring-ring"
const cell =
  "max-w-72 border-b border-border px-3 py-2 align-top whitespace-pre-wrap [overflow-wrap:anywhere]"
const header = "sticky top-0 z-10 bg-muted text-left font-medium text-muted-foreground"
type Draft = { run: string; tags: string; note: string }

/** Keep an absent key distinct from an empty string. Compare the complete saved values. */
function ParameterTable({ runs }: { runs: ExperimentRun[] }) {
  const t = useTranslate()
  const [filter, setFilter] = useState("")
  const [differences, setDifferences] = useState(false)
  const term = filter.trim().toLowerCase()
  const keys = new Set(runs.flatMap((run) => Object.keys(run.config ?? {})))
  const rows = [...keys]
    .filter((key) => key.toLowerCase().includes(term))
    .sort()
    .map((key) => {
      const values = runs.map(({ config }) =>
        config && Object.hasOwn(config, key) ? config[key] : undefined,
      )
      return { key, values, different: values.some((value) => value !== values[0]) }
    })
    .filter((row) => !differences || row.different)

  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="mr-auto text-[13px] font-medium">
          {t("Configuration")}{" "}
          <span className="text-muted-foreground">
            · {runs.length} {t("selected")}
          </span>
        </h3>
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={differences}
            onChange={(e) => setDifferences(e.target.checked)}
          />
          {t("Differences only")}
        </label>
        <input
          type="search"
          className={field}
          aria-label={t("Filter parameters")}
          placeholder={t("Filter parameters")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <div className="max-h-[40vh] overflow-auto rounded-md border border-border">
        <table className="w-full text-left tabular-nums" data-testid="comparison-config">
          <thead className={header}>
            <tr>
              <th className={cell}>{t("Parameter")}</th>
              {runs.map((run) => (
                <th className={cell} key={run.name}>
                  {run.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="hover:bg-muted/30">
                <th
                  scope="row"
                  className={`${cell} sticky left-0 bg-background text-left font-medium`}
                >
                  {row.key}
                </th>
                {runs.map((run, i) => (
                  <td
                    key={run.name}
                    className={`${cell} min-w-24 font-mono ${row.values[i] !== row.values[0] ? "bg-primary/10 font-semibold" : ""}`}
                  >
                    {row.values[i] === undefined ? (
                      <span className="text-muted-foreground" title={t("Missing")}>
                        –
                      </span>
                    ) : (
                      row.values[i] || '""'
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <p className="p-3 text-muted-foreground">
            {!runs.length
              ? t("Select runs to compare.")
              : !keys.size
                ? t("No configuration recorded for the selected runs.")
                : differences
                  ? t("No differences match this filter.")
                  : t("No matching parameters.")}
          </p>
        )}
      </div>
    </section>
  )
}

/** Compare the selected runs and keep each run's tags and note with the results. */
export function RunComparison({ projectId, item }: { projectId: string; item: ExperimentItem }) {
  const t = useTranslate()
  const api = useTRPC().science.experiments
  const client = useQueryClient()
  const input = { ...usePanelInput(projectId), id: item.id }
  const [draft, setDraft] = useState<Draft | null>(null)
  const [filter, setFilter] = useState("")
  // Follow incoming runs until the user makes an explicit selection.
  const [selection, setSelected] = useState<Set<string> | null>(null)
  const selected = selection ?? new Set(item.runs.slice(0, 12).map((run) => run.name))
  const annotations = useQuery(
    api.annotations.queryOptions(input, { enabled: item.runs.length > 0, retry: false }),
  )
  const save = useMutation(
    api.saveAnnotation.mutationOptions({
      onSuccess: (data, variables) => {
        client.setQueryData(
          api.annotations.queryKey({
            projectId: variables.projectId,
            id: variables.id,
            relPath: variables.relPath,
            defaultResultsFolder: variables.defaultResultsFolder,
          }),
          data,
        )
        setDraft(null)
      },
    }),
  )
  const notes = new Map(annotations.data?.map((note) => [note.run, note]))
  const term = filter.trim().toLowerCase()
  const visible = item.runs.filter((run) => {
    const annotation = notes.get(run.name)
    return (
      !term ||
      [run.name, run.status, annotation?.note, ...(annotation?.tags ?? [])].some((text) =>
        text?.toLowerCase().includes(term),
      )
    )
  })
  const compared = item.runs.filter((run) => selected.has(run.name))
  if (!item.runs.length)
    return <p className="p-3 text-xs text-muted-foreground">{t("No runs recorded yet.")}</p>
  return (
    <div className="flex min-w-0 flex-col gap-4 text-xs" data-testid="run-comparison">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            className={`${field} mr-auto grow`}
            type="search"
            aria-label={t("Filter runs")}
            placeholder={t("Search runs, status, tags or notes")}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => setSelected(new Set(visible.map((run) => run.name)))}
          >
            {t("Select visible")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            {t("Clear selection")}
          </Button>
        </div>
        {annotations.error && (
          <WindowNotice
            role="alert"
            message={annotations.error.message}
            action={
              <Button size="sm" onClick={() => void annotations.refetch()}>
                {t("Retry")}
              </Button>
            }
          />
        )}
        <div className="max-h-[30vh] overflow-auto rounded-md border border-border">
          <table className="w-full text-left tabular-nums">
            <thead className={header}>
              <tr>
                {[t("Run"), t("Status"), t("Duration"), t("Result"), t("Tags and notes")].map(
                  (title) => (
                    <th key={title} className={cell}>
                      {title}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {visible.map((run) => {
                const note = notes.get(run.name)
                const editLabel = `${t("Edit tags and note for")} ${run.name}`
                return (
                  <tr key={run.name} className="hover:bg-muted/30">
                    <th scope="row" className={`${cell} font-medium`}>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          aria-label={`${t("Compare")} ${run.name}`}
                          checked={selected.has(run.name)}
                          onChange={(e) => {
                            const next = new Set(selected)
                            if (e.target.checked) next.add(run.name)
                            else next.delete(run.name)
                            setSelected(next)
                          }}
                        />
                        {run.name}
                      </label>
                    </th>
                    <td className={cell}>{run.status || "–"}</td>
                    <td className={cell}>
                      {run.duration != null ? workDuration(run.duration * 1000) : "–"}
                    </td>
                    <td className={cell}>{run.result || "–"}</td>
                    <td className={`${cell} min-w-36 py-1`}>
                      <div className="flex items-center gap-2">
                        <div className="min-w-0 grow">
                          {note?.tags.map((tag) => (
                            <span
                              className="mr-1 inline-block rounded bg-muted px-1.5 py-0.5"
                              key={tag}
                            >
                              {tag}
                            </span>
                          ))}
                          {note?.note && (
                            <p className="line-clamp-2 text-muted-foreground" title={note.note}>
                              {note.note}
                            </p>
                          )}
                        </div>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-6"
                          title={editLabel}
                          aria-label={editLabel}
                          disabled={!annotations.isSuccess || draft !== null}
                          onClick={() => {
                            save.reset()
                            setDraft({
                              run: run.name,
                              tags: note?.tags.join(", ") ?? "",
                              note: note?.note ?? "",
                            })
                          }}
                        >
                          <Pencil className="size-3" aria-hidden />
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!visible.length && <p className="p-3 text-muted-foreground">{t("No matching runs.")}</p>}
        </div>
        {draft && (
          <form
            className="grid gap-2 rounded-md border border-border p-3"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate({
                ...input,
                run: draft.run,
                tags: draft.tags
                  .split(",")
                  .map((tag) => tag.trim())
                  .filter(Boolean),
                note: draft.note,
              })
            }}
          >
            <strong className="font-medium">{draft.run}</strong>
            <label className="grid gap-1">
              {t("Tags (comma-separated)")}
              <input
                className={field}
                value={draft.tags}
                disabled={save.isPending}
                onChange={(e) => setDraft({ ...draft, tags: e.target.value })}
              />
            </label>
            <label className="grid gap-1">
              {t("Note")}
              <textarea
                className={field}
                rows={2}
                maxLength={16384}
                value={draft.note}
                disabled={save.isPending}
                onChange={(e) => setDraft({ ...draft, note: e.target.value })}
              />
            </label>
            {save.error && <WindowNotice role="alert" message={save.error.message} />}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={save.isPending}
                onClick={() => setDraft(null)}
              >
                {t("Cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={save.isPending}>
                {t("Save")}
              </Button>
            </div>
          </form>
        )}
      </div>
      <ParameterTable runs={compared} />
    </div>
  )
}
