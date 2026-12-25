import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import type { ContinueSavedResult, PastSession } from "../../shared/clientApi"
import { usePopupDismiss } from "../components/usePopupDismiss"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { startOnce } from "../trpc/launch"
import { useTRPC, useTRPCClient } from "../trpc/react"
import { ChatLinks } from "./ChatLinks"
import { type ChatMatch, ChatSearch, chatSource, type SavedChatTarget } from "./ChatSearch"
import { ChatMessages } from "./ChatView"
import { CHAT_SEARCH_KEY } from "./useChatResults"

/** Saved text size, in the units used by file previews. */
function savedSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const columns =
  "grid w-full grid-cols-[minmax(0,2.2fr)_1fr_1.3fr_0.6fr] items-center gap-2 text-start"

/** The project list only reads summaries. A row opens its copy in a separate tab. */
export function PastSessions({
  projectId,
  visible,
  showSearch,
  focusSearch,
  onContinueWith,
  onOpen,
}: {
  projectId: string
  visible: boolean
  showSearch: boolean
  focusSearch?: number
  onContinueWith?: (chat: PastSession) => void
  onOpen: (chat: SavedChatTarget) => void
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const sessions = useQuery(
    trpc.chat.pastSessions.queryOptions(
      { projectId },
      {
        enabled: visible,
        gcTime: 0,
        staleTime: 0,
        refetchInterval: visible ? 10_000 : false,
      },
    ),
  )
  const format = {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  } as const
  const thisYear = new Date().getFullYear()
  const recent = new Intl.DateTimeFormat(language, format)
  const earlier = new Intl.DateTimeFormat(language, { ...format, year: "numeric" })
  const actionStyle = "ms-3 shrink-0 rounded px-2 py-1 text-muted-foreground text-xs"
  const list = (
    <div className="min-h-0 overflow-auto">
      <div className={onContinueWith ? "min-w-[35rem] text-sm" : "min-w-[28rem] text-sm"}>
        <div className="flex items-center border-border border-b">
          <div className={`${columns} py-2 text-muted-foreground`}>
            <span>{t("Title")}</span>
            <span>{t("Agent")}</span>
            <span>{t("Date")}</span>
            <span className="text-end">{t("Size")}</span>
          </div>
          {onContinueWith && (
            <span aria-hidden className={`invisible ${actionStyle}`}>
              {t("Continue with…")}
            </span>
          )}
        </div>
        {sessions.error ? (
          visible && (
            <WindowNotice
              role="alert"
              testId="past-sessions-error"
              persistent
              message={sessions.error.message}
            />
          )
        ) : sessions.isPending ? (
          <p className="py-3 text-muted-foreground">{t("Loading…")}</p>
        ) : sessions.data.length === 0 ? (
          <p className="py-3 text-muted-foreground">{t("No past sessions.")}</p>
        ) : (
          sessions.data.map((chat) => {
            const date = new Date(chat.lastActivity)
            const time = (date.getFullYear() === thisYear ? recent : earlier).format(date)
            return (
              <div key={chat.chatId} className="flex items-center border-border border-b">
                <button
                  type="button"
                  data-testid="past-chat-row"
                  className={`${columns} min-w-0 py-3 text-muted-foreground hover:bg-accent`}
                  onClick={() => onOpen(chat)}
                >
                  <span className="truncate text-foreground" title={chat.title}>
                    {chat.title}
                  </span>
                  <span
                    className="min-w-0 wrap-anywhere whitespace-normal"
                    title={chatSource(chat)}
                  >
                    {chatSource(chat)}
                  </span>
                  <time
                    dateTime={date.toISOString()}
                    title={date.toLocaleString(language)}
                    className="truncate"
                  >
                    {time}
                  </time>
                  <span className="text-end tabular-nums">{savedSize(chat.savedSize)}</span>
                </button>
                {onContinueWith && (
                  <button
                    type="button"
                    data-testid="past-chat-continue-with"
                    className={`${actionStyle} hover:bg-accent hover:text-foreground`}
                    onClick={() => onContinueWith(chat)}
                  >
                    {t("Continue with…")}
                  </button>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
  return (
    <div data-testid="past-sessions" className="flex min-h-0 flex-1 flex-col bg-background p-6">
      <h2 className="mb-4 font-semibold text-base">{t("Past sessions")}</h2>
      {showSearch ? (
        <ChatSearch
          projectId={projectId}
          visible={visible}
          focusSearch={focusSearch}
          onOpen={onOpen}
        >
          {list}
        </ChatSearch>
      ) : (
        list
      )}
    </div>
  )
}

type Confirmation = "resume" | "new" | "delete"

/** A saved transcript has no terminal. Continue first checks whether one is already running. */
export function SavedChatView({
  chatId,
  match,
  destinationProjectId,
  visible,
  onContinue,
  onContinueWith,
  onOpen,
  onDelete,
}: {
  chatId: string
  destinationProjectId?: string
  match?: ChatMatch
  visible: boolean
  onContinueWith?: (chat: PastSession) => void
  onOpen?: (chat: PastSession) => void
  onContinue: (
    chat: Pick<PastSession, "agentId" | "agentLabel">,
    result: Exclude<ContinueSavedResult, { status: "confirm" }>,
  ) => void
  onDelete: () => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const client = useTRPCClient()
  const cache = useQueryClient()
  const [dialog, setDialog] = useState<Confirmation | null>(null)
  const query = useQuery(
    trpc.chat.saved.queryOptions({ chatId }, { enabled: visible, staleTime: 0, gcTime: 0 }),
  )
  const chat = query.data
  const destination = destinationProjectId ? { destinationProjectId } : {}
  const needsProject = chat?.projectId === "" && !destinationProjectId
  const messages = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (visible && match && chat?.items)
      messages.current
        ?.querySelector<HTMLElement>('[data-chat-match="true"]')
        ?.scrollIntoView({ block: "center" })
  }, [visible, match, chat?.items])
  const refreshList = () => cache.invalidateQueries({ queryKey: trpc.chat.pastSessions.queryKey() })
  const remove = useMutation(
    trpc.chat.deleteSaved.mutationOptions({
      onSuccess: () => {
        void refreshList()
        void cache.invalidateQueries({ queryKey: CHAT_SEARCH_KEY })
        void cache.invalidateQueries({ queryKey: trpc.chat.taskChats.queryKey() })
        void cache.invalidateQueries({ queryKey: trpc.chat.experimentChats.queryKey() })
        void cache.invalidateQueries({ queryKey: trpc.chat.experimentChoices.queryKey() })
        onDelete()
      },
      onError: () => {
        setDialog(null)
        void query.refetch()
      },
    }),
  )
  const resume = useMutation({
    mutationFn: (confirmedMode: "resume" | "new" | undefined) =>
      confirmedMode
        ? startOnce((launchId) =>
            client.chat.continueSaved.mutate({
              chatId,
              ...destination,
              confirm: true,
              confirmedMode,
              launchId,
            }),
          )
        : client.chat.continueSaved.mutate({ chatId, ...destination }),
    onSuccess: (result) => {
      if (result.status === "confirm") {
        setDialog(result.mode)
        return
      }
      setDialog(null)
      void refreshList()
      if (chat) onContinue(chat, result)
    },
    onError: () => setDialog(null),
  })
  const pending = resume.isPending || remove.isPending
  const error = query.error ?? resume.error ?? remove.error
  return (
    <div data-testid="saved-chat" className="flex min-h-0 flex-1 flex-col bg-background">
      {chat ? (
        <div className="flex flex-wrap items-center gap-2 border-border border-b px-4 py-2">
          <span className="me-auto truncate text-muted-foreground text-xs">
            {chatSource(chat)} · {t("Read only")}
          </span>
          {onOpen && <ChatLinks history={chat} onOpen={onOpen} visible={visible} />}
          <Button
            size="sm"
            variant="ghost"
            data-testid="past-chat-delete"
            disabled={pending || chat.running}
            title={chat.running ? t("You cannot delete a running session.") : undefined}
            onClick={() => {
              remove.reset()
              resume.reset()
              setDialog("delete")
            }}
          >
            {t("Delete")}
          </Button>
          {onContinueWith && (
            <Button
              size="sm"
              variant="outline"
              data-testid="past-chat-continue-with"
              disabled={pending || needsProject}
              onClick={() => onContinueWith(chat)}
            >
              {t("Continue with…")}
            </Button>
          )}
          <Button
            size="sm"
            data-testid="past-chat-continue"
            disabled={pending || needsProject}
            onClick={() => {
              remove.reset()
              resume.mutate(undefined)
            }}
          >
            {t("Continue")}
          </Button>
        </div>
      ) : null}
      {visible && error ? (
        <WindowNotice
          role="alert"
          testId="saved-chat-error"
          persistent={!!query.error}
          message={error.message}
        />
      ) : null}
      {!query.error ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div ref={messages} className="mx-auto flex max-w-3xl flex-col gap-3">
            <ChatMessages items={chat?.items} working={false} match={match} />
          </div>
        </div>
      ) : null}
      {dialog && chat && visible ? (
        <ConfirmAction
          key={dialog}
          mode={dialog}
          title={chat.title}
          pending={pending}
          onCancel={() => setDialog(null)}
          onConfirm={() =>
            dialog === "delete" ? remove.mutate({ chatId }) : resume.mutate(dialog)
          }
        />
      ) : null}
    </div>
  )
}

/** Put the prompt above every split pane. Focus Cancel so Enter cannot delete a chat. */
export function ConfirmAction({
  mode,
  title,
  pending,
  onCancel,
  onConfirm,
  confirmTestId,
}: {
  mode: Confirmation
  title: string
  pending: boolean
  onCancel: () => void
  onConfirm: () => void
  confirmTestId?: string
}) {
  const t = useTranslate()
  const panel = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  usePopupDismiss(!pending, [panel], onCancel)
  useEffect(() => {
    const previous = document.activeElement
    cancel.current?.focus()
    return () => {
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])
  const heading =
    mode === "delete"
      ? t("Delete saved chat?")
      : mode === "resume"
        ? t("Resume this session?")
        : t("Start a new session?")
  const body =
    mode === "delete"
      ? t("This deletes only PI Lab’s copy. The agent may still have its own.")
      : mode === "resume"
        ? t(
            "PI Lab cannot reliably detect sessions running outside PI Lab. Close this session there before continuing here.",
          )
        : t(
            "The agent’s transcript is gone. A new session will use the saved text as context. It will be a different session.",
          )
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-background/60 pt-[15vh]">
      <section
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="past-chat-dialog-title"
        data-testid="past-chat-dialog"
        className="w-[min(34rem,calc(100vw-2rem))] rounded-xl border border-border bg-popover p-5 shadow-xl"
      >
        <h2 id="past-chat-dialog-title" className="font-semibold">
          {heading}
        </h2>
        <p className="mt-2 truncate text-muted-foreground text-sm">{title}</p>
        <p className="mt-2 text-sm">{body}</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button ref={cancel} variant="ghost" disabled={pending} onClick={onCancel}>
            {t("Cancel")}
          </Button>
          <Button
            variant={mode === "delete" ? "destructive" : "default"}
            data-testid={confirmTestId ?? "past-chat-confirm"}
            disabled={pending}
            onClick={onConfirm}
          >
            {mode === "delete" ? t("Delete") : mode === "new" ? t("New session") : t("Continue")}
          </Button>
        </div>
      </section>
    </div>,
    document.body,
  )
}
