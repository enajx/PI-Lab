import { Button, Input } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { Pencil, Trash2, X } from "lucide-react"
import { useId, useLayoutEffect, useRef, useState } from "react"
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
 * Action needed > Add signal: the custom signal scripts of one machine (this Mac or
 * an added one). Global signals can be added, edited, limited to some projects
 * and deleted; repo signals (from each project's `.pi-lab/config.json`) are
 * listed with their command and can be approved for their project.
 */
export function SignalsPanel({
  initial,
  onClose,
}: {
  initial: { machineId: string | null; manage: boolean }
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])
  const t = useTranslate()
  const localClient = useTRPCClient()
  const machines = useMachines(whileMachinesAdded(MACHINES_REFRESH_MS)) ?? []
  const [machineId, setMachineId] = useState(initial.machineId)
  const client = machineId === null ? localClient : machineRuntime(machineId).client
  const signals = useQuery({
    queryKey: ["attention-signals", machineId],
    queryFn: () => client.attention.signals.list.query(),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 5_000,
    retry: false,
  })
  const [draft, setDraft] = useState<SignalDraft>(EMPTY_DRAFT)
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
      onClose,
    )
  const projects = signals.data?.projects ?? []
  const projectName = (id: string) => projects.find((project) => project.id === id)?.name ?? id

  return (
    <dialog
      ref={dialog}
      aria-labelledby={heading}
      onCancel={onClose}
      data-testid="attention-signals-panel"
      className="app-no-drag m-auto max-h-[85vh] w-[calc(100vw-2rem)] max-w-lg overflow-y-auto rounded-xl border border-border bg-background text-foreground shadow-xl backdrop:bg-black/40"
    >
      <div className="flex flex-col gap-3 p-4 text-xs">
        <div className="flex items-center gap-2">
          <h2 id={heading} className="me-auto font-semibold text-sm">
            {t(draft.id ? "Edit signal" : "Add signal")}
          </h2>
          {machines.length > 0 ? (
            <select
              aria-label={t("Machine")}
              value={machineId ?? ""}
              onChange={(event) => {
                setMachineId(event.target.value || null)
                setError(null)
                setDraft(EMPTY_DRAFT)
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
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("Close")}
            onClick={onClose}
            className="size-6 p-0"
          >
            <X className="size-4" />
          </Button>
        </div>
        <p className="text-muted-foreground">
          {t("A signal runs a command on a schedule and lists its findings in Action needed.")}
        </p>
        {error ? <WindowNotice role="alert" testId="signal-action-error" message={error} /> : null}
        {signals.error ? (
          <WindowNotice role="alert" testId="signals-error" message={signals.error.message} />
        ) : null}

        <SignalForm
          draft={draft}
          projects={projects}
          onChange={setDraft}
          onSave={() => save(draft)}
          onCancel={onClose}
        />
        {signals.data && (signals.data.global.length > 0 || signals.data.repo.length > 0) ? (
          <details open={initial.manage} className="border-border border-t pt-3">
            <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
              {t("Signals")} · {signals.data.global.length + signals.data.repo.length}
            </summary>
            <div className="mt-2 flex flex-col gap-1">
              {(signals.data?.global ?? []).map((signal) => (
                <div
                  key={signal.id}
                  data-testid="signal-global-row"
                  className="flex flex-wrap items-center gap-2 rounded border border-border/60 bg-background px-2 py-1.5"
                >
                  <span className="font-medium">{signal.name}</span>
                  <code className="min-w-20 flex-1 truncate text-muted-foreground">
                    {signal.command}
                  </code>
                  <span className="text-muted-foreground">
                    {t("every {count} min").replace("{count}", String(signal.intervalMinutes))}
                  </span>
                  <span className="max-w-24 truncate text-muted-foreground">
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
                    onClick={() =>
                      run(() => client.attention.signals.remove.mutate({ id: signal.id }))
                    }
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
              {signals.data.repo.length > 0 && (
                <h3 className="mt-1 font-medium">
                  {t("From project repositories (.pi-lab/config.json)")}
                </h3>
              )}
              {(signals.data?.repo ?? []).map((signal) => (
                <div
                  key={`${signal.projectId}:${signal.name}`}
                  data-testid="signal-repo-row"
                  className="flex flex-wrap items-center gap-2 rounded border border-border/60 bg-background px-2 py-1.5"
                >
                  <span className="text-muted-foreground">{signal.projectName}</span>
                  <span className="font-medium">{signal.name}</span>
                  <code className="basis-full whitespace-pre-wrap break-all">{signal.command}</code>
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
          </details>
        ) : null}
      </div>
    </dialog>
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
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        onSave()
      }}
    >
      <div className="grid grid-cols-[1fr_auto] gap-3">
        <label htmlFor={`${id}-name`} className="flex flex-col gap-1">
          {t("Name")}
          <Input
            id={`${id}-name`}
            value={draft.name}
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
            required
            placeholder={t("Training")}
            className="h-8"
          />
        </label>
        <label htmlFor={`${id}-command`} className="col-span-2 row-start-2 flex flex-col gap-1">
          {t("Command")}
          <Input
            id={`${id}-command`}
            value={draft.command}
            onChange={(event) => onChange({ ...draft, command: event.target.value })}
            required
            placeholder="./check.sh"
            className="h-8 font-mono"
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
            required
            className="h-8 w-28"
          />
        </label>
      </div>
      <details className="text-muted-foreground">
        <summary className="cursor-pointer hover:text-foreground">{t("Command output")}</summary>
        <p className="mt-1">
          {t("Print one JSON line per finding. Print nothing if all is well.")}
        </p>
        <code className="mt-1 block rounded bg-muted px-2 py-1 text-foreground">
          {'{"id":"run-7","title":"Out of memory"}'}
        </code>
      </details>
      <fieldset className="flex max-h-32 flex-wrap items-center gap-3 overflow-y-auto">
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
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t("Cancel")}
        </Button>
        <Button type="submit" size="sm" data-testid="signal-save">
          {t("Save")}
        </Button>
      </div>
    </form>
  )
}
