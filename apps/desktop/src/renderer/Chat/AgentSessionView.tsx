import { cn } from "@pi-lab/ui"
import { useQueryClient } from "@tanstack/react-query"
import { MessageSquare, TerminalSquare } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import type { PastSession, SessionHistory } from "../../shared/clientApi"
import { useTranslate } from "../i18n/language"
import { readSessionView, writeSessionView } from "../preferences/preferences"
import { Terminal } from "../Terminal"
import type { PiLabTrpcClient } from "../trpc/client"
import { useTRPC } from "../trpc/react"
import { useServerCapability } from "../trpc/serverCapabilities"
import { ChatLinks } from "./ChatLinks"
import { ChatView } from "./ChatView"

interface AgentSessionViewProps {
  client: PiLabTrpcClient
  sessionId: string
  visible: boolean
  /** Buttons at the left of the bar above the session (e.g. Show in Tasks), or null. */
  actions: ReactNode
  onContinueWith?: (chat: PastSession) => void
  onOpen?: (chat: PastSession) => void
}

/**
 * An agent session's pane with a toggle between its terminal and a chat
 * view of the same session. The terminal stays mounted while the chat shows
 * (it only stops receiving output), so switching back shows the live session.
 */
export function AgentSessionView({
  client,
  sessionId,
  visible,
  actions,
  onContinueWith,
  onOpen,
}: AgentSessionViewProps) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const chatAvailable = useServerCapability("chat-view")
  const [view, setView] = useState(() => readSessionView(sessionId))
  const [history, setHistory] = useState<SessionHistory | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const follow = visible && !!onContinueWith && chatAvailable
  useEffect(() => {
    if (!follow) return
    const subscription = client.chat.sessionHistory.subscribe(
      { sessionId },
      {
        onData(next) {
          setHistory(next)
          setHistoryError(null)
        },
        onError(error) {
          setHistory(null)
          setHistoryError(error.message)
        },
      },
    )
    return () => {
      subscription.unsubscribe()
      setHistory(null)
    }
  }, [follow, client, sessionId])
  // A task can already be open beside a newly saved chat.
  const savedId = history?.chat.chatId
  useEffect(() => {
    if (savedId) void queryClient.invalidateQueries({ queryKey: trpc.chat.taskChats.queryKey() })
  }, [savedId, queryClient, trpc])
  // A run can create its first files while Chat is already open. Mark old results
  // stale immediately for navigation, then refresh once after a burst of saves.
  const workLinks = useServerCapability("chat-links")
  useEffect(() => {
    if (!workLinks || !history) return
    const scope = { projectId: history.chat.projectId }
    const listing = trpc.science.analysis.listFiles.queryKey(scope)
    void queryClient.invalidateQueries({ queryKey: listing, refetchType: "none" })
    const timer = setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: listing })
      void queryClient.invalidateQueries({ queryKey: trpc.chat.experimentChats.queryKey(scope) })
    }, 500)
    return () => clearTimeout(timer)
  }, [history, workLinks, queryClient, trpc])
  const shown = chatAvailable ? view : "terminal"
  const choose = (next: "terminal" | "chat"): void => {
    writeSessionView(sessionId, next)
    setView(next)
  }
  const action =
    history && onContinueWith ? (
      <button
        type="button"
        data-testid="session-continue-with"
        className={cn(
          "shrink-0 rounded px-1.5 py-0.5 text-xs hover:bg-accent",
          history.usageLimit &&
            "border border-border bg-background px-2 py-1 font-medium shadow-xs",
        )}
        onClick={() => onContinueWith(history.chat)}
      >
        {t("Continue with…")}
      </button>
    ) : null
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {chatAvailable || actions ? (
        <div className="flex h-7 shrink-0 items-center justify-end gap-0.5 border-border border-b px-2">
          <div className="flex min-w-0 flex-1 items-center overflow-x-auto">
            {actions}
            {history && onOpen && (
              <ChatLinks history={history} onOpen={onOpen} visible={visible && shown === "chat"} />
            )}
          </div>
          {shown === "chat" && !history?.usageLimit && action}
          {chatAvailable ? (
            <>
              <ViewButton
                testId="session-view-terminal"
                active={shown === "terminal"}
                onClick={() => choose("terminal")}
                label={t("Terminal")}
                icon={<TerminalSquare className="size-3.5" />}
              />
              <ViewButton
                testId="session-view-chat"
                active={shown === "chat"}
                onClick={() => choose("chat")}
                label={t("Chat")}
                icon={<MessageSquare className="size-3.5" />}
              />
            </>
          ) : null}
        </div>
      ) : null}
      {historyError && (
        <p role="alert" className="px-3 py-1 text-destructive text-xs">
          {historyError}
        </p>
      )}
      {history?.usageLimit && (
        <div
          role="status"
          data-testid="chat-usage-limit"
          className="flex shrink-0 items-center gap-2 border-border border-b bg-muted px-3 py-1 text-sm"
        >
          {t("Usage limit reached.")} {action}
        </div>
      )}
      {/* The terminal stays laid out under the chat (unseen), so the PTY keeps the pane's size. */}
      <div className="relative min-h-0 flex-1">
        <div
          className={cn("absolute inset-0 flex flex-col", shown === "chat" && "invisible")}
          aria-hidden={shown === "chat"}
        >
          <Terminal
            client={client}
            inputKind="agent"
            onExit={() => {
              void queryClient.invalidateQueries({ queryKey: trpc.chat.pastSessions.queryKey() })
              void queryClient.invalidateQueries({ queryKey: trpc.chat.taskChats.queryKey() })
              void queryClient.invalidateQueries({ queryKey: trpc.chat.experimentChats.queryKey() })
              void queryClient.invalidateQueries({
                queryKey: trpc.science.analysis.listFiles.queryKey(),
              })
            }}
            sessionId={sessionId}
            // Kept attached under the chat: the terminal answers the agent's
            // queries (cursor position, ...), which agents wait on (Codex for 2 s).
            visible={visible}
            takesPaneSize={visible && shown === "chat"}
          />
        </div>
        {shown === "chat" ? (
          <div className="absolute inset-0 flex flex-col">
            <ChatView client={client} sessionId={sessionId} visible={visible} />
          </div>
        ) : null}
      </div>
    </div>
  )
}

function ViewButton(props: {
  testId: string
  active: boolean
  onClick: () => void
  label: string
  icon: React.ReactNode
}) {
  return (
    <button
      type="button"
      data-testid={props.testId}
      aria-pressed={props.active}
      onClick={props.onClick}
      className={cn(
        "flex items-center gap-1 rounded px-1.5 py-0.5 text-xs",
        props.active
          ? "bg-muted text-foreground"
          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
      )}
    >
      {props.icon}
      {props.label}
    </button>
  )
}
