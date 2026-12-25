import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import type { ChatStorage } from "../../shared/clientApi"
import { useTranslate } from "../i18n/language"
import { localServerOff } from "../machines/localServer"
import { MachineScope, useMachines } from "../machines/machines"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC } from "../trpc/react"
import { RequiresCapability } from "../trpc/serverCapabilities"
import { CHAT_SEARCH_KEY } from "./useChatResults"

/** Use decimal units to match the 500 MB offer and the disk size shown by Finder. */
export function chatSize(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`
  if (bytes < 1_000_000) return `${Math.round(bytes / 100) / 10} KB`
  return `${Math.round(bytes / 100_000) / 10} MB`
}

export const cleanupPeriods = [
  { value: "week", label: "1 week" },
  { value: "month", label: "1 month" },
  { value: "quarter", label: "3 months" },
  { value: "half-year", label: "6 months" },
  { value: "year", label: "1 year" },
] as const

/** Share the latest disk counts across Settings and the reminder while either is visible. */
export function useChatStorage(enabled: boolean, offer?: ChatStorage) {
  const trpc = useTRPC()
  return useQuery(
    trpc.chat.storage.queryOptions(undefined, {
      enabled,
      initialData: offer,
      refetchOnMount: !offer,
      staleTime: 0,
      gcTime: 0,
      refetchInterval: 10_000,
    }),
  )
}

/** Both cleanup entry points refresh any visible chats, links and search results. */
export function useCleanup() {
  const trpc = useTRPC()
  const cache = useQueryClient()
  return useMutation(
    trpc.chat.cleanUp.mutationOptions({
      onSettled: () =>
        Promise.all([
          cache.invalidateQueries({ queryKey: trpc.chat.pathKey() }),
          cache.invalidateQueries({ queryKey: CHAT_SEARCH_KEY }),
          cache.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
        ]),
    }),
  )
}

export function cleanupResult(
  result: { deleted: number; skipped: number; freedBytes: number },
  t: (key: string) => string,
): string {
  const summary = t("Deleted {count} · Freed {size}")
    .replace("{count}", String(result.deleted))
    .replace("{size}", chatSize(result.freedBytes))
  return result.skipped
    ? `${summary} · ${t("Skipped {count}").replace("{count}", String(result.skipped))}`
    : summary
}

/** Check connected servers separately. Each server owns its monthly limit. */
export function ChatCleanupNotices() {
  const t = useTranslate()
  const machines = useMachines(false)
  return (
    <div className="pointer-events-none fixed end-6 bottom-6 z-[90] flex max-h-[80vh] max-w-sm flex-col gap-3 overflow-auto">
      {!localServerOff() && (
        <RequiresCapability capability="chat-cleanup">
          <Offer name={t("This Mac")} />
        </RequiresCapability>
      )}
      {machines?.map(
        (machine) =>
          machine.state === "connected" && (
            <MachineScope key={machine.machineId} machineId={machine.machineId}>
              <RequiresCapability capability="chat-cleanup">
                <Offer name={machine.name} />
              </RequiresCapability>
            </MachineScope>
          ),
      )}
    </div>
  )
}

function Offer({ name }: { name: string }) {
  const trpc = useTRPC()
  const asked = useRef(false)
  const {
    mutate: claim,
    data: offer,
    error: claimError,
    isPending,
    reset,
  } = useMutation(trpc.chat.cleanupOffer.mutationOptions())
  useEffect(() => {
    if (asked.current) return
    asked.current = true
    claim()
  }, [claim])
  // A window may stay open long enough for more chats to become inactive.
  useEffect(() => {
    if (isPending || offer || claimError) return
    const timer = window.setInterval(() => claim(), 86_400_000)
    return () => window.clearInterval(timer)
  }, [claim, isPending, offer, claimError])
  if (claimError)
    return (
      <WindowNotice
        role="alert"
        testId="chat-cleanup-offer-error"
        message={`${name}: ${claimError.message}`}
        onDismiss={reset}
      />
    )
  if (!offer) return null
  return <OfferCard name={name} offer={offer} close={reset} />
}

function OfferCard({
  name,
  offer,
  close,
}: {
  name: string
  offer: ChatStorage
  close: () => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const dismiss = useMutation(trpc.chat.dismissCleanup.mutationOptions())
  const clean = useCleanup()
  // Another client may have cleaned up or changed the period since the offer.
  const { data: latest } = useChatStorage(!clean.data && !dismiss.isSuccess, offer)
  useEffect(() => {
    if (
      clean.isIdle &&
      latest &&
      (latest.period !== offer.period || latest.eligibleBytes < offer.eligibleBytes)
    )
      close()
  }, [clean.isIdle, latest, offer, close])
  if (dismiss.isSuccess || (clean.data && !clean.data.skipped)) return null
  const pending = dismiss.isPending || clean.isPending
  const error = dismiss.error ?? clean.error
  return (
    <section
      role="status"
      data-testid="chat-cleanup-offer"
      className="pointer-events-auto rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-lg"
    >
      <h2 className="truncate font-medium text-sm">
        {t("Saved chats")} · {name}
      </h2>
      {clean.data ? (
        <p className="mt-2 text-sm">{cleanupResult(clean.data, t)}</p>
      ) : (
        <OfferText offer={offer} />
      )}
      {error && (
        <WindowNotice
          role="alert"
          testId="chat-cleanup-error"
          message={`${name}: ${error.message}`}
        />
      )}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {!clean.data ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                clean.reset()
                dismiss.mutate()
              }}
            >
              {t("Don't show again")}
            </Button>
            <Button size="sm" variant="outline" disabled={pending} onClick={close}>
              {t("Not now")}
            </Button>
            <Button
              size="sm"
              disabled={pending}
              onClick={() => {
                dismiss.reset()
                clean.mutate(
                  { period: offer.period },
                  {
                    onSuccess: (result) => {
                      if (!result.skipped) close()
                    },
                  },
                )
              }}
            >
              {clean.isPending ? t("Cleaning up…") : t("Clean up")}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" onClick={close}>
            {t("Close")}
          </Button>
        )}
      </div>
    </section>
  )
}

function OfferText({ offer }: { offer: ChatStorage }) {
  const t = useTranslate()
  const period = cleanupPeriods.find((entry) => entry.value === offer.period)
  return (
    <p className="mt-2 text-sm">
      {t("You can free {size} by deleting chats inactive for more than {period}.")
        .replace("{size}", chatSize(offer.eligibleBytes))
        .replace("{period}", t(period?.label ?? "1 month"))}{" "}
      {t("This deletes only PI Lab’s copy. The agent may still have its own.")}
    </p>
  )
}
