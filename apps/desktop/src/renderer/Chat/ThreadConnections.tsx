import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { GitPullRequest, ListTodo } from "lucide-react"
import type { LiveAgentStatus } from "../../shared/agentStatus"
import { useTranslate } from "../i18n/language"
import { useMachineScope } from "../machines/machines"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC } from "../trpc/react"
import { RequiresCapability } from "../trpc/serverCapabilities"

const linkStyle =
  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground"

interface ThreadConnectionsProps {
  projectId: string
  session: LiveAgentStatus
}

/** Show the work connections shared by the session's thread and subagents. */
export function ThreadConnections(props: ThreadConnectionsProps) {
  return (
    <RequiresCapability capability="thread-connections">
      <SessionConnections {...props} />
    </RequiresCapability>
  )
}

function SessionConnections({ projectId, session }: ThreadConnectionsProps) {
  const t = useTranslate()
  const trpc = useTRPC()
  const navigate = useNavigate()
  const machineId = useMachineScope()?.machineId
  const { data, error } = useQuery(
    trpc.sessions.threadConnections.queryOptions(
      { projectId, sessionId: session.sessionId },
      // The agent may switch branches between visits to the same thread.
      { staleTime: 0, gcTime: 0, retry: false },
    ),
  )
  if (error) {
    return <WindowNotice role="alert" testId="thread-connections-error" message={error.message} />
  }
  if (!data?.pullRequest && !data?.task) return null

  const { pullRequest, task } = data
  return (
    <section
      aria-label={t("Session connections")}
      className="flex flex-wrap gap-1 px-2"
      data-testid="thread-connections"
    >
      {pullRequest && (
        <a
          href={pullRequest.url}
          target="_blank"
          rel="noreferrer"
          title={t("Open the pull request on GitHub")}
          className={linkStyle}
          data-testid="thread-pull-request"
        >
          <GitPullRequest className="size-3.5" aria-hidden />
          GitHub #{pullRequest.number}
        </a>
      )}
      {task && (
        <button
          type="button"
          title={`${task.relPath} #id/${task.id}`}
          className={linkStyle}
          data-testid="thread-task-link"
          onClick={() =>
            void navigate({
              to: "/science/tasks",
              search: {
                ...(machineId ? { machineId } : {}),
                projectId,
                taskRelPath: task.relPath,
                taskId: task.id,
              },
            })
          }
        >
          <ListTodo className="size-3.5" aria-hidden />
          #id/{task.id}
        </button>
      )}
    </section>
  )
}
