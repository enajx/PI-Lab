import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { SlidersHorizontal } from "lucide-react"
import { useState } from "react"
import { useTranslate } from "../../i18n/language"
import { WindowNotice } from "../../notifications/WindowNotice"
import { useDefaultResultsFolder, useExperimentRunsFile } from "../../preferences/preferences"
import { PRESETS } from "../../routes/_shell/science/components/ScienceAnalysis/components/ExperimentsStructure/ExperimentsStructureSelect"
import { useTRPC } from "../../trpc/react"
import { Alerts } from "./Alerts"
import { RemoteSetup } from "./RemoteSetup"

const field =
  "min-w-0 w-full rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground focus-visible:ring-1 focus-visible:ring-ring"
type Paths = { runsFile: string | null; resultsFolder: string | null; structure: string | null }

/** Open settings on demand. Never carry an unsaved suggestion to a different project. */
export function ExperimentSetup({ projectId }: { projectId: string }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <div className="min-h-0 overflow-y-auto border-b border-border px-2 py-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={open}
        className="ml-auto flex h-6 gap-1.5 px-1.5 text-muted-foreground"
        onClick={() => setOpen(!open)}
      >
        <SlidersHorizontal className="size-3" aria-hidden />
        {t("Experiment settings")}
      </Button>
      {open && (
        <div key={projectId}>
          <SetupForm projectId={projectId} close={() => setOpen(false)} />
          <Alerts projectId={projectId} />
          <RemoteSetup projectId={projectId} />
        </div>
      )}
    </div>
  )
}

/** Agent results are editable drafts. Only an explicit save changes the project. */
function SetupForm({ projectId, close }: { projectId: string; close: () => void }) {
  const trpc = useTRPC()
  const t = useTranslate()
  const client = useQueryClient()
  const [defaultFile] = useExperimentRunsFile()
  const [defaultFolder] = useDefaultResultsFolder()
  const [wrapper, setWrapper] = useState<boolean | null | undefined>(undefined)
  const [draft, setDraft] = useState<Paths | null>(null)
  const api = trpc.science.experiments
  const setup = useQuery(api.setup.queryOptions({ projectId }, { staleTime: 0 }))
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: api.pathKey() }),
      client.invalidateQueries({ queryKey: trpc.science.analysis.listFiles.queryKey() }),
      client.invalidateQueries({ queryKey: trpc.science.analysis.getStructure.queryKey() }),
      client.invalidateQueries({ queryKey: trpc.projects.list.queryKey() }),
    ])
    close()
  }
  const save = useMutation(api.saveSetup.mutationOptions({ onSuccess: refresh }))
  const template = useMutation(api.createTemplate.mutationOptions({ onSuccess: refresh }))
  const discover = useMutation(
    api.discoverSetup.mutationOptions({
      onSuccess: ({ runsFile, resultsFolder }) =>
        setDraft({
          runsFile,
          resultsFolder,
          structure: (draft ?? setup.data)?.structure ?? null,
        }),
    }),
  )
  const paths = draft ?? setup.data
  if (!paths) {
    return setup.error ? (
      <WindowNotice
        role="alert"
        persistent
        message={setup.error.message}
        action={
          <Button size="sm" onClick={() => void setup.refetch()}>
            {t("Retry")}
          </Button>
        }
      />
    ) : (
      <p className="p-2 text-muted-foreground text-xs">{t("Loading…")}</p>
    )
  }
  const wrapperChange = wrapper === undefined ? {} : { experimentWrapper: wrapper }
  const selectedWrapper = wrapper === undefined ? setup.data?.experimentWrapper : wrapper
  const busy = save.isPending || template.isPending || discover.isPending
  const error = save.error ?? template.error ?? discover.error
  const custom = paths.structure !== null && !PRESETS.some(({ id }) => id === paths.structure)
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        template.reset()
        if (discover.error) discover.reset()
        save.mutate({
          projectId,
          ...wrapperChange,
          runsFile: paths.runsFile?.trim() || null,
          resultsFolder: paths.resultsFolder?.trim() || null,
          structure: paths.structure?.trim() || null,
        })
      }}
    >
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-2 p-1.5 text-xs">
        <label className="grid gap-1">
          {t("Experiment wrapper")}
          <select
            data-testid="project-experiment-wrapper"
            className={field}
            value={selectedWrapper == null ? "global" : selectedWrapper ? "enabled" : "disabled"}
            onChange={(event) =>
              setWrapper(event.target.value === "global" ? null : event.target.value === "enabled")
            }
          >
            <option value="global">{t("Use global setting")}</option>
            <option value="enabled">{t("Enabled")}</option>
            <option value="disabled">{t("Disabled")}</option>
          </select>
        </label>
        <p className="text-muted-foreground">
          {t(
            "Enable this to ask agents in new Terminal and Chat sessions to record the command and output. Basic tracking works either way.",
          )}
        </p>
        <p className="text-muted-foreground">
          {t("Use paths relative to this project. Leave a field blank to use the default.")}
        </p>
        <label className="grid gap-1">
          {t("Experiments file")}
          <input
            className={field}
            placeholder={defaultFile}
            value={paths.runsFile ?? ""}
            onChange={(event) => setDraft({ ...paths, runsFile: event.target.value })}
          />
        </label>
        <label className="grid gap-1">
          {t("Results folder")}
          <input
            className={field}
            placeholder={defaultFolder}
            value={paths.resultsFolder ?? ""}
            onChange={(event) => setDraft({ ...paths, resultsFolder: event.target.value })}
          />
        </label>
        <label className="grid gap-1">
          {t("Experiments folder structure")}
          <select
            className={field}
            value={custom ? "custom" : (paths.structure ?? "")}
            onChange={(event) => {
              const value = event.target.value
              setDraft({
                ...paths,
                structure: value === "custom" ? "{experiment}/{run}/" : value || null,
              })
            }}
          >
            <option value="">{t("Default")}</option>
            {PRESETS.map(({ id, label }) => (
              <option key={id} value={id}>
                {t(label)}
              </option>
            ))}
            <option value="custom">{t("Custom pattern")}</option>
          </select>
        </label>
        {custom && (
          <input
            aria-label={t("Custom pattern")}
            className={field}
            required
            value={paths.structure ?? ""}
            onChange={(event) => setDraft({ ...paths, structure: event.target.value })}
          />
        )}
        {discover.data && (
          <p className="whitespace-pre-wrap break-words rounded-md bg-muted p-2">
            {discover.data.details}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              save.reset()
              template.reset()
              discover.mutate({ projectId })
            }}
          >
            {discover.isPending ? t("Finding experiments…") : t("Find with agent")}
          </Button>
          <Button type="submit" size="sm">
            {discover.data ? t("Apply suggestion") : t("Save settings")}
          </Button>
        </div>
        <div className="mt-1 border-t border-border pt-2">
          <p className="mb-1.5 break-words text-muted-foreground">
            {t(
              "Create and use EXPERIMENTS.md and results/baseline/run1/metrics.csv. Existing files stay unchanged.",
            )}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              save.reset()
              if (discover.error) discover.reset()
              template.mutate({ projectId, ...wrapperChange })
            }}
          >
            {t("Create template")}
          </Button>
        </div>
      </fieldset>
      {setup.data?.enhancementSkillPath && (
        <details className="border-t border-border p-1.5 text-xs">
          <summary className="cursor-pointer">{t("Optional code changes")}</summary>
          <p className="my-1.5 text-muted-foreground">
            {t("If a metric is missing, copy this prompt into a project agent session.")}
          </p>
          <textarea
            className={field}
            aria-label={t("Agent prompt")}
            rows={4}
            readOnly
            onFocus={(event) => event.currentTarget.select()}
            value={
              t(
                "Suggest minimal changes to expose missing metrics. Ask before editing. Use the skill at",
              ) +
              " " +
              JSON.stringify(setup.data.enhancementSkillPath)
            }
          />
        </details>
      )}
      {error && <WindowNotice role="alert" message={error.message} />}
    </form>
  )
}
