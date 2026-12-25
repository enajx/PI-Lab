import { Button, Input } from "@pi-lab/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { checkIntervalSchema } from "../../../../../../../../shared/triggers"
import { useTranslate } from "../../../../../../../i18n/language"
import { WindowNotice } from "../../../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../../../trpc/react"

/** Edit the polling interval from the routine row. */
export function CheckInterval({ id, minutes }: { id: string; minutes: number }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const editing = draft !== null
  const parsed = checkIntervalSchema.safeParse(Number(draft))
  const save = useMutation(
    trpc.automations.setCheckInterval.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: trpc.automations.list.queryKey() })
        setDraft(null)
      },
    }),
  )

  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])

  const cancel = () => {
    save.reset()
    setDraft(null)
  }
  if (!editing) {
    return (
      <button
        type="button"
        className="underline decoration-dotted underline-offset-2 hover:text-foreground"
        onClick={() => setDraft(String(minutes))}
      >
        {t("Check every {minutes} min").replace("{minutes}", String(minutes))}
      </button>
    )
  }
  return (
    <form
      className="flex flex-wrap items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault()
        if (parsed.success && !save.isPending) save.mutate({ id, intervalMinutes: parsed.data })
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !save.isPending) {
          event.stopPropagation()
          cancel()
        }
      }}
    >
      <Input
        ref={inputRef}
        aria-label={t("Check every (minutes)")}
        className="h-7 w-20"
        type="number"
        min={checkIntervalSchema.minValue ?? undefined}
        max={checkIntervalSchema.maxValue ?? undefined}
        value={draft}
        disabled={save.isPending}
        onChange={(event) => setDraft(event.target.value)}
      />
      <Button size="sm" type="submit" disabled={!parsed.success || save.isPending}>
        {t("Save")}
      </Button>
      <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={cancel}>
        {t("Cancel")}
      </Button>
      {save.error && (
        <WindowNotice
          role="alert"
          key={save.submittedAt}
          testId="automation-interval-error"
          message={save.error.message}
        />
      )}
    </form>
  )
}
