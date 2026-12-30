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

/** A session to start: `label` names its tab and `prompt` is its first message. */
export interface ProjectChat {
  projectId: string
  label: string
  prompt: string
}

/**
 * Start the project's agent, else the default one, in the project folder and open it. `name` starts
 * the ids of the requests and notices. `onOpened` runs once the session shows.
 */
export function useProjectChat({ name, onOpened }: { name: string; onOpened: () => void }): {
  start: (chat: ProjectChat) => void
  pending: boolean
  notice: ReactNode
} {
  const t = useTranslate()
  const client = useTRPCClient()
  const navigate = useNavigate()
  const machineId = useMachineScope()?.machineId
  const chat = useMutation({
    mutationFn: async ({ projectId, label, prompt }: ProjectChat) => {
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
          // The session works with the project's own files, so it needs no worktree.
          workspaceMode: "main",
          prompt,
        }),
      )
      navigateToProjectAgent(
        navigate,
        { machineId, projectId, agentId, label, ...session },
        `${name}-${session.sessionId}`,
      )
      onOpened()
    },
  })
  return {
    start: chat.mutate,
    pending: chat.isPending,
    notice: chat.isPending ? (
      <WindowNotice role="status" testId={`${name}-starting`} message={t("Starting…")} persistent />
    ) : chat.error ? (
      <WindowNotice
        key={chat.submittedAt}
        role="alert"
        testId={`${name}-error`}
        message={chat.error.message}
      />
    ) : null,
  }
}
