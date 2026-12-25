import { useQuery } from "@tanstack/react-query"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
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

/** Chat-saving failures also remain available in Settings. */
export function ChatSavingNotice() {
  const message = useChatSavingFailure(true)
  return message ? (
    <WindowNotice message={message} role="alert" testId="chat-saving-failed" />
  ) : null
}
