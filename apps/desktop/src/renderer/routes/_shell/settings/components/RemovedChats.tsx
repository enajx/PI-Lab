import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import type { RemovedChat } from "../../../../../shared/clientApi"
import { chatSize } from "../../../../Chat/ChatCleanup"
import { ChatMessages } from "../../../../Chat/ChatView"
import { ConfirmAction } from "../../../../Chat/PastSessions"
import { useInterfaceLanguage, useTranslate } from "../../../../i18n/language"
import { RequestErrors } from "../../../../notifications/RequestErrors"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../trpc/react"

/** A removed folder has no project tab. Keep its copies inside this machine's Settings. */
export default function RemovedChats() {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const [selected, setSelected] = useState<string | null>(null)
  const list = useQuery(trpc.chat.removedChats.queryOptions(undefined, { staleTime: 0, gcTime: 0 }))
  if (list.error)
    return (
      <WindowNotice
        role="alert"
        testId="settings-removed-chats-error"
        message={list.error.message}
      />
    )
  if (!list.data) return <p className="mt-2 text-muted-foreground text-sm">{t("Loading…")}</p>
  const chat = list.data.find((entry) => entry.chatId === selected)
  if (chat) return <Copy chat={chat} back={() => setSelected(null)} />
  return (
    <div className="mt-3 max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border">
      {list.data.map((entry) => (
        <button
          type="button"
          data-testid="removed-chat-row"
          key={entry.chatId}
          onClick={() => setSelected(entry.chatId)}
          className="flex w-full items-center gap-4 px-3 py-2 text-start hover:bg-accent"
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm" title={entry.title}>
              {entry.title}
            </span>
            <span className="block truncate text-muted-foreground text-xs" title={entry.folder}>
              {entry.folder} · {entry.agentLabel} ·{" "}
              {new Date(entry.lastActivity).toLocaleDateString(language)}
            </span>
          </span>
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {chatSize(entry.savedSize)}
          </span>
        </button>
      ))}
    </div>
  )
}

/** The original transcript may be gone. Read and delete only the saved copy. */
function Copy({ chat, back }: { chat: RemovedChat; back: () => void }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const cache = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const input = { chatId: chat.chatId }
  const items = useQuery(trpc.chat.removedChat.queryOptions(input, { staleTime: 0, gcTime: 0 }))
  const remove = useMutation(
    trpc.chat.deleteRemoved.mutationOptions({
      onSettled: () => {
        setConfirm(false)
        return Promise.all([
          cache.invalidateQueries({ queryKey: trpc.chat.storage.queryKey() }),
          cache.invalidateQueries({ queryKey: trpc.chat.removedChats.queryKey() }),
        ])
      },
    }),
  )
  return (
    <section data-testid="removed-chat-view" className="mt-3 rounded-lg border border-border">
      <header className="flex items-center gap-3 border-border border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-medium text-sm" title={chat.title}>
            {chat.title}
          </h3>
          <p className="truncate text-muted-foreground text-xs" title={chat.folder}>
            {chat.folder} · {chat.agentLabel} · {t("Read only")}
          </p>
        </div>
        <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={back}>
          {t("Back")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          data-testid="removed-chat-delete"
          disabled={remove.isPending || items.isError}
          onClick={() => setConfirm(true)}
        >
          {t("Delete")}
        </Button>
      </header>
      <RequestErrors requests={{ remove, items }} testId="settings-removed-chats-items-error" />
      {!items.error && (
        <div className="flex max-h-[50vh] flex-col gap-3 overflow-y-auto px-4 py-3">
          <ChatMessages items={items.data} working={false} />
        </div>
      )}
      {confirm && (
        <ConfirmAction
          mode="delete"
          title={chat.title}
          pending={remove.isPending}
          onCancel={() => setConfirm(false)}
          onConfirm={() => remove.mutate(input)}
          confirmTestId="removed-chat-confirm"
        />
      )}
    </section>
  )
}
