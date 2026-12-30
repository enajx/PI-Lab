import { useMutation } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { useTranslate } from "../../../i18n/language"
import { useMachineScope } from "../../../machines/machines"
import { navigateToProjectAgent } from "../../../notifications/agentNavigation"
import { WindowNotice } from "../../../notifications/WindowNotice"
import { resolveLaunchAgentId } from "../../../preferences/preferences"
import { startOnce } from "../../../trpc/launch"
import { useTRPCClient } from "../../../trpc/react"

/** A paper to talk about: `file` is a path on the project's machine, used instead of the link. */
export interface ChatPaper {
  title: string
  authors: string[]
  year?: number
  source: { file: string } | { link: string }
}

/** The first message of the session. */
function paperPrompt({ title, authors, year, source }: ChatPaper): string {
  return [
    "I want to have a conversation to understand this paper and how it is relevant to this project.",
    [
      `Title: ${title}`,
      ...(authors.length ? [`Authors: ${authors.join(", ")}`] : []),
      ...(year ? [`Year: ${year}`] : []),
      "file" in source ? `File: ${source.file}` : `Link: ${source.link}`,
    ].join("\n"),
    "Read the paper first. Start with a short summary and its relevance to this project. Then wait for my questions.",
  ].join("\n\n")
}

/** "Chat with agent": start the project's agent, else the default one, on a paper and open it. */
export function usePaperChat(): {
  start: (projectId: string, paper: ChatPaper) => void
  pending: boolean
  notice: ReactNode
} {
  const t = useTranslate()
  const client = useTRPCClient()
  const navigate = useNavigate()
  const machineId = useMachineScope()?.machineId
  const chat = useMutation({
    mutationFn: async ({ projectId, paper }: { projectId: string; paper: ChatPaper }) => {
      const [choice, settings] = await Promise.all([
        client.agents.projectChoice.query({ projectId }),
        client.settings.get.query(),
      ])
      const agentId =
        choice.agentId ?? resolveLaunchAgentId(settings.agents.defaultAgentId ?? undefined)
      const session = await startOnce((launchId) =>
        client.sessions.start.mutate({
          projectId,
          agentId,
          launchId,
          origin: "project",
          // The session reads and discusses, so it needs no worktree of its own.
          workspaceMode: "main",
          prompt: paperPrompt(paper),
        }),
      )
      navigateToProjectAgent(
        navigate,
        { machineId, projectId, agentId, label: paper.title, ...session },
        `paper-chat-${session.sessionId}`,
      )
    },
  })
  return {
    start: (projectId, paper) => chat.mutate({ projectId, paper }),
    pending: chat.isPending,
    notice: chat.isPending ? (
      <WindowNotice
        role="status"
        testId="paper-chat-starting"
        message={t("Starting…")}
        persistent
      />
    ) : chat.error ? (
      <WindowNotice
        key={chat.submittedAt}
        role="alert"
        testId="paper-chat-error"
        message={chat.error.message}
      />
    ) : null,
  }
}
