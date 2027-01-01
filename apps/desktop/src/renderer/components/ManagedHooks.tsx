import { Button, cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC } from "../trpc/react"

/** Offer the same optional hooks during first setup and in agent settings. */
export function ManagedHooks({
  agentId,
  compact,
}: {
  agentId: "claude-code" | "codex"
  compact: boolean
}) {
  const trpc = useTRPC()
  const t = useTranslate()
  const client = useQueryClient()
  const query = trpc.setup.managedHooks.queryOptions({ agentId }, { staleTime: 0 })
  const hooks = useQuery(query)
  const change = useMutation(
    trpc.setup.setManagedHooks.mutationOptions({
      onSuccess: (data) => client.setQueryData(query.queryKey, data),
    }),
  )
  const error = hooks.error ?? change.error
  const status = hooks.data
  return (
    <div
      data-testid={`managed-hooks-${agentId}`}
      className={cn("text-muted-foreground", compact ? "mt-1 text-[11px]" : "px-4 py-3 text-xs")}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p>
            {t("PI Lab uses hooks for agent status and chat.")}{" "}
            {agentId === "codex" && t("Installing approves PI Lab’s hooks in config.toml.")}
          </p>
          {status && (
            <details open={!compact}>
              <summary className="cursor-pointer">{t("Hooks file")}</summary>
              <code className="cursor-text select-text break-all" dir="ltr">
                {status.file}
              </code>
            </details>
          )}
          {status?.disabled && <p>{t("Hooks are disabled in the agent’s settings.")}</p>}
        </div>
        {status && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={cn("shrink-0", compact && "h-6 px-1.5 text-[11px]")}
            disabled={change.isPending || (status.disabled && !status.installed)}
            onClick={() => change.mutate({ agentId, installed: !status.installed })}
          >
            {status.installed ? t("Remove hooks") : t("Install hooks")}
          </Button>
        )}
      </div>
      {error && (
        <WindowNotice
          role="alert"
          message={error.message}
          testId={`managed-hooks-error-${agentId}`}
        />
      )}
    </div>
  )
}
