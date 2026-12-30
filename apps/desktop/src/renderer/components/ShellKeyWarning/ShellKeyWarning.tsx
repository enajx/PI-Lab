import { Button, cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { TriangleAlert } from "lucide-react"
import { useState } from "react"
import { useTranslate } from "../../i18n/language"
import { SetupActionDialog } from "../../setup/SetupActionDialog"
import { useTRPC } from "../../trpc/react"

interface BannerProps {
  testId: string
  className: string
  agentId: string
  agentLabel: string
  /** Variable names only, never values. */
  variables: readonly string[]
  /** Called after the warning is turned off for this agent. */
  onDone?: () => void
}

/**
 * Warning that the login shell sets key or routing variables an agent on
 * Subscription does not receive. It points to the API key choice, and one button
 * turns the warning off for the agent.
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
        . {t("Subscription does not pass them to the agent.")}{" "}
        {t("To use a key, set this agent's sign-in to API key and save the key there.")}
      </p>
      <div className="mt-2">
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

interface WarningProps {
  testId: string
  className: string
  agentId: string
  agentLabel: string
}

/** The variables Subscription removes for this agent, or undefined when there is nothing to warn about. */
function useShellKeyVariables(agentId: string): readonly string[] | undefined {
  const trpc = useTRPC()
  const warnings = useQuery(
    // The server reads the login shell again on each call, so opening Settings or the wizard shows the current state.
    trpc.setup.shellKeyWarnings.queryOptions(undefined, { staleTime: 0, refetchOnMount: "always" }),
  )
  return warnings.data?.find((warning) => warning.agentId === agentId)?.variables
}

/** The warning for one agent, shown while the login shell has variables Subscription removes. */
export function ShellKeyWarning(props: WarningProps) {
  const variables = useShellKeyVariables(props.agentId)
  return variables ? <ShellKeyBanner {...props} variables={variables} /> : null
}

/** The same warning behind a small button, for the setup wizard's fixed-size agent cards. */
export function ShellKeyWarningButton(props: Omit<WarningProps, "className">) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const variables = useShellKeyVariables(props.agentId)
  if (!variables) return null
  const label = `${props.agentLabel}: ${t("login shell variables are not used")}`
  return (
    <>
      <button
        type="button"
        data-testid={`${props.testId}-show`}
        aria-label={label}
        title={label}
        onClick={() => setOpen(true)}
        className="rounded p-0.5 text-amber-700 hover:bg-amber-500/10 dark:text-amber-400"
      >
        <TriangleAlert className="size-4" aria-hidden />
      </button>
      {open ? (
        <SetupActionDialog title={props.agentLabel} pending={false} onClose={() => setOpen(false)}>
          <ShellKeyBanner {...props} className="" variables={variables} />
        </SetupActionDialog>
      ) : null}
    </>
  )
}

/** The notice shown when an agent started and these variables were removed from its session. */
export function ShellKeyStartNotice(props: BannerProps) {
  return <ShellKeyBanner {...props} />
}
