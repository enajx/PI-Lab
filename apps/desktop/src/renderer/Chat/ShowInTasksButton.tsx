import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { ListTodo } from "lucide-react"
import { useTranslate } from "../i18n/language"
import { useMachineScope } from "../machines/machines"
import { useTRPC } from "../trpc/react"

/**
 * Open the TODO item associated with the agent session.
 * Nothing for a session started without a task.
 */
export function ShowInTasksButton({ sessionId }: { sessionId: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const navigate = useNavigate()
  const machineId = useMachineScope()?.machineId ?? null
  const sessions = useQuery(trpc.sessions.taskSessions.queryOptions(undefined, { staleTime: 0 }))
  const session = sessions.data?.find((entry) => entry.sessionId === sessionId)
  if (!session) return null
  return (
    <button
      type="button"
      data-testid="session-show-in-tasks"
      data-feature-help={t("Open this agent’s task in Tasks")}
      onClick={() =>
        void navigate({
          to: "/science/tasks",
          search: {
            ...(machineId ? { machineId } : {}),
            projectId: session.projectId,
            taskRelPath: session.taskRelPath,
            taskId: session.taskId,
          },
        })
      }
      className="flex h-6 items-center gap-1 rounded px-1.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground"
    >
      <ListTodo className="size-3.5" aria-hidden />
      {t("Show task in Tasks")}
    </button>
  )
}
