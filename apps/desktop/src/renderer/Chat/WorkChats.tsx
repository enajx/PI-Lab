import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { MessageSquare, Pencil, Unlink } from "lucide-react"
import { useState } from "react"
import type { PastSession } from "../../shared/clientApi"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC } from "../trpc/react"
import { useServerCapability } from "../trpc/serverCapabilities"
import { useOpenSavedChat } from "./ChatSearch"
import type { ExperimentChat } from "./useExperimentChats"

/** A short row that also fits the narrow Analysis file list. */
function ChatRow({
  chat,
  testId,
  onClick,
  disabled,
}: {
  chat: PastSession
  testId: string
  onClick: (chat: PastSession) => void
  disabled?: boolean
}) {
  const [language] = useInterfaceLanguage()
  const date = new Date(chat.lastActivity)
  return (
    <button
      type="button"
      data-testid={testId}
      title={chat.title}
      onClick={() => onClick(chat)}
      disabled={disabled}
      className="flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-1 text-start hover:bg-accent"
    >
      <MessageSquare aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="@container min-w-0 flex-1">
        <span className="block truncate text-sm">{chat.title}</span>
        <span className="flex items-center gap-1 text-muted-foreground text-xs">
          <span className="truncate">{chat.agentLabel}</span> ·
          <time
            className="shrink-0"
            dateTime={date.toISOString()}
            title={date.toLocaleString(language)}
          >
            <span className="@xs:hidden">
              {date.toLocaleDateString(language, { month: "short", day: "numeric" })}
            </span>
            <span className="hidden @xs:inline">
              {date.toLocaleString(language, { dateStyle: "short", timeStyle: "short" })}
            </span>
          </time>
        </span>
      </span>
    </button>
  )
}

/** All saved chats of this TODO, separate from its newest live session. */
export function TaskChats(input: { projectId: string; relPath: string; taskId: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const open = useOpenSavedChat()
  const supported = useServerCapability("chat-links")
  const chats = useQuery(
    trpc.chat.taskChats.queryOptions(input, {
      enabled: supported && !!open,
      staleTime: 0,
      gcTime: 0,
    }),
  )
  if (!supported || !open) return null
  if (chats.error)
    return <WindowNotice role="alert" testId="task-chats-error" message={chats.error.message} />
  if (!chats.data?.length) return null
  return (
    <section className="mt-6 flex flex-col gap-2">
      <h3 className="font-medium text-muted-foreground text-xs">{t("Saved chats")}</h3>
      <div className="flex flex-col divide-y divide-border rounded-md border border-border">
        {chats.data.map((chat) => (
          <ChatRow key={chat.chatId} chat={chat} testId="todo-chat" onClick={open} />
        ))}
      </div>
    </section>
  )
}

/** Fetch alternatives only when someone asks to correct the link. */
function ChatChoices({
  current,
  pending,
  onChoose,
}: {
  current: PastSession
  pending: boolean
  onChoose: (replacement: string) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const choices = useQuery(
    trpc.chat.experimentChoices.queryOptions(
      { projectId: current.projectId },
      { staleTime: 0, gcTime: 0 },
    ),
  )
  const others = choices.data?.filter((chat) => chat.chatId !== current.chatId)
  if (choices.error)
    return (
      <WindowNotice
        role="alert"
        testId="experiment-chat-choices-error"
        message={choices.error.message}
      />
    )
  return (
    <div className="flex max-h-52 flex-col overflow-auto rounded border border-border bg-background">
      {others?.length ? (
        others.map((chat) => (
          <ChatRow
            key={chat.chatId}
            chat={chat}
            testId="experiment-chat-choice"
            disabled={pending}
            onClick={(choice) => onChoose(choice.chatId)}
          />
        ))
      ) : (
        <p className="p-2 text-muted-foreground text-xs">
          {choices.isPending ? t("Loading…") : t("No other saved chats")}
        </p>
      )}
    </div>
  )
}

/** Recorded links belong to the runs file. Only PI Lab's own links are editable here. */
export function ExperimentChatRow({ link }: { link: ExperimentChat }) {
  const t = useTranslate()
  const open = useOpenSavedChat()
  const trpc = useTRPC()
  const cache = useQueryClient()
  const [editing, setEditing] = useState(false)
  const change = useMutation(
    trpc.chat.changeExperimentChat.mutationOptions({
      onSuccess: () => {
        setEditing(false)
        return cache.invalidateQueries({ queryKey: trpc.chat.experimentChats.queryKey() })
      },
    }),
  )
  if (!open) return null
  const update = (replacement: string | null) =>
    change.mutate({ chatId: link.chat.chatId, experiment: link.experiment, replacement })
  const editLabel = editing ? t("Cancel") : t("Change chat")
  return (
    <div className="flex min-w-0 flex-col rounded-md bg-muted/50 p-1">
      <div className="flex items-center">
        <ChatRow chat={link.chat} testId="experiment-chat" onClick={open} />
        {link.source !== "recorded" && (
          <>
            <button
              type="button"
              data-testid="experiment-chat-change"
              disabled={change.isPending}
              aria-label={editLabel}
              title={editLabel}
              aria-expanded={editing}
              className="rounded p-1.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground"
              onClick={() => setEditing(!editing)}
            >
              {editing ? t("Cancel") : <Pencil aria-hidden className="size-3.5" />}
            </button>
            <button
              type="button"
              data-testid="experiment-chat-remove"
              disabled={change.isPending}
              aria-label={t("Remove link")}
              title={t("Remove link")}
              className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => update(null)}
            >
              <Unlink aria-hidden className="size-3.5" />
            </button>
          </>
        )}
      </div>
      {link.source === "found" && (
        <span className="ps-2 pb-1 text-muted-foreground text-xs">{t("found by PI Lab")}</span>
      )}
      {editing && <ChatChoices current={link.chat} pending={change.isPending} onChoose={update} />}
      {change.error && (
        <WindowNotice
          role="alert"
          testId="experiment-chat-update-error"
          message={change.error.message}
        />
      )}
    </div>
  )
}
