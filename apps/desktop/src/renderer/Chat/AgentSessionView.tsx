import { cn } from "@pi-lab/ui"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowLeftRight, MessageSquare, TerminalSquare } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import type { PastSession, SessionHistory } from "../../shared/clientApi"
import { DictationShortcut } from "../dictation/DictationShortcut"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import {
  readSessionView,
  useSwitchChat,
  useTerminalChat,
  writeSessionView,
} from "../preferences/preferences"
import { Terminal } from "../Terminal"
import type { PiLabTrpcClient } from "../trpc/client"
import { useTRPC } from "../trpc/react"
import { useServerCapability } from "../trpc/serverCapabilities"
import { ChatLinks } from "./ChatLinks"
import { ChatView } from "./ChatView"
import { StructuredView } from "./StructuredView"

interface AgentSessionViewProps {
  client: PiLabTrpcClient
  sessionId: string
  projectId?: string
  visible: boolean
  /** Keep the PTY sized to this pane while its terminal is visible and unfocused. */
  takesPaneSize?: boolean
  /** Only the focused pane can populate the shared Project footer. Lab has its own row. */
  footerSlot?: HTMLElement | null
  /** Buttons at the left of the bar above the session (e.g. Show task in Tasks), or null. */
  actions: ReactNode
  onChooseAgent?: () => void
  onContinueWith?: (chat: PastSession) => void
  onOpen?: (chat: PastSession) => void
  onChat?: (sessionId: string, chat: PastSession | null) => void
  onSwitchMode?: () => Promise<void>
}

/**
 * Terminal sessions can show their chat without stopping the PTY. Switching
 * modes explicitly replaces the session and resumes its conversation.
 */
export function AgentSessionView({
  client,
  sessionId,
  projectId,
  visible,
  takesPaneSize,
  footerSlot,
  actions,
  onChooseAgent,
  onContinueWith,
  onOpen,
  onChat,
  onSwitchMode,
}: AgentSessionViewProps) {
  const t = useTranslate()
  const scope = useRef<HTMLDivElement>(null)
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const chatAvailable = useServerCapability("chat-view")
  const [view, setView] = useState(() => readSessionView(sessionId))
  const [history, setHistory] = useState<SessionHistory | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const follow = chatAvailable && (!!onChat || (visible && !!onContinueWith))
  useEffect(() => {
    if (!follow) return
    const subscription = client.chat.sessionHistory.subscribe(
      { sessionId },
      {
        onData(next) {
          setHistory(next)
          onChat?.(sessionId, next?.chat ?? null)
          setHistoryError(null)
        },
        onError(error) {
          setHistory(null)
          onChat?.(sessionId, null)
          setHistoryError(error.message)
        },
      },
    )
    return () => {
      subscription.unsubscribe()
      setHistory(null)
    }
  }, [follow, client, onChat, sessionId])
  // A task can already be open beside a newly saved chat.
  const savedId = history?.chat.chatId
  useEffect(() => {
    if (savedId) void queryClient.invalidateQueries({ queryKey: trpc.chat.taskChats.queryKey() })
  }, [savedId, queryClient, trpc])
  // A run can create its first files while Chat is already open. Mark old results
  // stale immediately for navigation, then refresh once after a burst of saves.
  const workLinks = useServerCapability("chat-links")
  useEffect(() => {
    if (!visible || !workLinks || !history) return
    const scope = { projectId: history.chat.projectId }
    const listing = trpc.science.analysis.listFiles.queryKey(scope)
    void queryClient.invalidateQueries({ queryKey: listing, refetchType: "none" })
    const timer = setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: listing })
      void queryClient.invalidateQueries({ queryKey: trpc.chat.experimentChats.queryKey(scope) })
    }, 500)
    return () => clearTimeout(timer)
  }, [history, visible, workLinks, queryClient, trpc])
  const [wrapper] = useTerminalChat()
  const [switchingEnabled] = useSwitchChat()
  const showWrapper = wrapper && chatAvailable
  const canSwitch = useServerCapability("structured-chat") && switchingEnabled && !!onSwitchMode
  const structured = sessionId.startsWith("structured:")
  const [switching, setSwitching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  function switchMode(): void {
    if (!onSwitchMode || switching) return
    setSwitching(true)
    setError(null)
    void onSwitchMode()
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setSwitching(false))
  }
  function renderFooter(stats: ReactNode): ReactNode {
    if (!visible || footerSlot === null) return null
    const content = (
      <>
        {stats}
        <DictationShortcut testId="agent-session-dictation" scope={scope} />
      </>
    )
    return footerSlot ? (
      createPortal(content, footerSlot)
    ) : (
      <div className="@container flex h-6 shrink-0 items-center justify-end gap-3 px-2 text-xs empty:hidden">
        {content}
      </div>
    )
  }
  const shown = structured ? "chat" : showWrapper ? view : "terminal"
  const choose = (next: "terminal" | "chat"): void => {
    writeSessionView(sessionId, next)
    setView(next)
  }
  const changeAgent = history && onContinueWith ? () => onContinueWith(history.chat) : onChooseAgent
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
    <div ref={scope} className="flex min-h-0 flex-1 flex-col">
      {canSwitch || (!structured && showWrapper) || actions ? (
        <div className="flex h-7 shrink-0 items-center justify-end gap-0.5 border-border border-b px-2 has-[>div:only-child:empty]:hidden">
          <div className="flex min-w-0 flex-1 items-center overflow-x-auto">
            {actions}
            {history && onOpen && (
              <ChatLinks history={history} onOpen={onOpen} visible={visible && shown === "chat"} />
            )}
          </div>
          {shown === "chat" && !history?.usageLimit && action}
          {canSwitch && (
            <button
              type="button"
              disabled={switching}
              className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground text-xs hover:bg-muted hover:text-foreground disabled:opacity-50"
              title={t("Stop this session and resume the same conversation in the other mode.")}
              onClick={switchMode}
            >
              <ArrowLeftRight className="size-3.5" />
              {switching
                ? t("Switching…")
                : structured
                  ? t("Switch to terminal mode")
                  : t("Switch to structured chat")}
            </button>
          )}
          {!structured && showWrapper ? (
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
      {visible && historyError && (
        <WindowNotice role="alert" testId="session-history-error" message={historyError} />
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
      {error && <WindowNotice role="alert" testId="session-switch-error" message={error} />}
      {structured ? (
        <StructuredView
          key={sessionId}
          projectId={projectId}
          sessionId={sessionId}
          visible={visible}
          client={client}
          onChooseAgent={onChooseAgent}
          onContinue={changeAgent}
          renderFooter={renderFooter}
        />
      ) : (
        <div className="relative min-h-0 flex-1">
          <div
            className={cn("absolute inset-0 flex flex-col", shown === "chat" && "invisible")}
            aria-hidden={shown === "chat"}
          >
            <Terminal
              projectId={projectId}
              client={client}
              inputKind="agent"
              onExit={() => {
                void queryClient.invalidateQueries({ queryKey: trpc.chat.pastSessions.queryKey() })
                void queryClient.invalidateQueries({ queryKey: trpc.chat.taskChats.queryKey() })
                void queryClient.invalidateQueries({
                  queryKey: trpc.chat.experimentChats.queryKey(),
                })
                void queryClient.invalidateQueries({
                  queryKey: trpc.science.analysis.listFiles.queryKey(),
                })
              }}
              sessionId={sessionId}
              // Kept attached under the chat: the terminal answers the agent's
              // queries (cursor position, ...), which agents wait on (Codex for 2 s).
              visible={visible}
              takesPaneSize={visible && (takesPaneSize || shown === "chat")}
            />
          </div>
          {shown === "chat" ? (
            <div className="absolute inset-0 flex flex-col">
              <ChatView
                onChooseAgent={onChooseAgent}
                onContinue={changeAgent}
                projectId={projectId}
                client={client}
                sessionId={sessionId}
                visible={visible}
              />
            </div>
          ) : null}
        </div>
      )}
      {!structured && renderFooter(null)}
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
