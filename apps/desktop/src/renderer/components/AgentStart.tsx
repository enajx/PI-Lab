import { AGENT_EFFORT_LEVELS } from "@pi-lab/shared"
import { useQuery } from "@tanstack/react-query"
import { type ReactNode, useId, useState } from "react"
import { z } from "zod"
import { useTranslate } from "../i18n/language"
import { useMachineScope } from "../machines/machines"
import { useTRPC } from "../trpc/react"

export type BuildPlace = "main" | "worktree"
export const launchChoiceSchema = z.object({
  model: z.string().nullable(),
  effort: z.string().nullable(),
  permissionMode: z.string(),
  sandbox: z.string().nullable(),
  approvalPolicy: z.string().nullable(),
  branch: z.string().nullable(),
})
export type LaunchChoice = z.infer<typeof launchChoiceSchema>

const SELECT = "h-8 w-full min-w-0 rounded-md border border-border bg-background px-2 text-sm"
const MODES: Record<string, string[]> = {
  "claude-code": ["default", "acceptEdits", "auto", "manual", "dontAsk", "plan"],
  gemini: ["default", "accept-edits", "auto", "plan", "sandbox"],
  opencode: ["default"],
  codex: ["default", "approve-for-me"],
}

/** Pick launch settings for one project. Only a successful start updates the defaults. */
export function AgentStart({
  projectId,
  agentId,
  autonomous,
  dialog,
  gitAvailable,
  onStart,
  children,
}: {
  projectId: string
  agentId: string
  autonomous: boolean
  dialog: boolean
  gitAvailable: boolean
  onStart: (place: BuildPlace, choice: LaunchChoice) => Promise<void>
  children: (start: () => void, disabled: boolean) => ReactNode
}) {
  const t = useTranslate()
  const id = useId()
  const trpc = useTRPC()
  const machineId = useMachineScope()?.machineId ?? "local"
  const prefix = `pi-lab.agentStart.${machineId}.${projectId}`
  const key = `${prefix}.${agentId}`
  const [draft, setDraft] = useState<Partial<LaunchChoice>>(() => ({
    ...JSON.parse(localStorage.getItem(key) ?? "{}"),
    branch: localStorage.getItem(`${prefix}.branch`),
  }))
  const [place, setPlace] = useState<BuildPlace | null>(
    () => localStorage.getItem(prefix) as BuildPlace | null,
  )
  const options = useQuery(
    trpc.agents.startOptions.queryOptions(
      { projectId, agentId },
      { enabled: !!agentId, gcTime: 0 },
    ),
  )
  const data = options.data
  const git = gitAvailable && (data?.gitAvailable ?? true)
  const workspace = autonomous
    ? "worktree"
    : git
      ? (place ?? data?.workspaceMode ?? "main")
      : "main"
  const mode = draft.permissionMode ?? "full"
  const codex = agentId === "codex" && mode === "default"
  const levels = AGENT_EFFORT_LEVELS[agentId] ?? []
  const choice: LaunchChoice = {
    model: draft.model === undefined ? (data?.model ?? null) : draft.model,
    effort: draft.effort === undefined ? (data?.effort ?? null) : draft.effort,
    permissionMode: mode,
    sandbox: codex ? (draft.sandbox ?? "workspace-write") : null,
    approvalPolicy: codex ? (draft.approvalPolicy ?? "on-request") : null,
    branch: git ? (draft.branch ?? null) : null,
  }
  const patch = (changes: Partial<LaunchChoice>) => setDraft((prev) => ({ ...prev, ...changes }))
  const missing = !!choice.branch && !!data && !data.branches.includes(choice.branch)
  const start = () => {
    void onStart(workspace, choice).then(
      () => {
        const { branch, ...agentChoice } = choice
        localStorage.setItem(key, JSON.stringify(agentChoice))
        if (branch) localStorage.setItem(`${prefix}.branch`, branch)
        else localStorage.removeItem(`${prefix}.branch`)
        if (!autonomous) localStorage.setItem(prefix, workspace)
      },
      () => {
        /* The caller reports the launch error. */
      },
    )
  }
  return (
    <>
      <div className="grid grid-cols-2 gap-2 text-xs">
        {MODES[agentId] ? (
          <>
            <label className={levels.length ? "min-w-0" : "col-span-2"}>
              {t("Model")}
              <input
                data-testid="start-model"
                aria-label={t("Model")}
                list={id}
                placeholder={t("Settings default")}
                className={SELECT}
                value={choice.model ?? ""}
                onChange={(e) => patch({ model: e.target.value.trim() || null })}
              />
              <datalist id={id}>
                {data?.models.map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            </label>
            {levels.length ? (
              <label>
                {t("Reasoning effort")}
                <select
                  data-testid="start-effort"
                  aria-label={t("Reasoning effort")}
                  className={SELECT}
                  value={choice.effort ?? ""}
                  onChange={(e) => patch({ effort: e.target.value || null })}
                >
                  <option value="">{t("Settings default")}</option>
                  {levels.map((level) => (
                    <option key={level}>{level}</option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="col-span-2">
              {t("Permission mode")}
              <select
                data-testid="start-permission"
                className={SELECT}
                value={mode}
                onChange={(e) => patch({ permissionMode: e.target.value })}
              >
                <option value="full">{t("Full access")}</option>
                {MODES[agentId].map((value) => (
                  <option key={value} value={value}>
                    {value === "default" && agentId === "codex"
                      ? t("Choose approval and sandbox")
                      : value}
                  </option>
                ))}
              </select>
            </label>
            {codex ? (
              <>
                <label>
                  {t("Sandbox")}
                  <select
                    className={SELECT}
                    value={choice.sandbox ?? ""}
                    onChange={(e) => patch({ sandbox: e.target.value })}
                  >
                    {["read-only", "workspace-write", "danger-full-access"].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("Approval")}
                  <select
                    className={SELECT}
                    value={choice.approvalPolicy ?? ""}
                    onChange={(e) => patch({ approvalPolicy: e.target.value })}
                  >
                    <option>on-request</option>
                    <option>never</option>
                  </select>
                </label>
              </>
            ) : null}
          </>
        ) : null}
        {!autonomous ? (
          <fieldset className="col-span-2 flex flex-wrap gap-2">
            <legend className="mb-1">{t("Where the agent works")}</legend>
            {(["main", "worktree"] as const).map((value) => {
              const label =
                value === "main"
                  ? t(dialog ? "Main" : "Main checkout")
                  : t(dialog ? "Worktree" : "New git worktree")
              return (
                <label key={value} className="flex items-center gap-1">
                  <input
                    data-testid={`start-${value}`}
                    type="radio"
                    name={id}
                    aria-label={label}
                    checked={workspace === value}
                    disabled={!git && value === "worktree"}
                    onChange={() => setPlace(value)}
                  />
                  {label}
                </label>
              )
            })}
          </fieldset>
        ) : null}
        {git && data ? (
          <label className="col-span-2">
            {t(workspace === "main" ? "Branch to check out" : "Start worktree from")}
            <select
              data-testid="start-branch"
              className={SELECT}
              value={choice.branch ?? ""}
              onChange={(e) => patch({ branch: e.target.value || null })}
            >
              <option value="">
                {t("Current branch")} {data.currentBranch}
              </option>
              {missing ? (
                <option disabled value={choice.branch ?? ""}>
                  {choice.branch} ({t("Unavailable")})
                </option>
              ) : null}
              {data.branches.map((branch) => (
                <option key={branch}>{branch}</option>
              ))}
            </select>
          </label>
        ) : null}
        {options.isLoading ? (
          <p className="col-span-2 text-muted-foreground">{t("Loading…")}</p>
        ) : null}
        {options.error ? (
          <p role="alert" className="col-span-2 text-destructive">
            {options.error.message}
          </p>
        ) : null}
      </div>
      {children(start, !data || !!options.error || missing || (autonomous && !git))}
    </>
  )
}
