import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { ListTodo, Microscope } from "lucide-react"
import type { PastSession, SavedChat, SessionHistory } from "../../shared/clientApi"
import { useTranslate } from "../i18n/language"
import { useMachineScope } from "../machines/machines"
import { WindowNotice } from "../notifications/WindowNotice"
import { useShowAnalysisSection } from "../preferences/preferences"
import { useTRPC } from "../trpc/react"
import { RequiresCapability } from "../trpc/serverCapabilities"
import { useOpenSavedChat } from "./ChatSearch"
import { useExperimentChats, useResultsFiles } from "./useExperimentChats"

const linkStyle =
  "flex max-w-64 shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground text-xs underline decoration-muted-foreground/50 underline-offset-2 hover:bg-accent hover:text-foreground"

/** Open the precise task or experiment on the same machine as this chat. */
function WorkLinks({ chat }: { chat: PastSession }) {
  const t = useTranslate()
  const navigate = useNavigate()
  const trpc = useTRPC()
  const machineId = useMachineScope()?.machineId
  const project = { ...(machineId ? { machineId } : {}), projectId: chat.projectId }
  const tasks = useQuery(
    trpc.chat.chatTasks.queryOptions({ chatId: chat.chatId }, { staleTime: 0, gcTime: 0 }),
  )
  const [showAnalysis] = useShowAnalysisSection()
  const projectId = showAnalysis ? chat.projectId : null
  const { listing, allFiles } = useResultsFiles(projectId)
  const links = useExperimentChats(projectId, allFiles)
  const error = tasks.error ?? listing.error ?? links.error
  return (
    <>
      {tasks.data?.map(({ relPath, taskId }) => (
        <button
          type="button"
          key={`${relPath}#id/${taskId}`}
          className={linkStyle}
          data-testid="chat-task-link"
          title={`${relPath} #id/${taskId}`}
          onClick={() =>
            void navigate({
              to: "/science/tasks",
              search: { ...project, taskRelPath: relPath, taskId },
            })
          }
        >
          <ListTodo className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">#id/{taskId}</span>
        </button>
      ))}
      {showAnalysis &&
        links.data
          ?.filter((link) => link.chat.chatId === chat.chatId)
          .map(({ experiment, source }) => (
            <button
              type="button"
              key={experiment}
              className={linkStyle}
              data-testid="chat-experiment-link"
              title={experiment}
              onClick={() =>
                void navigate({
                  to: "/science/analysis",
                  search: { ...project, experiment },
                })
              }
            >
              <Microscope className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{experiment}</span>
              {source === "found" && <span className="shrink-0">({t("found by PI Lab")})</span>}
            </button>
          ))}
      {error && <WindowNotice role="alert" testId="chat-links-error" message={error.message} />}
    </>
  )
}

/** Open either end of a continuation as saved history, leaving the live session alone. */
export function ChatLinks({
  history,
  onOpen,
  visible,
}: {
  history: SavedChat | SessionHistory
  onOpen: (chat: PastSession) => void
  visible: boolean
}) {
  const t = useTranslate()
  const openLinked = useOpenSavedChat()
  const current = "chat" in history ? history.chat : history
  const link = (chat: PastSession, from: boolean) => (
    <button
      key={chat.chatId}
      type="button"
      data-testid={from ? "continued-from" : "continued-to"}
      className={linkStyle}
      onClick={() =>
        (chat.projectId === current.projectId || !openLinked ? onOpen : openLinked)(chat)
      }
      title={chat.title}
    >
      {(from ? t("From {agent}") : t("Continued in {agent}")).replace("{agent}", chat.agentLabel)}
    </button>
  )
  return (
    <>
      {history.continuedFrom && link(history.continuedFrom, true)}
      {history.continuedTo?.map((chat) => link(chat, false))}
      {visible && current.projectId && (
        <RequiresCapability capability="chat-links">
          <WorkLinks chat={current} />
        </RequiresCapability>
      )}
    </>
  )
}
