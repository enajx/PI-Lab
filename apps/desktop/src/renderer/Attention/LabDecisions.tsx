import { Button, Input } from "@pi-lab/ui"
import { type ReactNode, useEffect, useState } from "react"
import { StructuredPrompt, type StructuredPromptProps } from "../Chat/StructuredChat"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPCClient } from "../trpc/react"
import { isWaitingAgent, type MachineItem } from "./attentionList"
import { useAttentionItems } from "./useAttentionItems"
import { useDecisionOptions } from "./useDecisionOptions"

/** The orchestrator manages this server's project. Only show its other waiting threads. */
export function LabDecisions({ projectId, sessionId }: { projectId: string; sessionId: string }) {
  const { items, sources } = useAttentionItems()
  const error = sources.find((source) => source.machineId === null)?.error
  return (
    <div className="max-h-[40%] shrink-0 overflow-auto">
      {error && <WindowNotice role="alert" testId="lab-decisions-error" message={error} />}
      {items.map(
        (item) =>
          isWaitingAgent(item) &&
          item.machineId === null &&
          item.projectId === projectId &&
          (item.link.sessionId !== sessionId || sessionId.startsWith("structured:")) && (
            <ThreadDecision
              key={JSON.stringify([item.key, item.fingerprint])}
              item={item}
              sessionId={item.link.sessionId}
              childrenOnly={sessionId === item.link.sessionId}
            />
          ),
      )}
    </div>
  )
}

/** Follow each menu independently, including replies made from the thread or inbox. */
function ThreadDecision({
  item,
  sessionId,
  childrenOnly,
}: {
  item: MachineItem
  sessionId: string
  childrenOnly: boolean
}) {
  return sessionId.startsWith("structured:") ? (
    <StructuredDecision item={item} sessionId={sessionId} childrenOnly={childrenOnly} />
  ) : (
    <TerminalDecision item={item} sessionId={sessionId} />
  )
}

/** Structured chats identify each pending request directly. */
function StructuredDecision({
  item,
  sessionId,
  childrenOnly,
}: {
  item: MachineItem
  sessionId: string
  childrenOnly: boolean
}) {
  const client = useTRPCClient()
  const [prompts, setPrompts] = useState<readonly StructuredPromptProps["prompt"][]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const subscription = client.chat.structuredView.subscribe(
      { sessionId, cursor: null },
      {
        onData: (next) => {
          setPrompts(next.plainQuestion ? [next.plainQuestion] : next.prompts)
          setError(null)
        },
        onError: (cause) => {
          setPrompts([])
          setError(cause.message)
        },
      },
    )
    return () => subscription.unsubscribe()
  }, [sessionId, client])
  if (!prompts.length && !error) return null
  return (
    <>
      {error && <WindowNotice role="alert" testId="structured-decision-error" message={error} />}
      {prompts
        .filter((prompt) => !childrenOnly || prompt.childConversationId)
        .map((prompt) => (
          <Card
            key={prompt.id}
            item={item}
            sessionId={sessionId}
            childId={
              prompt.childConversationId ? `${sessionId}:${prompt.childConversationId}` : null
            }
          >
            <StructuredPrompt
              prompt={prompt}
              style="cards"
              onAnswer={async (id, answer) => {
                await client.chat.structuredCommand.mutate({
                  sessionId,
                  command: { type: "answer", id, answer },
                })
              }}
            />
          </Card>
        ))}
    </>
  )
}

/** Keep the conversation in the centre while opening this exact live thread on the right. */
function Card({
  item,
  sessionId,
  childId,
  children,
}: {
  item: MachineItem
  sessionId: string
  childId: string | null
  children: ReactNode
}) {
  const t = useTranslate()
  const open = () =>
    window.dispatchEvent(
      new CustomEvent("pi-lab:open-thread", {
        detail: { projectId: item.projectId, sessionId, childId },
      }),
    )
  return (
    <section
      data-testid="lab-decision"
      className="border-border border-b bg-muted/30 px-3 py-2 text-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-muted-foreground text-xs">
          {item.title} · {sessionId.slice(-6)}
        </span>
        <Button variant="ghost" size="sm" onClick={open}>
          {t("Open thread")}
        </Button>
      </div>
      {children}
    </section>
  )
}

/** Follow the terminal menu while Action needed polls for changes. */
function TerminalDecision({ item, sessionId }: { item: MachineItem; sessionId: string }) {
  const agent = useDecisionOptions(item)
  const t = useTranslate()
  const [answered, setAnswered] = useState<string | null>(null)
  const id = agent.prompt?.menu.id ?? agent.question?.id ?? null
  if (agent.loading || agent.inactive || (answered && (id === answered || !id))) return null
  return (
    <Card item={item} sessionId={sessionId} childId={null}>
      {agent.error && (
        <WindowNotice role="alert" testId="terminal-decision-error" message={agent.error} />
      )}
      {id ? (
        <Answer key={id} agent={agent} done={() => setAnswered(id)} />
      ) : (
        <p>{t("Needs your input")}</p>
      )}
    </Card>
  )
}

/** Reset typed answers and errors on every new prompt. */
function Answer({
  agent,
  done,
}: {
  agent: ReturnType<typeof useDecisionOptions>
  done: () => void
}) {
  const { prompt, question, options, choose, reply } = agent
  const t = useTranslate()
  const [draft, setDraft] = useState("")
  const [typing, setTyping] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = (answer: Promise<boolean>) => {
    setError(null)
    setBusy(true)
    answer
      .then((finished) => {
        if (finished) done()
        else {
          setTyping(null)
          setDraft("")
          setBusy(false)
        }
      })
      .catch((cause: Error) => {
        setError(cause.message)
        setBusy(false)
      })
  }
  return (
    <>
      <p className="whitespace-pre-wrap break-words font-medium">
        {prompt?.title ?? question?.text}
      </p>
      {prompt?.detail && (
        <pre className="mt-1 whitespace-pre-wrap break-words text-xs">{prompt.detail}</pre>
      )}
      <div className="mt-1 flex flex-wrap gap-1">
        {options.map((label, index) => {
          const option = prompt?.menu.options[index]
          return (
            <Button
              key={option?.key ?? "submit"}
              size="sm"
              variant="outline"
              className="h-auto whitespace-normal text-left"
              disabled={busy}
              aria-pressed={option?.checked ?? undefined}
              onClick={() => {
                if (option?.freeText) {
                  setTyping(index)
                  setDraft("")
                } else submit(choose(index))
              }}
            >
              {option?.checked ? "✓ " : ""}
              {label}
              {option?.detail && ` · ${option.detail}`}
            </Button>
          )
        })}
      </div>
      {(typing !== null || !prompt) && (
        <form
          className="mt-1 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!busy && draft.trim())
              submit(typing === null ? reply(draft) : choose(typing, draft))
          }}
        >
          <Input
            aria-label={t("Answer")}
            disabled={busy}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
            {t("Submit")}
          </Button>
        </form>
      )}
      {error && <WindowNotice role="alert" testId="decision-answer-error" message={error} />}
    </>
  )
}
