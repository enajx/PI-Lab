import { useMutation, useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { type LiveAgentStatus, needsAgentInput } from "../../shared/agentStatus"
import type { Subagent } from "../../shared/subagents"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { startOnce } from "../trpc/launch"
import { useTRPC, useTRPCClient } from "../trpc/react"
import { StructuredPrompt, type StructuredPromptProps } from "./StructuredChat"

/** The owning session receives and resolves the provider's original request. */
function ChildDecisions({ child }: { child: Subagent }) {
  const client = useTRPCClient()
  const { sessionId, id } = child
  const [prompts, setPrompts] = useState<StructuredPromptProps["prompt"][]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const subscription = client.chat.structuredView.subscribe(
      { sessionId, cursor: null },
      {
        onData: (view) => {
          setError(null)
          setPrompts(
            view.closed
              ? []
              : view.prompts.filter(
                  (prompt) =>
                    prompt.childConversationId &&
                    `${sessionId}:${prompt.childConversationId}` === id,
                ),
          )
        },
        onError: (error) => {
          setPrompts([])
          setError(error.message)
        },
      },
    )
    return () => subscription.unsubscribe()
  }, [client, sessionId, id])
  if (error) return <WindowNotice role="alert" testId="child-decision-error" message={error} />
  return prompts.map((prompt) => (
    <StructuredPrompt
      key={prompt.id}
      prompt={prompt}
      style="cards"
      onAnswer={async (id, answer) => {
        await client.chat.structuredCommand.mutate({
          sessionId,
          command: { type: "answer", id, answer },
        })
      }}
    />
  ))
}

/** Direct input and asking the parent to relay are separate actions. */
export function ChildThread({
  projectId,
  session,
  child,
}: {
  projectId: string
  session: LiveAgentStatus
  child: Subagent
}) {
  const trpc = useTRPC()
  const client = useTRPCClient()
  const t = useTranslate()
  const [draft, setDraft] = useState("")
  const { sessionId } = session
  const scope = { projectId, sessionId, childId: child.id }
  const messages = useQuery({
    ...trpc.sessions.threadTranscript.queryOptions(scope),
    refetchInterval: 2500,
    retry: false,
  })
  const direct = useQuery({
    ...trpc.sessions.canSendToChild.queryOptions(scope),
    enabled: session.agentId === "codex" && sessionId.startsWith("structured:"),
    refetchInterval: 2500,
    retry: false,
  })
  const canSend = direct.isSuccess && direct.data
  const send = useMutation({
    mutationFn: async () => client.sessions.sendToChild.mutate({ ...scope, text: draft.trim() }),
    retry: false,
    onSuccess: () => {
      setDraft("")
      void messages.refetch()
    },
    onError: () => {
      void direct.refetch()
    },
  })
  const relay = useMutation({
    mutationFn: async () => {
      const current = await client.sessions.subagents.query({ projectId })
      if (!current.some((c) => c.sessionId === sessionId && c.id === child.id))
        throw Error(t("Thread unavailable"))
      const id = child.id.slice(sessionId.length + 1)
      const text = `Relay this message only to the subagent with ID ${id}. If it cannot be reached, report that. Do not answer for it. Message: ${draft.trim()}`
      if (sessionId.startsWith("structured:")) {
        await startOnce((messageId) =>
          client.chat.structuredCommand.mutate({
            sessionId,
            command: { type: "send", delivery: "queue", message: { id: messageId, text } },
          }),
        )
      } else {
        const result = await startOnce((messageId) =>
          client.chat.send.mutate({ sessionId, messageId, text }),
        )
        if (result.status !== "sent" && result.status !== "duplicate")
          throw Error(t("Relay not sent. Check the parent terminal."))
      }
    },
    onSuccess: () => setDraft(""),
  })
  const pending = send.isPending || relay.isPending
  const busy = needsAgentInput(session) || session.state === "working"
  return (
    <>
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2 text-xs">
        {child.pendingDecision && <ChildDecisions child={child} />}
        {messages.error && (
          <WindowNotice
            role="alert"
            testId="child-thread-messages-error"
            message={messages.error.message}
          />
        )}
        {messages.data?.length === 0 && <p>{t("No messages reported yet.")}</p>}
        {messages.data?.map((m) => (
          <div key={m.id} className="whitespace-pre-wrap wrap-anywhere">
            <strong>{m.type === "assistant" ? child.name : t("Request")}</strong>
            <p>{m.text}</p>
          </div>
        ))}
      </div>
      <div className="space-y-1 border-border border-t p-2 text-xs">
        <p>
          {canSend
            ? t("Direct input available.")
            : t("No direct connection. Ask the parent session to relay your message.")}{" "}
          {session.agentId} · {sessionId.slice(-6)}
        </p>
        <textarea
          aria-label={canSend ? t("Message to subagent") : t("Message to relay")}
          className="w-full rounded border border-border p-2"
          disabled={pending}
          value={draft}
          onChange={(e) => {
            relay.reset()
            send.reset()
            setDraft(e.target.value)
          }}
        />
        {direct.error && (
          <WindowNotice
            role="alert"
            testId="child-thread-direct-error"
            message={direct.error.message}
          />
        )}
        {canSend && (
          <button
            type="button"
            className="mr-2 rounded bg-accent px-2 py-1 disabled:opacity-50"
            disabled={!draft.trim() || pending || !messages.isSuccess}
            onClick={() => send.mutate()}
          >
            {t("Send directly")}
          </button>
        )}
        {send.isSuccess && <p role="status">{t("Codex accepted the message.")}</p>}
        {send.error && (
          <WindowNotice
            role="alert"
            testId="child-thread-send-error"
            message={send.error.message}
          />
        )}
        {busy && !canSend && <p>{t("Wait for the parent to be ready.")}</p>}
        <button
          type="button"
          className="rounded bg-accent px-2 py-1 disabled:opacity-50"
          disabled={!draft.trim() || busy || pending || !messages.isSuccess}
          onClick={() => relay.mutate()}
        >
          {t("Ask parent to relay")}
        </button>
        {relay.isSuccess && (
          <p role="status">{t("Relay requested. Delivery to the subagent is unconfirmed.")}</p>
        )}
        {relay.error && (
          <WindowNotice
            role="alert"
            testId="child-thread-relay-error"
            message={relay.error.message}
          />
        )}
      </div>
    </>
  )
}
