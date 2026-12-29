import { useNavigate } from "@tanstack/react-router"
import { useOpenSavedChat } from "../Chat/ChatSearch"
import { projectRoute } from "../machines/projectRoute"
import { navigateToProjectAgent } from "../notifications/agentNavigation"
import type { OpenTarget } from "./graphModel"

/** Open what a node stands for: a project, a live session, a task or a past session. */
export function useOpenTarget(): (target: OpenTarget) => void {
  const navigate = useNavigate()
  const openSavedChat = useOpenSavedChat()
  return (target) => {
    if (target.kind === "chat") {
      if (!openSavedChat) throw new Error("The agent graph needs ChatSearchProvider")
      openSavedChat(target.chat)
    } else if (target.kind === "session")
      navigateToProjectAgent(
        navigate,
        { ...target.session, label: target.label },
        crypto.randomUUID(),
      )
    else if (target.kind === "task")
      void navigate({
        to: "/science/tasks",
        search: {
          projectId: target.projectId,
          taskRelPath: target.relPath,
          taskId: target.taskId ?? undefined,
        },
      })
    else void navigate(projectRoute(null, target.projectId))
  }
}
