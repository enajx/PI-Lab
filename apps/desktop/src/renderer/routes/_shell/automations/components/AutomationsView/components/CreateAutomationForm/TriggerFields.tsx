import { Input } from "@pi-lab/ui"
import { useQueries, useQuery } from "@tanstack/react-query"
import { useId } from "react"
import {
  actions,
  type Source,
  sources,
  type Trigger,
} from "../../../../../../../../shared/triggers"
import { useTranslate } from "../../../../../../../i18n/language"
import { WindowNotice } from "../../../../../../../notifications/WindowNotice"
import { actionLabels, sourceLabels } from "../../../../../../../triggerLabels"
import { useTRPC } from "../../../../../../../trpc/react"
import type { AgentOption } from "../../../../../../../trpc/types"
import { useAgentStatus } from "../../../../../-ProjectActivity"

export const initialTrigger: Trigger = {
  source: "time",
  action: "agent",
  watch: "",
  pattern: "",
  intervalMinutes: 1,
  maxRuns: 5,
  group: true,
  contains: "",
  exclude: "",
  cwd: "policy",
  target: "",
}
const field = "flex min-w-0 flex-col gap-1 text-xs text-muted-foreground"
const select =
  "h-8 w-full rounded-md border border-input px-2 bg-background text-sm text-foreground"

/** Source and action choices share the same project and event data. */
export function TriggerFields({
  value,
  change,
  projectId,
  agents,
}: {
  value: Trigger
  change: (patch: Partial<Trigger>) => void
  projectId: string
  agents: AgentOption[]
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const live = useAgentStatus()
  const id = useId()
  const { source, action } = value
  const libraryStatus = useQuery(
    trpc.science.library.getStatus.queryOptions(undefined, { refetchOnMount: "always" }),
  )
  const library = libraryStatus.data
  const zoteroInterval =
    library?.connected && library.kind === "zotero" && library.mode === "local" ? 5 : 60
  const settings = useQuery(trpc.automations.triggerSettings.queryOptions())
  const skills = useQuery(
    trpc.science.skills.list.queryOptions({ projectId }, { enabled: action === "skill" }),
  )
  const sessions = live.data?.filter((s) => s.projectId === projectId)
  const collections = settings.data?.collections[projectId] ?? []
  const collectionNames = useQueries({
    queries:
      source === "zotero"
        ? collections.map((key) => trpc.science.library.getCollection.queryOptions({ key }))
        : [],
  })
  const setSource = (next: Source) =>
    change({
      source: next,
      watch: next === "task" ? "done" : "",
      pattern: "",
      intervalMinutes:
        next === "zotero" ? zoteroInterval : next === "label" || next === "ci" ? 5 : 1,
      contains: "",
      exclude: "",
    })
  const input = (
    key: "watch" | "pattern" | "contains" | "exclude" | "stopFile",
    label: string,
    placeholder: string,
    required: boolean,
  ) => (
    <label htmlFor={id + key} className={field}>
      {t(label)}
      <Input
        id={id + key}
        data-testid={`automation-${key}`}
        className="h-8 min-w-0 text-foreground"
        required={required}
        placeholder={placeholder}
        value={value[key] ?? ""}
        onChange={(e) => change({ [key]: e.target.value })}
      />
    </label>
  )
  const numeric = (key: "intervalMinutes" | "maxRuns", label: string, max: number) => (
    <label htmlFor={id + key} className={field}>
      {t(label)}
      <Input
        id={id + key}
        type="number"
        className="h-8 w-24 text-foreground"
        required
        data-testid={key === "maxRuns" ? "automation-max-runs" : "automation-interval"}
        min={1}
        max={max}
        value={value[key] || ""}
        onChange={(e) => change({ [key]: Number(e.target.value) })}
      />
    </label>
  )
  return (
    <fieldset className="grid min-w-0 grid-cols-1 items-end gap-2 rounded-md bg-muted/40 p-2 sm:col-span-2 sm:grid-cols-2">
      <label className={field}>
        {t("Trigger")}
        <select
          className={select}
          value={source}
          data-testid="automation-trigger"
          onChange={(e) => setSource(e.target.value as Source)}
        >
          {sources.map((key) => (
            <option key={key} value={key} disabled={key === "zotero" && libraryStatus.isFetching}>
              {t(sourceLabels[key])}
            </option>
          ))}
        </select>
      </label>
      <label className={field}>
        {t("Action")}
        <select
          className={select}
          value={action}
          data-testid="automation-action"
          onChange={(e) => change({ action: e.target.value as Trigger["action"], target: "" })}
        >
          {actions.map((key) => (
            <option key={key} value={key}>
              {t(actionLabels[key])}
            </option>
          ))}
        </select>
      </label>
      {settings.error && (
        <WindowNotice
          role="alert"
          testId="automation-settings-error"
          message={settings.error.message}
        />
      )}
      {settings.data && !(settings.data.permissions[source] ?? source === "time") && (
        <p className="text-xs sm:col-span-2">
          This trigger is off. Allow it in Settings → Triggers to start runs.
        </p>
      )}
      {source === "experiment" && (
        <>
          <p className="text-xs sm:col-span-2">
            Watch EXPERIMENTS.md and registered jobs. Ask your agent to run the bundled
            register-experiment skill when it starts a job.{" "}
            <code className="select-text break-all">{settings.data?.registrationSkill}</code>
          </p>
          {input("watch", "Allowed SSH hosts (optional)", "Separate hosts with commas", false)}
          <label className={field}>
            Outcome
            <select
              className={select}
              data-testid="automation-pattern"
              value={value.pattern}
              onChange={(e) => change({ pattern: e.target.value })}
            >
              <option value="">Finished or failed</option>
              <option value="finished">Finished</option>
              <option value="failed">Failed</option>
            </select>
          </label>
        </>
      )}
      {source === "file" && (
        <>
          {input("watch", "Folder", "Relative to project, e.g. data", true)}
          {input("pattern", "File pattern", "*.json", false)}
        </>
      )}
      {(source === "label" || source === "ci") &&
        input("watch", "GitHub repository", "owner/repository", true)}
      {source === "label" && input("pattern", "Issue label", "needs-review", true)}
      {source === "task" && (
        <label className={field}>
          Task status
          <select
            className={select}
            data-testid="automation-watch"
            value={value.watch}
            onChange={(e) => change({ watch: e.target.value })}
          >
            {Object.entries({
              backlog: "Backlog",
              planned: "Planned",
              wip: "In progress",
              review: "Review",
              done: "Done",
            }).map(([key, label]) => (
              <option key={key} value={key}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
      )}
      {source === "agent" && (
        <label className={field}>
          Watch agent
          <select
            className={select}
            data-testid="automation-watch"
            value={value.watch}
            onChange={(e) => change({ watch: e.target.value })}
          >
            <option value="">Any agent</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {source === "zotero" && (
        <label className={field}>
          Zotero collection
          <select
            required
            className={select}
            data-testid="automation-watch"
            value={value.watch}
            onChange={(e) => change({ watch: e.target.value })}
          >
            <option value="">
              {collections.length
                ? "Choose a collection"
                : "Link collections in Settings → Triggers"}
            </option>
            {collections.map((key, index) => (
              <option key={key} value={key}>
                {collectionNames[index]?.data?.name ?? key}
              </option>
            ))}
          </select>
        </label>
      )}
      {source !== "time" && numeric("intervalMinutes", "Check every (minutes)", 43200)}
      {input("stopFile", "Stop while this file exists", "Optional project path, e.g. STOP", false)}
      {numeric("maxRuns", "Maximum runs per hour", 1000)}
      {source !== "time" && (
        <>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              data-testid="automation-group"
              checked={value.group}
              onChange={(e) => change({ group: e.target.checked })}
            />
            Group events from one check into one run
          </label>
          {input("contains", "Only run if event contains", "Optional text", false)}
          {input("exclude", "Skip if event contains", "Optional text", false)}
        </>
      )}
      {action === "skill" && (
        <label className={field}>
          Skill
          <select
            required
            className={select}
            data-testid="automation-target"
            value={value.target}
            onChange={(e) => change({ target: e.target.value })}
          >
            <option value="">
              {skills.isLoading
                ? "Loading…"
                : skills.data?.skills.length
                  ? "Choose a skill"
                  : "No skills found"}
            </option>
            {skills.data?.skills.map((s) => (
              <option key={s.path} value={s.path}>
                {s.name} · {s.source} · {s.slug}
              </option>
            ))}
          </select>
          {skills.error && (
            <WindowNotice
              role="alert"
              testId="automation-skills-error"
              message={skills.error.message}
            />
          )}
        </label>
      )}
      {action === "message" && (
        <label className={field}>
          Running agent
          <select
            required
            className={select}
            data-testid="automation-target"
            value={value.target}
            onChange={(e) => change({ target: e.target.value })}
          >
            <option value="">
              {sessions?.length ? "Choose a session" : "No running agent in this project"}
            </option>
            {sessions?.map((s) => (
              <option key={s.sessionId} value={s.sessionId}>
                {s.agentId} · {s.origin} · {s.state} · {s.sessionId.slice(0, 8)}
              </option>
            ))}
          </select>
          {live.error && (
            <WindowNotice
              role="alert"
              testId="automation-sessions-error"
              message={live.error.message}
            />
          )}
        </label>
      )}
    </fieldset>
  )
}
