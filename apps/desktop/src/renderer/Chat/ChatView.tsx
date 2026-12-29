import { cn } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { ChevronDown, ChevronRight } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import type { ChatItem, ChatPrompt, ChatView as ChatViewModel } from "../../shared/clientApi"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { Markdown } from "../routes/_shell/projects/components/RightSidebar/components/Markdown"
import type { PiLabTrpcClient } from "../trpc/client"
import { startOnce } from "../trpc/launch"
import { useTRPC } from "../trpc/react"
import { ChatActivity } from "./ChatActivity"
import { ChatAgent } from "./ChatAgent"
import { ChatDraft } from "./ChatDraft"
import { useChatImage } from "./ChatPlot"
import type { ChatMatch } from "./ChatSearch"
import { buttonAction, type PromptButton, promptButtons, workDuration } from "./promptButtons"

/** This document's id toward the server's terminals, for menu choices sent from chats. */
const CLIENT_ID = crypto.randomUUID()

interface ChatViewProps {
  onChooseAgent?: () => void
  onContinue?: () => void
  projectId?: string
  client: PiLabTrpcClient
  sessionId: string
  /** Whether the view is on screen; a hidden view does not follow the session. */
  visible: boolean
}

/**
 * A chat view of a terminal agent session (see `main/chat/chatService.ts`).
 * The agent keeps running in its terminal: the view shows its transcript
 * (messages, replies in full, its work as one collapsed line per stretch),
 * what it asks (a card in the chat or a bar above the input box, chosen in
 * Settings > Terminal), and sends what the user types, and the answers, into
 * the same terminal.
 */
export function ChatView({
  client,
  sessionId,
  visible,
  projectId,
  onChooseAgent,
  onContinue,
}: ChatViewProps) {
  const t = useTranslate()
  const image = useChatImage(sessionId, projectId)
  const [view, setView] = useState<ChatViewModel | null>(null)
  const [error, setError] = useState<string | null>(null)
  const trpc = useTRPC()
  const settings = useQuery(trpc.settings.get.queryOptions())
  const promptStyle = settings.data?.editor.chatPromptStyle ?? "cards"
  const scroller = useRef<HTMLDivElement | null>(null)
  const pinnedToBottom = useRef(true)

  useEffect(() => {
    if (!visible) return
    const subscription = client.chat.view.subscribe(
      { sessionId },
      {
        onData: (next) => setView(next),
        onError: (cause) => setError(String(cause)),
      },
    )
    return () => subscription.unsubscribe()
  }, [client, sessionId, visible])

  // Follow new items while the user has not scrolled up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each new view.
  useEffect(() => {
    const element = scroller.current
    if (element && pinnedToBottom.current) element.scrollTop = element.scrollHeight
  }, [view])

  const send = async (text: string): Promise<boolean> => {
    setError(null)
    const result = await startOnce((messageId) =>
      client.chat.send.mutate({ sessionId, messageId, text }),
    ).catch((cause: unknown) => {
      setError(String(cause))
      return null
    })
    if (result?.status === "draft") {
      setError(
        t(
          "The terminal has text you typed there and did not send. Send or clear it in the terminal view first.",
        ),
      )
      return false
    }
    if (result?.status === "not-sent") {
      setError(
        t("The message reached the agent's input line but was not sent. Check the terminal view."),
      )
      return false
    }
    if (result?.status === "prompt") {
      setError(t("The agent is asking something. Answer it above before sending a message."))
      return false
    }
    return result !== null
  }

  const answer = async (prompt: ChatPrompt, button: PromptButton, text: string | null) => {
    setError(null)
    const result = await startOnce((messageId) =>
      client.terminal.chooseOption.mutate({
        sessionId,
        messageId,
        clientId: CLIENT_ID,
        menuId: prompt.menu.id,
        action: buttonAction(button, text),
      }),
    ).catch((cause: unknown) => {
      setError(String(cause))
      return null
    })
    if (result?.status === "menu-changed") {
      setError(t("The agent's menu changed before your answer arrived. Nothing was sent."))
    }
  }

  if (view !== null && !view.supported) {
    return (
      <div data-testid="chat-view" className="p-4 text-muted-foreground text-sm">
        {t("This agent has no chat view. Use the terminal view.")}
      </div>
    )
  }
  const prompt = view?.prompt ?? null
  const empty = view?.items.length === 0 && !prompt
  return (
    <div data-testid="chat-view" className="flex min-h-0 flex-1 flex-col bg-background">
      <div
        ref={scroller}
        onScroll={(event) => {
          const element = event.currentTarget
          pinnedToBottom.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 40
        }}
        className={empty ? "min-h-0 flex-[3]" : "min-h-0 flex-1 overflow-y-auto px-4 py-3"}
      >
        <div className="mx-auto flex max-w-xl flex-col gap-3">
          <ChatMessages image={image} items={view?.items} working={view?.state === "working"} />
          {prompt && promptStyle === "cards" ? (
            <PromptPanel
              testId="chat-prompt-card"
              prompt={prompt}
              onAnswer={(button, text) => void answer(prompt, button, text)}
              className="rounded-md border border-border bg-muted/30 p-3"
            />
          ) : null}
        </div>
      </div>
      {prompt && promptStyle === "bar" ? (
        <PromptPanel
          testId="chat-prompt-bar"
          prompt={prompt}
          onAnswer={(button, text) => void answer(prompt, button, text)}
          className="border-border border-t bg-muted/30 px-4 py-2"
        />
      ) : null}
      <ChatInput
        agent={
          view && <ChatAgent agentId={view.agentId} onChoose={empty ? onChooseAgent : onContinue} />
        }
        projectId={projectId}
        state={view?.state ?? null}
        error={error}
        send={send}
        disabled={view?.state === "exited"}
      />
      {empty && <div aria-hidden className="flex-[2]" />}
    </div>
  )
}

/** The shared transcript, with no terminal subscription, prompts or input of its own. */
export function ChatMessages({
  image,
  items,
  working,
  match,
}: {
  image?: ReturnType<typeof useChatImage>
  match?: ChatMatch
  items: ChatItem[] | undefined
  working: boolean
}) {
  const t = useTranslate()
  if (!items)
    return <p className="text-muted-foreground text-sm">{t("Loading the conversation…")}</p>
  return items.map((item) => {
    const selected =
      match &&
      (item.kind === "work"
        ? item.steps.some((step) => step.id === match.itemId)
        : item.id === match.itemId)
        ? match
        : undefined
    return (
      <ChatItemRow
        image={image}
        key={selected ? JSON.stringify([item.id, selected.request]) : item.id}
        match={selected}
        item={item}
        running={working && item.kind === "work" && item === items.at(-1)}
      />
    )
  })
}

const matchStyle = "rounded-md ring-2 ring-ring ring-offset-2 ring-offset-background"

export function ChatItemRow({
  image,
  item,
  running,
  match,
  reactionBar,
}: {
  reactionBar?: ReactNode
  item: ChatItem
  running: boolean
  image?: ReturnType<typeof useChatImage>
  match?: ChatMatch
}) {
  const matchId = match?.itemId
  const t = useTranslate()
  const [open, setOpen] = useState(matchId !== undefined)
  if (item.kind === "compact")
    return (
      <div className="border-border border-t pt-2 text-center text-muted-foreground text-xs">
        {t("Context compacted")}
      </div>
    )
  const reactions =
    (item.kind === "user" || item.kind === "assistant") && item.reactions?.length ? (
      <div
        data-testid="chat-reactions"
        className={cn(
          "mt-1 flex max-w-full flex-wrap gap-1",
          item.kind === "user" && "justify-end",
        )}
      >
        {item.reactions.map((emoji, index) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: Reactions only append and the same emoji can be sent more than once.
            key={index}
            className="rounded-full border border-border bg-muted/60 px-2 py-0.5 text-sm"
          >
            {emoji}
          </span>
        ))}
      </div>
    ) : null
  if (item.kind === "user") {
    return (
      <div className="max-w-full self-end">
        <div
          data-testid="chat-user"
          data-chat-match={matchId ? true : undefined}
          className={cn(
            "cursor-text select-text self-end whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-foreground text-sm",
            matchId && matchStyle,
          )}
        >
          {item.text}
        </div>
        {reactions}
      </div>
    )
  }
  if (item.kind === "assistant") {
    return (
      <div className="group/reply relative">
        <div
          data-testid="chat-assistant"
          data-chat-match={matchId ? true : undefined}
          className={matchId ? matchStyle : undefined}
        >
          <Markdown image={image} content={item.text} />
        </div>
        <div className="flex flex-wrap items-start gap-x-1">
          {reactions}
          {reactionBar}
        </div>
      </div>
    )
  }
  const length = workDuration(item.workedMs)
  return (
    <div data-testid="chat-work" className="text-muted-foreground text-xs">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex items-center gap-1 hover:text-foreground"
      >
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        {running ? t("Working…") : `${t("Worked for")} ${length}`}
      </button>
      {open ? (
        <ul className="mt-1 ml-4 flex flex-col gap-1 border-border border-l pl-3">
          {item.steps.map((step) =>
            step.kind === "thinking" ? (
              <li key={step.id} className="cursor-text select-text whitespace-pre-wrap italic">
                {step.text}
              </li>
            ) : (
              <li
                key={step.id}
                data-chat-match={step.id === matchId ? true : undefined}
                className={cn(
                  "cursor-text select-text",
                  step.id === matchId && [matchStyle, "break-all"],
                )}
              >
                <span className={cn("font-mono", step.failed && "text-destructive")}>
                  {step.summary}
                </span>
                {step.id === matchId &&
                match?.commandSnippet &&
                !step.summary
                  .replace(/\s+/g, " ")
                  .includes(match.commandSnippet.replace(/^…|…$/g, "")) ? (
                  <code className="mt-1 block whitespace-pre-wrap text-foreground">
                    {match.commandSnippet}
                  </code>
                ) : null}
                {step.result ? (
                  <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted/40 px-2 py-1 font-mono">
                    {step.result}
                  </pre>
                ) : null}
              </li>
            ),
          )}
        </ul>
      ) : null}
    </div>
  )
}

/** A prompt's question and answer buttons, as a card or as the bar above the input box. */
function PromptPanel({
  prompt,
  onAnswer,
  className,
  testId,
}: {
  prompt: ChatPrompt
  onAnswer: (button: PromptButton, text: string | null) => void
  className: string
  testId: string
}) {
  const t = useTranslate()
  const [typing, setTyping] = useState<PromptButton | null>(null)
  const [text, setText] = useState("")
  const buttons = promptButtons(prompt)
  return (
    <div data-testid={testId} data-prompt-kind={prompt.kind} className={className}>
      <p className="font-medium text-foreground text-sm">{t(prompt.title)}</p>
      {prompt.detail ? (
        prompt.kind === "plan" ? (
          <div className="mt-2 max-h-64 overflow-y-auto">
            <Markdown content={prompt.detail} />
          </div>
        ) : (
          <pre className="mt-1 cursor-text select-text whitespace-pre-wrap font-mono text-muted-foreground text-xs">
            {prompt.detail}
          </pre>
        )
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {buttons.map((button) => (
          <button
            key={button.cancel ? "cancel" : button.option}
            type="button"
            onClick={() => (button.needsText ? setTyping(button) : onAnswer(button, null))}
            className={cn(
              "rounded-md border px-2.5 py-1 text-xs",
              button.primary
                ? "border-foreground/30 bg-foreground text-background hover:bg-foreground/90"
                : "border-border bg-background text-foreground hover:bg-muted",
            )}
          >
            {t(button.label)}
          </button>
        ))}
      </div>
      {typing ? (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (text.trim().length === 0) return
            onAnswer(typing, text)
            setTyping(null)
            setText("")
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: the user just asked to type this answer.
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={typing.label}
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm outline-none"
          />
          <button
            type="submit"
            className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-muted"
          >
            {t("Send")}
          </button>
        </form>
      ) : null}
    </div>
  )
}

const STATE_LABELS: Record<ChatViewModel["state"], string> = {
  starting: "Starting",
  ready: "Ready",
  working: "Working",
  waiting: "Waiting for you",
  done: "Done",
  exited: "The agent has exited",
}

function ChatInput({
  agent,
  projectId,
  state,
  error,
  send,
  disabled,
}: {
  projectId?: string
  agent: ReactNode
  state: ChatViewModel["state"] | null
  error: string | null
  send: (text: string) => Promise<boolean>
  disabled: boolean
}) {
  const t = useTranslate()
  const [text, setText] = useState("")
  const [sending, setSending] = useState(false)
  const submit = async (): Promise<void> => {
    const message = text.trim()
    if (message.length === 0 || sending) return
    setSending(true)
    const sent = await send(message)
    setSending(false)
    if (sent) setText("")
  }
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-1 px-4 py-2">
      <ChatDraft
        projectId={projectId}
        text={text}
        setText={setText}
        disabled={disabled}
        busy={sending}
        onSubmit={submit}
      />
      <div className="flex items-center justify-between gap-2 text-muted-foreground text-xs">
        {state === "ready" || state === "working" ? (
          <ChatActivity working={state === "working"} />
        ) : (
          <span data-testid="chat-state">{state ? t(STATE_LABELS[state]) : ""}</span>
        )}
        {sending ? <span>{t("Sending…")}</span> : null}
        {agent}
      </div>
      {error ? <WindowNotice role="alert" testId="chat-error" message={error} /> : null}
    </div>
  )
}
