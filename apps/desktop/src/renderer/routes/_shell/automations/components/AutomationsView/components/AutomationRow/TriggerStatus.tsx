import { Button, Input } from "@pi-lab/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { WindowNotice } from "../../../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../../../trpc/react"
import type { RouterOutputs } from "../../../../../../../trpc/types"

export type TriggerState = RouterOutputs["automations"]["triggerState"][number]

/** The decision applies to this whole group. Conditions restrict future decisions. */
export function TriggerStatus({ state }: { state: TriggerState }) {
  const { id, missed, rule, error } = state
  const trpc = useTRPC()
  const client = useQueryClient()
  const [remember, setRemember] = useState(false)
  const [maxEvents, setMaxEvents] = useState(5)
  const [maxHours, setMaxHours] = useState(24)
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: trpc.automations.triggerState.queryKey() }),
      client.invalidateQueries({ queryKey: trpc.automations.listRuns.queryKey() }),
    ])
  const decide = useMutation(
    trpc.automations.decide.mutationOptions({
      onSuccess: () => {
        setRemember(false)
        return refresh()
      },
    }),
  )
  const forget = useMutation(trpc.automations.forget.mutationOptions({ onSuccess: refresh }))
  const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= 100000
  const busy = decide.isPending || forget.isPending
  const choose = (run: boolean) =>
    decide.mutate({
      id,
      remember,
      run,
      maxEvents: remember ? maxEvents : 5,
      maxHours: remember ? maxHours : 24,
    })
  const failures = (
    <>
      {decide.error && (
        <WindowNotice
          role="alert"
          key={decide.submittedAt}
          testId="automation-decide-error"
          message={decide.error.message}
        />
      )}
      {forget.error && (
        <WindowNotice
          role="alert"
          key={forget.submittedAt}
          testId="automation-forget-error"
          message={forget.error.message}
        />
      )}
    </>
  )
  if (!rule && !missed.length && !error) return failures
  return (
    <div className="flex flex-col gap-2 border-t p-4 text-xs">
      {failures}
      {/* The last trigger check is a stored result, like the runs in the history. */}
      {error && <p className="text-destructive select-text">{error}</p>}
      {rule && (
        <div>
          Automatically {rule.run ? "run" : "skip"} up to {rule.maxEvents} events after at most{" "}
          {rule.maxHours} hours away.{" "}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => forget.mutate({ id })}>
            Forget decision
          </Button>
        </div>
      )}
      {missed.length > 0 && (
        <>
          <strong>
            {missed.length} missed {missed.length === 1 ? "event" : "events"}
          </strong>
          <ul className="max-h-32 overflow-auto text-muted-foreground">
            {missed.map((event) => (
              <li key={JSON.stringify(event)} className="break-words">
                {event.title}
              </li>
            ))}
          </ul>
          <label className="flex items-center gap-2">
            <input
              data-testid="missed-remember"
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            Remember this decision for future groups within both limits
          </label>
          {remember && (
            <div className="flex gap-3">
              <label htmlFor={`${id}-events`}>
                Maximum events
                <Input
                  id={`${id}-events`}
                  type="number"
                  min={1}
                  max={100000}
                  value={maxEvents || ""}
                  onChange={(e) => setMaxEvents(Number(e.target.value))}
                />
              </label>
              <label htmlFor={`${id}-hours`}>
                Maximum hours away
                <Input
                  id={`${id}-hours`}
                  type="number"
                  min={1}
                  max={100000}
                  value={maxHours || ""}
                  onChange={(e) => setMaxHours(Number(e.target.value))}
                />
              </label>
            </div>
          )}
          <fieldset
            className="flex gap-2"
            disabled={busy || (remember && (!valid(maxEvents) || !valid(maxHours)))}
          >
            <Button size="sm" data-testid="missed-run" onClick={() => choose(true)}>
              Run as one group
            </Button>
            <Button
              size="sm"
              data-testid="missed-skip"
              variant="outline"
              onClick={() => choose(false)}
            >
              Skip group
            </Button>
          </fieldset>
        </>
      )}
    </div>
  )
}
