import type { AgentSettings } from "@pi-lab/local-db"
import { getAgent } from "@pi-lab/shared/agents/catalog"
import { useTranslate } from "../i18n/language"

type Permission = AgentSettings["launchDefaults"][string]["permissionMode"]

/** One saved choice prevents combining automatic review with a permission bypass. */
export function ApprovalChoices({
  agentId,
  mode,
  setup,
  pending,
  onChange,
}: {
  agentId: string
  mode: Permission
  setup: boolean
  pending: boolean
  onChange: (mode: NonNullable<Permission>) => void
}) {
  const t = useTranslate()
  const automatic = agentId === "codex" ? "approve-for-me" : "auto"
  const description =
    agentId === "opencode"
      ? t("OpenCode approves every action that your rules do not deny.")
      : t("Let the agent review requests. Availability depends on your CLI, account and chat mode.")
  return (
    <fieldset disabled={pending} className={setup ? "text-xs" : "my-3 space-y-1 text-xs"}>
      <legend className={setup ? "sr-only" : "font-medium"}>
        {getAgent(agentId)?.label} · {t("Permissions")}
      </legend>
      <label title={description} className="flex items-center gap-2">
        {setup ? getAgent(agentId)?.label : null}
        <input
          type="checkbox"
          data-testid={`auto-approvals-${agentId}`}
          checked={mode === automatic}
          onChange={(e) => onChange(e.target.checked ? automatic : "default")}
        />
        {t("Automatic approvals")}
      </label>
      {!setup ? <p className="text-muted-foreground">{description}</p> : null}
      {!setup && agentId !== "opencode" ? (
        <>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              data-testid={`yolo-${agentId}`}
              checked={mode === "full"}
              onChange={(e) => onChange(e.target.checked ? "full" : "default")}
            />
            {t("YOLO (skip permission checks)")}
          </label>
          <p className="text-muted-foreground">
            {t(
              "Allows commands and file changes without review, including in unattended runs. Codex also disables its sandbox.",
            )}
          </p>
        </>
      ) : null}
    </fieldset>
  )
}
