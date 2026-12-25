import { Button } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { readDefaultAgentId } from "../../../../../preferences/preferences"
import { useTRPC } from "../../../../../trpc/react"
import type { AgentOption } from "../../../../../trpc/types"
import type { ProjectLab } from "./projectLab"

interface SetupProps {
  projectId: string
  lab: ProjectLab | null
  agents: AgentOption[]
  includeMemory: boolean
  onSave: (lab: ProjectLab) => void
  onCancel: () => void
}

/** First use and later edits go through the same project-specific form. */
export function LabSetup({ projectId, lab, agents, includeMemory, onSave, onCancel }: SetupProps) {
  const t = useTranslate()
  const trpc = useTRPC()
  const [context, setContext] = useState(false)
  const [draft, setDraft] = useState<ProjectLab>(() => ({
    agentId:
      agents.find((agent) => agent.available && agent.id === readDefaultAgentId())?.id ??
      agents.find((agent) => agent.available)?.id ??
      "",
    prompt:
      "Help me plan the work, coordinate agents when asked, and flag decisions that need my input.",
    skills: [],
    memory: "",
    sessionId: null,
    ...lab,
  }))
  const skills = useQuery({
    ...trpc.science.skills.list.queryOptions({ projectId }),
    enabled: context,
  })
  const options = new Map(skills.data?.skills.map((skill) => [skill.path, skill.name]))
  for (const path of draft.skills) if (!options.has(path)) options.set(path, path)
  const available = agents.some((agent) => agent.available && agent.id === draft.agentId)
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-lg flex-col gap-4 p-6 text-sm">
        <p className="text-muted-foreground text-xs">
          {context ? t("Step 2 of 2") : t("Step 1 of 2")}
        </p>
        <h2 className="font-semibold text-lg">
          {context ? t("Skills and decisions") : t("Set up your orchestrator")}
        </h2>
        {context ? (
          <>
            <label className="flex flex-col gap-2">
              {t("Project memory")}
              <textarea
                className="rounded-md border bg-background p-2"
                rows={5}
                maxLength={6000}
                placeholder={t("Record decisions to keep across chats…")}
                value={draft.memory}
                onChange={(e) => setDraft({ ...draft, memory: e.target.value })}
              />
            </label>
            <p className="text-muted-foreground text-xs">
              {includeMemory
                ? t(
                    "Saved on this device and sent to the agent at the start of each new chat. Leave out secrets.",
                  )
                : t("Saved on this device. Sharing memory is off in Settings → Sections.")}
            </p>
            <fieldset className="flex max-h-48 flex-col gap-2 overflow-auto">
              <legend className="mb-2 font-medium">{t("Skills to use when needed")}</legend>
              {skills.error && (
                <WindowNotice
                  role="alert"
                  testId="lab-skills-error"
                  message={skills.error.message}
                />
              )}
              {skills.isPending ? t("Loading…") : options.size === 0 && t("No skills found.")}
              {Array.from(options, ([path, name]) => (
                <label className="flex items-center gap-2 text-xs" key={path} title={path}>
                  <input
                    type="checkbox"
                    checked={draft.skills.includes(path)}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        skills: e.target.checked
                          ? [...draft.skills, path]
                          : draft.skills.filter((item) => item !== path),
                      })
                    }
                  />
                  <span className="truncate">
                    {name} · {path}
                  </span>
                </label>
              ))}
            </fieldset>
          </>
        ) : (
          <>
            <p className="text-muted-foreground">
              {t(
                "Use your existing agent and account settings. Starting a chat uses your plan or API credits. Saving setup starts nothing.",
              )}
            </p>
            <label className="flex flex-col gap-2">
              {t("Orchestrator agent")}
              <select
                className="rounded-md border bg-background p-2"
                value={draft.agentId}
                onChange={(e) => setDraft({ ...draft, agentId: e.target.value })}
              >
                {!available && (
                  <option value={draft.agentId}>{t("Select an available agent")}</option>
                )}
                {agents
                  .filter((a) => a.available)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
              </select>
            </label>
            {!available && <p role="alert">{t("Check your installation in Settings → Agents.")}</p>}
            <label className="flex flex-col gap-2">
              {t("Orchestrator prompt")}
              <textarea
                className="rounded-md border bg-background p-2"
                rows={6}
                maxLength={6000}
                value={draft.prompt}
                onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
              />
            </label>
          </>
        )}
        {lab && (
          <p className="text-muted-foreground text-xs">
            {t("Changes apply to the next new chat.")}
          </p>
        )}
        <div className="flex justify-end gap-2">
          {lab && (
            <Button variant="ghost" onClick={onCancel}>
              {t("Cancel")}
            </Button>
          )}
          {context ? (
            <>
              <Button variant="outline" onClick={() => setContext(false)}>
                {t("Back")}
              </Button>
              <Button onClick={() => onSave(draft)}>{t("Save setup")}</Button>
            </>
          ) : (
            <Button disabled={!available} onClick={() => setContext(true)}>
              {t("Next")}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
