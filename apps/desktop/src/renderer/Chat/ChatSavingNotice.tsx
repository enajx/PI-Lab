import { useQuery } from "@tanstack/react-query"
import { X } from "lucide-react"
import { useState } from "react"
import { useTranslate } from "../i18n/language"
import { useTRPC } from "../trpc/react"

/** Only the notice refreshes the recorder's in-memory status. Settings shares the query. */
export function useChatSavingFailure(refresh?: boolean): string | null {
  const trpc = useTRPC()
  const t = useTranslate()
  const status = useQuery(
    trpc.settings.chatSavingFailed.queryOptions(undefined, {
      refetchInterval: refresh ? 10_000 : false,
    }),
  )
  return status.data
    ? t(
        "PI Lab stopped saving chats because it could not open or write to chats.db. Agents can keep running.",
      )
    : null
}

/** A failure stays visible until dismissed and remains in Settings afterwards. */
export function ChatSavingNotice() {
  const message = useChatSavingFailure(true)
  return message ? <FailureNotice message={message} /> : null
}

function FailureNotice({ message }: { message: string }) {
  const t = useTranslate()
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null
  return (
    <div
      role="alert"
      data-testid="chat-saving-failed"
      className="fixed right-6 bottom-6 z-[100] flex max-w-md items-start gap-5 rounded-2xl border border-border bg-muted px-6 py-5 text-foreground shadow-lg"
    >
      <p className="text-sm">{message}</p>
      <button
        type="button"
        aria-label={t("Dismiss")}
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={() => setDismissed(true)}
      >
        <X className="size-4" />
      </button>
    </div>
  )
}
