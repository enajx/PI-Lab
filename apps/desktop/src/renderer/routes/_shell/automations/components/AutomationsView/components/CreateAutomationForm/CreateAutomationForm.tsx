import { Button, Input, Label } from "@pi-lab/ui"
import { useState } from "react"
import type { Trigger } from "../../../../../../../../shared/triggers"
import { useTranslate } from "../../../../../../../i18n/language"
import type { AgentOption, ProjectListItem } from "../../../../../../../trpc/types"
import { ScheduleBuilder } from "../ScheduleBuilder"
import { initialTrigger, TriggerFields } from "./TriggerFields"

export interface CreateAutomationValues {
  projectId: string
  agentId: string
  executionMode: "interactive" | "noninteractive"
  name: string
  prompt: string
  recurrenceRule: string
  timezone: string
  trigger?: Trigger
}

type ProjectOption = Pick<ProjectListItem, "id" | "name">

interface CreateAutomationFormProps {
  initial?: CreateAutomationValues
  projects: ProjectOption[]
  agents: AgentOption[]
  isPending?: boolean
  error?: string | null
  onSubmit: (values: CreateAutomationValues) => void
  onCancel: () => void
}

const DEFAULT_RRULE = "FREQ=DAILY;BYHOUR=9;BYMINUTE=0"

function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  } catch {
    return "UTC"
  }
}

export function CreateAutomationForm({
  initial,
  projects,
  agents,
  isPending,
  error,
  onSubmit,
  onCancel,
}: CreateAutomationFormProps) {
  const t = useTranslate()
  const [name, setName] = useState(initial?.name ?? "")
  const [projectId, setProjectId] = useState(initial?.projectId ?? projects[0]?.id ?? "")
  const [chosenAgent, setAgentId] = useState(initial?.agentId)
  const agentId = agents.find((a) => a.id === chosenAgent)?.id ?? agents[0]?.id ?? ""
  const [executionMode, setExecutionMode] = useState<"interactive" | "noninteractive">(
    initial?.executionMode ?? "interactive",
  )
  const [prompt, setPrompt] = useState(initial?.prompt ?? "")
  const [recurrenceRule, setRecurrenceRule] = useState(initial?.recurrenceRule ?? DEFAULT_RRULE)
  const [timezone] = useState(initial?.timezone ?? localTimezone())

  const [trigger, setTrigger] = useState(initial?.trigger ?? initialTrigger)
  const change = (patch: Partial<Trigger>) => setTrigger((old) => ({ ...old, ...patch }))
  const agent = trigger.action === "agent" || trigger.action === "skill"
  const promptLabel = {
    agent: "Prompt",
    skill: "Additional instructions",
    message: "Message",
    todo: "Task title and details",
    script: "Shell command",
    notification: "Notification",
  }[trigger.action]
  const canSubmit =
    name.trim().length > 0 &&
    projectId.length > 0 &&
    (!agent || agentId.length > 0) &&
    recurrenceRule.trim().length > 0

  const submit = () => {
    if (!canSubmit) return
    onSubmit({
      name: name.trim(),
      projectId,
      agentId: agentId || "none",
      trigger:
        initial && !initial.trigger && trigger === initialTrigger
          ? undefined
          : { ...trigger, cwd: executionMode === "interactive" ? trigger.cwd : "main" },
      executionMode,
      prompt: prompt.trim(),
      recurrenceRule: recurrenceRule.trim(),
      timezone,
    })
  }

  return (
    <form
      data-testid="create-automation-form"
      className="flex w-full max-w-xl flex-col gap-3 rounded-lg border border-border bg-card/40 p-3"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor="automation-name" className="text-muted-foreground text-xs">
            {t("Name")} <span className="text-destructive">*</span>
          </Label>
          <Input
            id="automation-name"
            data-testid="automation-name-input"
            autoFocus
            className="h-8"
            value={name}
            placeholder={t("Nightly research sweep")}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor="automation-project" className="text-muted-foreground text-xs">
            {t("Project")} <span className="text-destructive">*</span>
          </Label>
          <select
            id="automation-project"
            data-testid="automation-project"
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value)
              change({ target: "", ...(trigger.source === "zotero" ? { watch: "" } : {}) })
            }}
            className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <TriggerFields projectId={projectId} value={trigger} change={change} agents={agents} />
        {agent && (
          <>
            <div className="flex min-w-0 flex-col gap-1">
              <Label htmlFor="automation-agent" className="text-muted-foreground text-xs">
                {t("Agent")} <span className="text-destructive">*</span>
              </Label>
              <select
                id="automation-agent"
                data-testid="automation-agent"
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
                className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex min-w-0 flex-col gap-1">
              <Label htmlFor="automation-execution-mode" className="text-muted-foreground text-xs">
                {t("Execution")}
              </Label>
              <select
                id="automation-execution-mode"
                data-testid="automation-execution-mode"
                data-feature-help={t(
                  "Interactive opens an agent terminal. Run to completion uses the harness one-shot mode and finishes from its exit status.",
                )}
                value={executionMode}
                onChange={(event) =>
                  setExecutionMode(event.target.value as "interactive" | "noninteractive")
                }
                className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <option value="interactive">{t("Interactive session")}</option>
                <option value="noninteractive">{t("Run to completion")}</option>
              </select>
            </div>

            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              Working directory
              <select
                data-testid="automation-cwd"
                className="rounded-md h-8 w-full bg-background text-sm border px-2"
                disabled={executionMode === "noninteractive"}
                value={executionMode === "noninteractive" ? "main" : trigger.cwd}
                onChange={(e) => change({ cwd: e.target.value })}
              >
                <option value="policy">Follow project policy</option>
                <option value="main">Project folder</option>
                <option value="worktree">New worktree</option>
              </select>
            </label>
          </>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor="automation-prompt" className="text-muted-foreground text-xs">
          {t(promptLabel)}
        </Label>
        <textarea
          id="automation-prompt"
          data-testid="automation-prompt"
          value={prompt}
          rows={2}
          required={!agent}
          placeholder={t(promptLabel)}
          onChange={(e) => setPrompt(e.target.value)}
          className="resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
      </div>

      <p className="text-muted-foreground text-xs">
        {trigger.action === "script"
          ? "Use PI_LAB_EVENTS for the JSON array or PI_LAB_TITLE and PI_LAB_DOI for fields. Quote shell variables."
          : "Use {{title}}, {{doi}} or {{events}} for event details. Grouped events repeat the text for each event."}
      </p>
      {trigger.source === "time" && (
        <ScheduleBuilder value={recurrenceRule} onChange={setRecurrenceRule} timezone={timezone} />
      )}

      {error ? <p className="cursor-text select-text text-destructive text-xs">{error}</p> : null}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t("Cancel")}
        </Button>
        <Button
          type="submit"
          size="sm"
          data-testid="create-automation-submit"
          disabled={isPending || !canSubmit}
        >
          {t(initial ? "Save routine" : "Create routine")}
        </Button>
      </div>
    </form>
  )
}
