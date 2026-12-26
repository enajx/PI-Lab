import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslate } from "../../../../i18n/language"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../trpc/react"

/** The hooks are optional and only installed at the user's request. */
export function AgyHooks() {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const hooks = useQuery(trpc.setup.agyHooks.queryOptions(undefined, { staleTime: 0 }))
  const install = useMutation(
    trpc.setup.installAgyHooks.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.setup.agyHooks.queryKey() }),
    }),
  )
  const error = hooks.error ?? install.error
  return (
    <div
      data-testid="settings-agy-hooks-row"
      className="flex items-center justify-between gap-4 px-4 py-3 text-xs"
    >
      <p className="min-w-0 text-muted-foreground">
        {t(
          "For Antigravity chat, PI Lab adds an entry here. It only runs in sessions started by PI Lab.",
        )}{" "}
        <code className="cursor-text select-text break-all" dir="ltr">
          {hooks.data?.file}
        </code>
      </p>
      {error && (
        <WindowNotice role="alert" message={error.message} testId="settings-agy-hooks-error" />
      )}
      {hooks.data?.installed ? (
        <span data-testid="settings-agy-hooks-installed" className="shrink-0 text-muted-foreground">
          {t("Installed")}
        </span>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="settings-agy-hooks"
          disabled={install.isPending || hooks.data === undefined}
          onClick={() => install.mutate()}
        >
          {t("Install hooks")}
        </Button>
      )}
    </div>
  )
}
