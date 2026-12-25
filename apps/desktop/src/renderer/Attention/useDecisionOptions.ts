import { useEffect, useState } from "react"
import type { ChatPrompt, MenuAction } from "../../shared/clientApi"
import { useTranslate } from "../i18n/language"
import { machineRuntime } from "../machines/machineRuntime"
import type { PiLabTrpcClient } from "../trpc/client"
import { startOnce } from "../trpc/launch"
import { useTRPCClient } from "../trpc/react"
import type { MachineItem } from "./attentionList"

const CLIENT_ID = crypto.randomUUID()

interface Question {
  id: string
  text: string
}

interface SessionPrompt {
  client: PiLabTrpcClient
  sessionId: string
  prompt: ChatPrompt | null
  question: Question | null
  inactive: boolean
  error: string | null
}

/** Follow the focused agent's live menu and send answers to the machine that showed it. */
export function useDecisionOptions(item: MachineItem | undefined): {
  prompt: ChatPrompt | null
  question: Question | null
  inactive: boolean
  options: string[]
  loading: boolean
  error: string | null
  reply: (text: string) => Promise<boolean>
  choose: (index: number, text?: string) => Promise<boolean>
} {
  const t = useTranslate()
  const local = useTRPCClient()
  const sessionId = item?.link.to === "agent" ? item.link.sessionId : null
  const client = sessionId && item?.machineId ? machineRuntime(item.machineId).client : local
  const [view, setView] = useState<SessionPrompt | null>(null)

  useEffect(() => {
    setView(null)
    if (!sessionId) return
    const subscription = client.chat.view.subscribe(
      { sessionId },
      {
        onData: ({ prompt, items, state }) => {
          const last = state === "waiting" && !prompt ? items.at(-1) : null
          const question = last?.kind === "assistant" ? last : null
          setView({
            client,
            sessionId,
            prompt,
            question,
            inactive: state !== "waiting" && !prompt,
            error: null,
          })
        },
        onError: (cause) =>
          setView({
            client,
            sessionId,
            prompt: null,
            question: null,
            inactive: false,
            error: String(cause),
          }),
      },
    )
    return () => subscription.unsubscribe()
  }, [client, sessionId])

  // Session ids can repeat on different machines. Never show the previous session's choices.
  const current = view?.client === client && view.sessionId === sessionId ? view : null
  const prompt = current?.prompt ?? null
  const options = prompt?.menu.options.map((option) => option.label) ?? []
  if (prompt?.menu.multiSelect) options.push(t("Submit"))

  const choose = async (index: number, text?: string): Promise<boolean> => {
    const menu = prompt?.menu
    if (!menu || !sessionId) throw new Error(t("No active prompt."))
    const option = menu.options[index]
    let action: MenuAction
    if (menu.multiSelect && index === menu.options.length) action = { kind: "submit" }
    else if (!option) throw new Error(t("No such option."))
    else if (option.freeText) {
      if (!text?.trim()) throw new Error(t("Enter an answer."))
      action = { kind: "text", option: option.key, text }
    } else action = { kind: "choose", option: option.key }
    const result = await startOnce((messageId) =>
      client.terminal.chooseOption.mutate({
        sessionId,
        clientId: CLIENT_ID,
        messageId,
        menuId: menu.id,
        action,
      }),
    )
    if (result.status === "menu-changed") {
      throw new Error(t("The agent's menu changed before your answer arrived. Nothing was sent."))
    }
    return result.status === "sent" && result.finished
  }
  const question = item?.detail === "question" ? (current?.question ?? null) : null
  const reply = async (text: string): Promise<boolean> => {
    if (!question || !sessionId || !text.trim()) throw new Error(t("No active prompt."))
    const result = await startOnce((messageId) =>
      client.chat.send.mutate({ sessionId, messageId, text }),
    )
    if (result.status === "sent" || result.status === "duplicate") return true
    throw new Error(t("Answer not sent. Check the thread before trying again."))
  }
  return {
    question,
    reply,
    inactive: current?.inactive ?? false,
    prompt,
    options,
    choose,
    loading: sessionId !== null && !current,
    error: current?.error ?? null,
  }
}
