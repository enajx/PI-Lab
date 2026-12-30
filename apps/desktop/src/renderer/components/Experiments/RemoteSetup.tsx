import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react"
import { useId, useState } from "react"
import { useTranslate } from "../../i18n/language"
import { useTRPC } from "../../trpc/react"

const field =
  "min-w-0 w-full rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground focus-visible:ring-1 focus-visible:ring-ring"

type Host = {
  rowId: string
  name: string
  ssh: string
  scheduler: "tmux" | "slurm"
  repo: string
  scratch: string
}

/** Only an explicit save enables contact with remote hosts. */
export function RemoteSetup({ projectId }: { projectId: string }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const Icon = open ? ChevronDown : ChevronRight
  return (
    <section className="border-t border-border px-1.5 py-2 text-xs">
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center gap-1 text-left font-medium hover:underline"
        onClick={() => setOpen(!open)}
      >
        <Icon className="size-3" aria-hidden />
        {t("Remote monitoring")}
      </button>
      {open && <RemoteForm key={projectId} projectId={projectId} />}
    </section>
  )
}

/** Keep changes local until confirmed. The saved aliases belong to this project. */
function RemoteForm({ projectId }: { projectId: string }) {
  const t = useTranslate()
  const api = useTRPC().science.experiments
  const client = useQueryClient()
  const aliases = useId()
  const [draft, setDraft] = useState<Host[] | null>(null)
  const setup = useQuery(api.remoteSetup.queryOptions({ projectId }, { retry: false }))
  const save = useMutation(
    api.saveRemoteSetup.mutationOptions({
      onSuccess: async () => {
        await client.invalidateQueries({ queryKey: api.pathKey() })
        setDraft(null)
      },
    }),
  )
  if (setup.isError)
    return (
      <p role="alert" className="text-destructive">
        {setup.error.message}
      </p>
    )
  if (!setup.data) return <p className="text-muted-foreground">{t("Loading…")}</p>
  const { defaultRepo } = setup.data
  const hosts = draft ?? setup.data.hosts.map((host) => ({ ...host, rowId: host.name }))
  function update(index: number, patch: Partial<Host>) {
    setDraft(hosts.map((host, i) => (i === index ? { ...host, ...patch } : host)))
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate({
          projectId,
          hosts: hosts.map((host) => ({
            scheduler: host.scheduler,
            name: host.name.trim() || host.ssh.trim().split("@").at(-1) || "",
            ssh: host.ssh.trim(),
            repo: host.repo.trim() || defaultRepo,
            scratch: host.scratch.trim(),
          })),
        })
      }}
    >
      <fieldset disabled={save.isPending} className="mt-2 flex min-w-0 flex-col gap-2">
        <p className="text-muted-foreground">
          {t(
            "Add trusted SSH hosts to sync records and logs from active experiments. Match the server column in your experiment index.",
          )}
        </p>
        <datalist id={aliases}>
          {setup.data.aliases.map((alias) => (
            <option key={alias} value={alias} />
          ))}
        </datalist>
        {hosts.map((host, i) => (
          <div key={host.rowId} className="grid min-w-0 gap-2 rounded-md border border-border p-2">
            <div className="flex items-end gap-1">
              <label className="grid min-w-0 flex-1 gap-1">
                {t("SSH host")}
                <input
                  required
                  className={field}
                  list={aliases}
                  placeholder="cluster"
                  value={host.ssh}
                  onChange={(e) => update(i, { ssh: e.target.value })}
                />
              </label>
              <Button
                size="sm"
                type="button"
                variant="ghost"
                aria-label={t("Remove host")}
                onClick={() => setDraft(hosts.filter((_, index) => index !== i))}
              >
                <Trash2 className="size-3" aria-hidden />
              </Button>
            </div>
            <label className="grid gap-1">
              {t("Name in server column")}
              <input
                className={field}
                placeholder={host.ssh.split("@").at(-1) || "cluster"}
                value={host.name}
                onChange={(e) => update(i, { name: e.target.value })}
              />
            </label>
            <label className="grid gap-1">
              {t("Remote project folder")}
              <input
                className={field}
                placeholder={defaultRepo}
                value={host.repo}
                onChange={(e) => update(i, { repo: e.target.value })}
              />
            </label>
            <p className="text-muted-foreground">
              {t(
                "Use a path from the remote home folder or an absolute path. Leave out the results folder.",
              )}
            </p>
            <label className="grid gap-1">
              {t("Scheduler")}
              <select
                className={field}
                value={host.scheduler}
                onChange={(e) =>
                  update(i, {
                    scheduler: e.target.value === "slurm" ? "slurm" : "tmux",
                    scratch: "",
                  })
                }
              >
                <option value="tmux">{t("SSH")}</option>
                <option value="slurm">Slurm</option>
              </select>
            </label>
            {host.scheduler === "slurm" && (
              <>
                <label className="grid gap-1">
                  {t("Scratch project folder")}
                  <input
                    className={field}
                    placeholder="/scratch/{job}/project"
                    value={host.scratch}
                    onChange={(e) => update(i, { scratch: e.target.value })}
                  />
                </label>
                <p className="text-muted-foreground">
                  {t(
                    "Use a server entry like cluster (job 123). Leave scratch blank for shared storage. For node scratch, use {job} for the job ID. PI Lab runs rsync inside the allocation with srun. Copy results back before the job ends.",
                  )}
                </p>
              </>
            )}
          </div>
        ))}
        {save.isError && (
          <p role="alert" className="break-words text-destructive">
            {save.error.message}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-1">
          {save.isSuccess && !draft && (
            <span role="status" className="mr-auto text-muted-foreground">
              {t("Saved")}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setDraft([
                ...hosts,
                {
                  rowId: crypto.randomUUID(),
                  name: "",
                  ssh: "",
                  repo: "",
                  scheduler: "tmux",
                  scratch: "",
                },
              ])
            }
          >
            <Plus aria-hidden className="size-3" />
            {t("Add host")}
          </Button>
          <Button type="submit" size="sm" disabled={!draft}>
            {t("Save hosts")}
          </Button>
        </div>
      </fieldset>
    </form>
  )
}
