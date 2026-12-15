import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { ListTodo } from "lucide-react"
import { useTranslate } from "../i18n/language"
import { useMachineScope } from "../machines/machines"
import { useTRPC } from "../trpc/react"

/**
 * Above an agent session started for a TODO item: a button that opens Tasks
 * with this session in the central area and its task in the right panel.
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
      data-feature-help={t("Show this agent session in Tasks, next to the task it works on")}
      onClick={() =>
        void navigate({
          to: "/science/tasks",
          search: {
            ...(machineId ? { machineId } : {}),
            projectId: session.projectId,
            taskSessionId: session.sessionId,
          },
        })
      }
      className="flex h-6 items-center gap-1 rounded px-1.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground"
    >
      <ListTodo className="size-3.5" aria-hidden />
      {t("Show in Tasks")}
    </button>
  )
}
