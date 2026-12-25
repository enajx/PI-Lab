import { useMutation, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { type LiveAgentStatus, needsAgentInput } from "../../shared/agentStatus"
import type { Subagent } from "../../shared/subagents"
import { useTranslate } from "../i18n/language"
import { startOnce } from "../trpc/launch"
import { useTRPC, useTRPCClient } from "../trpc/react"

/** Native children have no PI Lab input channel. Only request a relay through their owner. */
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
  const busy = needsAgentInput(session) || session.state === "working"
  return (
    <>
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2 text-xs">
        {messages.error && <p role="alert">{messages.error.message}</p>}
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
          {t("No direct connection. Ask the parent session to relay your message.")}{" "}
          {session.agentId} · {sessionId.slice(-6)}
        </p>
        <textarea
          aria-label={t("Message to relay")}
          className="w-full rounded border border-border p-2"
          disabled={relay.isPending}
          value={draft}
          onChange={(e) => {
            relay.reset()
            setDraft(e.target.value)
          }}
        />
        {busy && <p>{t("Wait for the parent to be ready.")}</p>}
        <button
          type="button"
          className="rounded bg-accent px-2 py-1 disabled:opacity-50"
          disabled={!draft.trim() || busy || relay.isPending || !messages.isSuccess}
          onClick={() => relay.mutate()}
        >
          {t("Ask parent to relay")}
        </button>
        {relay.isSuccess && (
          <p role="status">{t("Relay requested. Delivery to the subagent is unconfirmed.")}</p>
        )}
        {relay.error && <p role="alert">{relay.error.message}</p>}
      </div>
    </>
  )
}
