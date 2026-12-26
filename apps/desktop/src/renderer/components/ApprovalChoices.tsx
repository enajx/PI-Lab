import { getAgent } from "@pi-lab/shared/agents/catalog"
import { AGENT_PERMISSIONS } from "@pi-lab/shared/agents/command"
import { useTranslate } from "../i18n/language"

/** Default only to automatic review, never to a permission bypass. */
export function preferredPermission(agentId: string, saved: string | undefined): string {
  if (agentId === "codex")
    return saved === "default" ? "workspace-write" : (saved ?? "approve-for-me")
  if (agentId === "claude-code") return saved === "default" ? "manual" : (saved ?? "auto")
  return saved ?? "default"
}

/** Keep the same labels in Settings and New session. */
export function PermissionOptions({
  agentId,
  modes,
}: {
  agentId: string
  modes: readonly string[]
}) {
  const t = useTranslate()
  const labels: Record<string, string> = {
    "workspace-write": t("Ask for approval"),
    "approve-for-me": t("Approve for me"),
    "read-only": t("Read Only"),
    full: agentId === "codex" ? t("Full Access") : t("Bypass permissions"),
    auto: t("Auto"),
    default: agentId === "omp" ? t("CLI default") : t("Manual"),
    manual: t("Manual"),
    acceptEdits: t("Accept edits"),
    "accept-edits": t("Accept edits"),
    plan: t("Plan"),
    sandbox: t("Sandbox"),
  }
  return modes.map((value) => (
    <option key={value} value={value}>
      {labels[value]}
    </option>
  ))
}

/** Setup offers a compact switch. Settings also shows choices saved for individual models. */
export function ApprovalChoices({
  agentId,
  mode,
  setup,
  pending,
  onChange,
  modelPermissions,
  onModelChange,
}: {
  agentId: string
  mode: string | undefined
  setup: boolean
  pending: boolean
  onChange: (mode: string) => void
  modelPermissions?: Record<string, string>
  onModelChange?: (model: string, mode: string) => void
}) {
  const t = useTranslate()
  const automatic = agentId === "codex" ? "approve-for-me" : "auto"
  const label = getAgent(agentId)?.label
  const current = preferredPermission(agentId, mode)
  const modes = AGENT_PERMISSIONS[agentId]
  const description =
    agentId === "opencode"
      ? t("OpenCode approves every action that your rules do not deny.")
      : t("Let the agent review requests. Availability depends on your CLI, account and chat mode.")
  if (!modes || modes.length < 2 || (setup && !modes.includes(automatic))) return null
  if (setup)
    return (
      <label title={description} className="flex items-center gap-2 text-xs">
        {label}
        <input
          type="checkbox"
          disabled={pending}
          data-testid={`auto-approvals-${agentId}`}
          checked={current === automatic}
          onChange={(e) =>
            onChange(e.target.checked ? automatic : preferredPermission(agentId, "default"))
          }
        />
        {t(agentId === "codex" ? "Approve for me" : "Auto")}
      </label>
    )

  return (
    <fieldset disabled={pending} className="space-y-2 px-4 py-3">
      <label className="flex items-center justify-between gap-4 text-sm">
        {label} · {t("Permission mode")}
        <select
          className="w-64 rounded border border-border bg-background px-2 py-1.5 text-xs"
          data-testid={`settings-permission-${agentId}`}
          value={current}
          onChange={(event) => onChange(event.target.value)}
        >
          <PermissionOptions agentId={agentId} modes={modes} />
        </select>
      </label>
      {current === "full" || current === automatic ? (
        <p className="text-muted-foreground text-xs">
          {current === "full"
            ? t(
                "Allows commands and file changes without review, including in unattended runs. Codex also disables its sandbox.",
              )
            : description}
        </p>
      ) : null}
      {onModelChange &&
        Object.entries(modelPermissions ?? {}).map(([model, permission]) => (
          <label key={model} className="flex items-center justify-between gap-4 text-xs">
            <span className="truncate text-muted-foreground" title={model}>
              {model || t("CLI default")}
            </span>
            <select
              className="w-64 shrink-0 rounded border border-border bg-background px-2 py-1.5"
              data-testid={`settings-permission-${agentId}-${model}`}
              value={preferredPermission(agentId, permission)}
              onChange={(event) => onModelChange(model, event.target.value)}
            >
              <PermissionOptions agentId={agentId} modes={modes} />
            </select>
          </label>
        ))}
    </fieldset>
  )
}
