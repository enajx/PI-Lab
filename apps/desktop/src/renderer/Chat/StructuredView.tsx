import { useQuery } from "@tanstack/react-query"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { attachReactions, ChatBuilder } from "../../main/chat/build"
import type { Event } from "../../main/chat/structured/protocol"
import type { ChatItem } from "../../shared/clientApi"
import { useTranslate } from "../i18n/language"
import { useMachineScope } from "../machines/machines"
import { WindowNotice } from "../notifications/WindowNotice"
import type { PiLabTrpcClient } from "../trpc/client"
import { useTRPC } from "../trpc/react"
import type { RouterInputs } from "../trpc/types"
import { ChatActivity } from "./ChatActivity"
import { ChatAgent } from "./ChatAgent"
import { useChatImage } from "./ChatPlot"
import { ChatUsage } from "./ChatUsage"
import { ChatItemRow } from "./ChatView"
import { ReactionBar } from "./ReactionBar"
import { StructuredComposer, StructuredPrompt } from "./StructuredChat"

type Handlers = Parameters<PiLabTrpcClient["chat"]["structuredView"]["subscribe"]>[1]
type Snapshot = Parameters<NonNullable<Handlers["onData"]>>[0]
type JournalPage = Snapshot["page"]
type JournalItem = JournalPage["items"][number]
type Command = RouterInputs["chat"]["structuredCommand"]["command"]

/** Delta rows are full replacements, including when a tool result follows a call. */
function merge(rows: JournalItem[], page: JournalPage): JournalItem[] {
  if (page.reset) return page.items
  if (!page.items.length) return rows
  const byId = new Map(rows.map((row) => [row.id, row]))
  for (const row of page.items) byId.set(row.id, row)
  return [...byId.values()].sort((a, b) => a.position - b.position)
}

/** Keep work grouped as in terminal chats, with a new group after a context boundary. */
function history(rows: JournalItem[]) {
  const items: ChatItem[] = []
  const reactions: Extract<Event, { type: "reaction" }>[] = []
  let usage: Extract<Event, { type: "usage" }> | undefined
  let builder = new ChatBuilder()
  for (const row of rows) {
    for (const event of row.events) {
      switch (event.type) {
        case "reaction":
          reactions.push(event)
          break
        case "compact":
          items.push(...builder.items([]), {
            kind: "compact",
            id: event.id,
            at: event.at,
            text: "Context compacted",
          })
          builder = new ChatBuilder()
          break
        case "usage":
          usage = event
          break
        case "tool-call":
          builder.add([{ ...event, input: event.input ?? null }])
          break
        case "user":
        case "assistant":
        case "tool-result":
        case "thinking":
        case "turn-end":
          builder.add([event])
      }
    }
  }
  items.push(...builder.items([]))
  return { items: attachReactions(items, reactions, "live"), usage }
}

/** Keep the cursor while hidden. A socket reconnect starts a new subscription at the last received page. */
export function StructuredView({
  projectId,
  client,
  sessionId,
  visible,
  onChooseAgent,
  onContinue,
  renderFooter,
}: {
  projectId?: string
  client: PiLabTrpcClient
  sessionId: string
  visible: boolean
  onChooseAgent?: () => void
  onContinue?: () => void
  renderFooter?: (stats: ReactNode) => ReactNode
}) {
  const t = useTranslate()
  const image = useChatImage(sessionId, projectId)
  const machineId = useMachineScope()?.machineId ?? "local"
  const settings = useQuery(useTRPC().settings.get.queryOptions())
  const style = settings.data?.editor.chatPromptStyle ?? "cards"
  const [view, setView] = useState<Snapshot | null>(null)
  const [rows, setRows] = useState<JournalItem[]>([])
  const [error, setError] = useState<string | null>(null)
  const [attempt, retry] = useState(0)
  const cursor = useRef<number | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const { items, usage } = useMemo(() => history(rows), [rows])

  // biome-ignore lint/correctness/useExhaustiveDependencies: retry after the connection drops.
  useEffect(() => {
    if (!visible) return
    let live = true
    let opened = false
    let timer: ReturnType<typeof setTimeout> | undefined
    function reconnect() {
      if (!live || timer) return
      timer = setTimeout(() => retry((n) => n + 1), 500)
    }
    const subscription = client.chat.structuredView.subscribe(
      { sessionId, cursor: cursor.current },
      {
        onData(next) {
          if (!live) return
          opened = true
          clearTimeout(timer)
          timer = undefined
          cursor.current = next.page.cursor
          setRows((previous) => merge(previous, next.page))
          setView(next)
          setError(null)
        },
        onError(cause) {
          if (!live) return
          setError(cause.message)
          if (!cause.data) reconnect()
        },
        onConnectionStateChange(state) {
          if (live && state.state === "connecting" && state.error && opened) {
            live = false
            retry((n) => n + 1)
          }
        },
      },
    )
    return () => {
      live = false
      clearTimeout(timer)
      subscription.unsubscribe()
    }
  }, [client, visible, sessionId, attempt])

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow each update while pinned.
  useEffect(() => {
    const element = scroller.current
    if (element && pinned.current) element.scrollTop = element.scrollHeight
  }, [view])
  async function send(command: Command): Promise<void> {
    await client.chat.structuredCommand.mutate({ sessionId, command })
  }
  const prompts = view?.prompts.map((prompt) => (
    <StructuredPrompt
      key={prompt.id}
      prompt={prompt}
      style={style}
      onAnswer={(id, answer) => send({ type: "answer", id, answer })}
    />
  ))
  const uncertain = view?.uncertain
  const stats = <ChatUsage usage={usage} limits={view?.limits} />
  const problem = error || view?.error
  const empty = view && !items.length && !prompts?.length && !view.interrupted.length && !uncertain
  return (
    <div data-testid="chat-view" className="flex min-h-0 flex-1 flex-col bg-background">
      <div
        className={empty ? "min-h-0 flex-[3]" : "min-h-0 flex-1 overflow-y-auto px-4 py-3"}
        ref={scroller}
        onScroll={(e) => {
          const node = e.currentTarget
          pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40
        }}
      >
        <div className="mx-auto flex max-w-xl flex-col gap-3">
          {!view && !error && (
            <p className="text-muted-foreground text-sm">{t("Loading the conversation…")}</p>
          )}
          {items.map((item, i) => (
            <ChatItemRow
              image={image}
              key={item.kind === "work" ? `work:${item.steps[0]?.id}` : `${item.kind}:${item.id}`}
              item={item}
              reactionBar={
                item.kind === "assistant" &&
                !view?.closed &&
                !uncertain &&
                settings.data?.editor.chatReactionShortcuts && (
                  <ReactionBar
                    shortcuts={settings.data.editor.chatReactionShortcuts}
                    onReact={(emoji) =>
                      send({ type: "react", id: crypto.randomUUID(), target: item.id, emoji })
                    }
                  />
                )
              }
              running={!!view?.working && i === items.length - 1}
            />
          ))}
          {view?.interrupted.map((prompt) => (
            <div key={prompt.id} className="rounded-md border border-border p-3 text-sm">
              <p>
                {t(
                  "PI Lab restarted before you answered. The agent was asked to continue and ask again if needed.",
                )}
              </p>
              <p className="font-medium">{prompt.title}</p>
              {prompt.questions?.map((q) => (
                <p key={q.id}>{q.text}</p>
              ))}
              {prompt.detail && (
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-xs">
                  {prompt.detail}
                </pre>
              )}
            </div>
          ))}
          {style === "cards" && prompts}
        </div>
      </div>
      {style === "bar" && prompts}
      {view &&
        (view.closed || view.prompts.length ? (
          <span
            data-testid="chat-state"
            className="mx-auto w-full max-w-xl px-4 py-1 text-muted-foreground text-xs"
          >
            {view.closed ? t("The agent has exited") : t("Waiting for you")}
          </span>
        ) : (
          <ChatActivity working={view.working} />
        ))}
      {visible && problem && (
        <WindowNotice
          role="alert"
          testId="structured-session-error"
          persistent={!view}
          message={problem}
        />
      )}
      {uncertain && (
        <div className="px-4 py-1 text-sm">
          {t("Delivery is uncertain. Check the conversation before continuing.")}
          <button
            type="button"
            className="ml-2 rounded border border-border px-2 py-1 text-xs"
            onClick={() => {
              setError(null)
              void send({ type: "acknowledge", id: uncertain }).catch((cause) =>
                setError(String(cause)),
              )
            }}
          >
            {t("Continue without resending")}
          </button>
        </div>
      )}
      {view && (
        <StructuredComposer
          agentId={view.agentId}
          projectId={projectId}
          agent={<ChatAgent agentId={view.agentId} onChoose={empty ? onChooseAgent : onContinue} />}
          controls={view.controls}
          queued={view.queued}
          working={view.working}
          disabled={view.closed || !!uncertain}
          onSend={(message, delivery) => send({ type: "send", message, delivery })}
          onConfigure={async (controls) => {
            await send({ type: "configure", controls })
            if (projectId && controls.model) {
              const key = `pi-lab.agentStart.${machineId}.${projectId}.${view.agentId}.structured`
              // A model change invalidates only the old model's legacy permission overrides.
              const {
                permissionMode: _mode,
                sandbox: _sandbox,
                approvalPolicy: _policy,
                ...previous
              } = JSON.parse(localStorage.getItem(key) ?? "{}")
              localStorage.setItem(key, JSON.stringify({ ...previous, model: controls.model }))
            }
          }}
          onInterrupt={() => send({ type: "interrupt" })}
          goal={view.goal}
          onGoal={
            view.agentId === "codex" ? (command) => send({ type: "goal", command }) : undefined
          }
        />
      )}
      {empty && <div aria-hidden className="flex-[2]" />}
      {renderFooter ? (
        renderFooter(stats)
      ) : (
        <div className="@container px-3 text-end text-xs empty:hidden">{stats}</div>
      )}
    </div>
  )
}
