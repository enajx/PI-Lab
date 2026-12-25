import { Button, Input } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { Pencil, Plus, Trash2 } from "lucide-react"
import { useId, useState } from "react"
import { useTranslate } from "../i18n/language"
import { machineRuntime } from "../machines/machineRuntime"
import { MACHINES_REFRESH_MS, useMachines, whileMachinesAdded } from "../machines/machines"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPCClient } from "../trpc/react"

/** A global signal as the form edits it; `id` is unset for a new one. */
interface SignalDraft {
  id?: string
  name: string
  command: string
  intervalMinutes: string
  /** null: every project. */
  projectIds: string[] | null
}

const EMPTY_DRAFT: SignalDraft = { name: "", command: "", intervalMinutes: "30", projectIds: null }

/**
 * Action needed > Signals: the custom signal scripts of one machine (this Mac or
 * an added one). Global signals can be added, edited, limited to some projects
 * and deleted; repo signals (from each project's `.pi-lab/config.json`) are
 * listed with their command and can be approved for their project.
 */
export function SignalsPanel() {
  const t = useTranslate()
  const localClient = useTRPCClient()
  const machines = useMachines(whileMachinesAdded(MACHINES_REFRESH_MS)) ?? []
  const [machineId, setMachineId] = useState<string | null>(null)
  const client = machineId === null ? localClient : machineRuntime(machineId).client
  const signals = useQuery({
    queryKey: ["attention-signals", machineId],
    queryFn: () => client.attention.signals.list.query(),
    refetchInterval: 5_000,
    retry: false,
  })
  const [draft, setDraft] = useState<SignalDraft | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = (action: () => Promise<unknown>, after?: () => void) => {
    setError(null)
    action()
      .then(() => {
        after?.()
        return signals.refetch()
      })
      .catch((cause: Error) => setError(cause.message))
  }
  const save = (value: SignalDraft) =>
    run(
      () =>
        client.attention.signals.save.mutate({
          ...(value.id ? { id: value.id } : {}),
          name: value.name,
          command: value.command,
          intervalMinutes: Number(value.intervalMinutes),
          projectIds: value.projectIds,
        }),
      () => setDraft(null),
    )
  const projects = signals.data?.projects ?? []
  const projectName = (id: string) => projects.find((project) => project.id === id)?.name ?? id

  return (
    <section
      data-testid="attention-signals-panel"
      aria-label={t("Signals")}
      className="flex max-h-[50%] flex-col gap-3 overflow-y-auto border-border border-b bg-muted/20 px-4 py-3 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold text-sm">{t("Signals")}</h2>
        {machines.length > 0 ? (
          <select
            aria-label={t("Machine")}
            value={machineId ?? ""}
            onChange={(event) => {
              setMachineId(event.target.value || null)
              setError(null)
              setDraft(null)
            }}
            className="h-7 rounded-md border border-border bg-background px-2"
          >
            <option value="">{t("This Mac")}</option>
            {machines.map((machine) => (
              <option key={machine.machineId} value={machine.machineId}>
                {machine.name}
              </option>
            ))}
          </select>
        ) : null}
        <p className="basis-full text-muted-foreground">
          {t(
            "A signal is a command run in the project folder on its interval. Each line it prints is one item, as JSON: id, title, and optionally detail, priority and link (an http or https URL).",
          )}
        </p>
      </div>
      {error ? <WindowNotice role="alert" testId="signal-action-error" message={error} /> : null}
      {signals.error ? (
        <WindowNotice role="alert" testId="signals-error" message={signals.error.message} />
      ) : null}

      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h3 className="font-medium">{t("For all or chosen projects")}</h3>
          <Button
            variant="ghost"
            size="sm"
            data-testid="signal-add"
            onClick={() => setDraft({ ...EMPTY_DRAFT })}
          >
            <Plus className="size-3.5" /> {t("Add signal")}
          </Button>
        </div>
        {draft ? (
          <SignalForm
            draft={draft}
            projects={projects}
            onChange={setDraft}
            onSave={() => save(draft)}
            onCancel={() => setDraft(null)}
          />
        ) : null}
        {(signals.data?.global ?? []).length === 0 && !draft ? (
          <p className="text-muted-foreground">{t("No signals yet.")}</p>
        ) : null}
        {(signals.data?.global ?? []).map((signal) => (
          <div
            key={signal.id}
            data-testid="signal-global-row"
            className="flex items-center gap-3 rounded border border-border/60 bg-background px-2 py-1.5"
          >
            <span className="font-medium">{signal.name}</span>
            <code className="min-w-0 flex-1 truncate text-muted-foreground">{signal.command}</code>
            <span className="text-muted-foreground">
              {t("every {count} min").replace("{count}", String(signal.intervalMinutes))}
            </span>
            <span className="max-w-48 truncate text-muted-foreground">
              {signal.projectIds === null
                ? t("All projects")
                : signal.projectIds.map(projectName).join(", ")}
            </span>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t("Edit signal")}
              title={t("Edit signal")}
              onClick={() =>
                setDraft({
                  id: signal.id,
                  name: signal.name,
                  command: signal.command,
                  intervalMinutes: String(signal.intervalMinutes),
                  projectIds: signal.projectIds,
                })
              }
            >
              <Pencil className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t("Delete signal")}
              title={t("Delete signal")}
              onClick={() => run(() => client.attention.signals.remove.mutate({ id: signal.id }))}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-1">
        <h3 className="font-medium">{t("From project repositories (.pi-lab/config.json)")}</h3>
        <p className="text-muted-foreground">
          {t(
            "A command from a repository runs only after you approve it for that project. If the command text changes, it needs a new approval; a change inside a script it runs does not.",
          )}
        </p>
        {(signals.data?.repo ?? []).length === 0 ? (
          <p className="text-muted-foreground">{t("No project defines signals.")}</p>
        ) : null}
        {(signals.data?.repo ?? []).map((signal) => (
          <div
            key={`${signal.projectId}:${signal.name}`}
            data-testid="signal-repo-row"
            className="flex items-center gap-3 rounded border border-border/60 bg-background px-2 py-1.5"
          >
            <span className="text-muted-foreground">{signal.projectName}</span>
            <span className="font-medium">{signal.name}</span>
            <code className="min-w-0 flex-1 whitespace-pre-wrap break-all">{signal.command}</code>
            <span className="text-muted-foreground">
              {t("every {count} min").replace("{count}", String(signal.intervalMinutes))}
            </span>
            {signal.approved ? (
              <span className="text-muted-foreground">{t("Approved")}</span>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  run(() =>
                    client.attention.signals.approve.mutate({
                      projectId: signal.projectId,
                      name: signal.name,
                      command: signal.command,
                    }),
                  )
                }
              >
                {t("Approve")}
              </Button>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

/** Add or edit form of a global signal. */
function SignalForm({
  draft,
  projects,
  onChange,
  onSave,
  onCancel,
}: {
  draft: SignalDraft
  projects: { id: string; name: string }[]
  onChange: (next: SignalDraft) => void
  onSave: () => void
  onCancel: () => void
}) {
  const t = useTranslate()
  const chosen = new Set(draft.projectIds ?? [])
  const id = useId()
  return (
    <form
      data-testid="signal-form"
      className="flex flex-col gap-2 rounded border border-border bg-background p-2"
      onSubmit={(event) => {
        event.preventDefault()
        onSave()
      }}
    >
      <div className="flex flex-wrap gap-2">
        <label htmlFor={`${id}-name`} className="flex flex-col gap-1">
          {t("Name")}
          <Input
            id={`${id}-name`}
            value={draft.name}
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
            className="h-7 w-40"
          />
        </label>
        <label htmlFor={`${id}-command`} className="flex min-w-60 flex-1 flex-col gap-1">
          {t("Command")}
          <Input
            id={`${id}-command`}
            value={draft.command}
            onChange={(event) => onChange({ ...draft, command: event.target.value })}
            className="h-7 font-mono"
          />
        </label>
        <label htmlFor={`${id}-interval`} className="flex flex-col gap-1">
          {t("Every (minutes)")}
          <Input
            id={`${id}-interval`}
            type="number"
            min={1}
            value={draft.intervalMinutes}
            onChange={(event) => onChange({ ...draft, intervalMinutes: event.target.value })}
            className="h-7 w-24"
          />
        </label>
      </div>
      <fieldset className="flex flex-wrap items-center gap-3">
        <legend className="sr-only">{t("Projects")}</legend>
        <label className="flex items-center gap-1">
          <input
            type="radio"
            checked={draft.projectIds === null}
            onChange={() => onChange({ ...draft, projectIds: null })}
          />
          {t("All projects")}
        </label>
        <label className="flex items-center gap-1">
          <input
            type="radio"
            checked={draft.projectIds !== null}
            onChange={() => onChange({ ...draft, projectIds: [] })}
          />
          {t("Chosen projects")}
        </label>
        {draft.projectIds !== null
          ? projects.map((project) => (
              <label key={project.id} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={chosen.has(project.id)}
                  onChange={(event) =>
                    onChange({
                      ...draft,
                      projectIds: event.target.checked
                        ? [...(draft.projectIds ?? []), project.id]
                        : (draft.projectIds ?? []).filter((id) => id !== project.id),
                    })
                  }
                />
                {project.name}
              </label>
            ))
          : null}
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" size="sm" data-testid="signal-save">
          {t("Save")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t("Cancel")}
        </Button>
      </div>
    </form>
  )
}
