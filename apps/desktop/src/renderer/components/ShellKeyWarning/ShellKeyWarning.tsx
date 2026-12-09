import { Button, cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslate } from "../../i18n/language"
import { useTRPC } from "../../trpc/react"

interface BannerProps {
  testId: string
  className: string
  agentId: string
  agentLabel: string
  /** Variable names only, never values. */
  variables: readonly string[]
  /** Called after either button succeeded. */
  onDone?: () => void
}

/**
 * Warning that the login shell sets key or routing variables an agent on
 * Subscription does not receive. Two actions: switch the agent to "API key from
 * my shell", or never show this warning again for the agent.
 */
function ShellKeyBanner({
  testId,
  className,
  agentId,
  agentLabel,
  variables,
  onDone,
}: BannerProps) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const update = useMutation(
    trpc.settings.updateAgents.mutationOptions({
      onSuccess: async () => {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
          queryClient.invalidateQueries({ queryKey: trpc.setup.shellKeyWarnings.queryKey() }),
        ])
        onDone?.()
      },
    }),
  )
  return (
    <div
      role="status"
      data-testid={testId}
      className={cn(
        "rounded-md bg-amber-500/10 px-3 py-2 text-amber-700 text-xs dark:text-amber-400",
        className,
      )}
    >
      <p>
        {agentLabel} {t("is on Subscription, but your login shell sets")}{" "}
        <code className="font-mono" dir="ltr">
          {variables.join(", ")}
        </code>
        . {t("Subscription does not pass them to the agent.")}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          data-testid={`${testId}-use`}
          disabled={update.isPending}
          onClick={() =>
            update.mutate({ launchDefaults: { [agentId]: { authMethod: "shell-key" } } })
          }
        >
          {t("Use my shell's settings")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid={`${testId}-dismiss`}
          disabled={update.isPending}
          onClick={() =>
            update.mutate({ launchDefaults: { [agentId]: { shellKeyWarningDismissed: true } } })
          }
        >
          {t("Don't show again")}
        </Button>
      </div>
    </div>
  )
}

/** The warning for one agent, shown while the login shell has variables Subscription removes. */
export function ShellKeyWarning({
  testId,
  className,
  agentId,
  agentLabel,
}: {
  testId: string
  className: string
  agentId: string
  agentLabel: string
}) {
  const trpc = useTRPC()
  const warnings = useQuery(
    // The server reads the login shell again on each call, so opening Settings or the wizard shows the current state.
    trpc.setup.shellKeyWarnings.queryOptions(undefined, { staleTime: 0, refetchOnMount: "always" }),
  )
  const entry = warnings.data?.find((warning) => warning.agentId === agentId)
  if (!entry) return null
  return (
    <ShellKeyBanner
      testId={testId}
      className={className}
      agentId={agentId}
      agentLabel={agentLabel}
      variables={entry.variables}
    />
  )
}

/** The notice shown when an agent started and these variables were removed from its session. */
export function ShellKeyStartNotice(props: BannerProps) {
  return <ShellKeyBanner {...props} />
}
