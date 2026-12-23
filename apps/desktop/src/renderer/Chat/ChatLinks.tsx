import type { PastSession, SavedChat } from "../../shared/clientApi"
import { useTranslate } from "../i18n/language"

/** Open either end of a continuation as saved history, leaving the live session alone. */
export function ChatLinks({
  history,
  onOpen,
}: {
  history: Pick<SavedChat, "continuedFrom" | "continuedTo">
  onOpen: (chat: PastSession) => void
}) {
  const t = useTranslate()
  const link = (chat: PastSession, from: boolean) => (
    <button
      key={chat.chatId}
      type="button"
      data-testid={from ? "continued-from" : "continued-to"}
      className="shrink-0 rounded px-1.5 py-0.5 text-muted-foreground text-xs underline decoration-muted-foreground/50 underline-offset-2 hover:bg-accent hover:text-foreground"
      onClick={() => onOpen(chat)}
      title={chat.title}
    >
      {(from ? t("From {agent}") : t("Continued in {agent}")).replace("{agent}", chat.agentLabel)}
    </button>
  )
  return (
    <>
      {history.continuedFrom && link(history.continuedFrom, true)}
      {history.continuedTo?.map((chat) => link(chat, false))}
    </>
  )
}
