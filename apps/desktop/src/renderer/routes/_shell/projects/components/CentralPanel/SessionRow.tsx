import type { AgentSessionOrigin } from "@pi-lab/local-db"
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query"
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react"
import type { PastSession } from "../../../../../../shared/clientApi"
import { useMachineScope } from "../../../../../machines/machines"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useTRPCClient } from "../../../../../trpc/react"
import { useServerCapability } from "../../../../../trpc/serverCapabilities"
import { isProjectEditorMounted } from "../../-workspaceEditorOperations"
import {
  latexWorkspaceKey,
  readProjectWorkspaceState,
  sessionPanelWorkspaceKey,
  subscribeProjectWorkspaceState,
  writeProjectWorkspaceState,
} from "../../-workspaceState"
import { useTabMenu } from "./TabMenu"
import type { CentralPanelController, SessionPane } from "./useCentralPanel"

type SessionRequest = { sessionId: string } & (
  | { type: "select" | "close" }
  | { type: "rename"; name: string }
  | { type: "fork"; chat: PastSession }
)

function sessionRequestKey(projectId: string, origin: AgentSessionOrigin) {
  return ["session-row-action", projectId, origin]
}

/** The destination panel owns confirmation, stopping the process and launching the fork. */
export function useSessionRequest(
  controller: CentralPanelController,
  close: (pane: SessionPane) => void,
  fork: (pane: SessionPane, chat: PastSession) => void,
) {
  const cache = useQueryClient()
  const key = sessionRequestKey(controller.projectId, controller.handoffOrigin)
  const { data: request } = useQuery<SessionRequest | null>({ queryKey: key, queryFn: skipToken })
  useEffect(() => {
    if (!request || cache.getQueryData(key) !== request) return
    const pane = controller.sessions.find((session) => session.sessionId === request.sessionId)
    if (!pane) return
    cache.setQueryData(key, null)
    switch (request.type) {
      case "select":
        return controller.selectSession(pane.id)
      case "close":
        return close(pane)
      case "rename":
        return controller.renameSession(pane.id, request.name)
      case "fork":
        return fork(pane, request.chat)
    }
  }, [cache, key, request, controller, close, fork])
}

/** Only retain transcript titles in the window's query cache, never in tab recovery. */
export function sessionTitleKey(sessionId: string) {
  return ["session-title", sessionId]
}

/** A session link in the project list or the Project Agents box. */
export function SessionRow({
  projectId,
  sessionId,
  origin,
  label,
  onOpen,
  children,
  className,
  testId,
}: {
  projectId: string
  sessionId: string
  origin: AgentSessionOrigin
  label: string
  onOpen: () => void
  children: (name: string) => ReactNode
  className: string
  testId: string
}) {
  const client = useTRPCClient()
  const cache = useQueryClient()
  const machine = useMachineScope()
  const view = !machine && (origin === "latex" || origin === "analysis") ? origin : "project"
  const stateKey =
    view === "latex"
      ? latexWorkspaceKey(projectId)
      : view === "analysis"
        ? sessionPanelWorkspaceKey(view, projectId)
        : projectId
  const pane = useSyncExternalStore(subscribeProjectWorkspaceState, () =>
    readProjectWorkspaceState(stateKey, true)?.sessions.find(
      (session) => session.sessionId === sessionId,
    ),
  )
  const { data: title } = useQuery<string | null>({
    queryKey: sessionTitleKey(sessionId),
    queryFn: skipToken,
  })
  const name = pane?.sessionName ?? title ?? label
  const request = (action: SessionRequest) => {
    cache.setQueryData(sessionRequestKey(projectId, view), action)
    onOpen()
  }
  const canFork = useServerCapability("chat-fork") && pane?.restore?.outcome !== "failed"
  const [chat, setChat] = useState<PastSession | null>(null)
  const [error, setError] = useState<string | null>(null)
  const menu = useTabMenu(
    name,
    {
      rename: (name) => {
        const state = readProjectWorkspaceState(stateKey, true)
        if (state && pane && !isProjectEditorMounted(stateKey)) {
          writeProjectWorkspaceState(stateKey, {
            ...state,
            sessions: state.sessions.map((item) =>
              item.sessionId === sessionId ? { ...item, sessionName: name } : item,
            ),
          })
        } else request({ sessionId, type: "rename", name })
      },
      close: () => request({ sessionId, type: "close" }),
      fork: chat && canFork ? () => request({ sessionId, type: "fork", chat }) : undefined,
    },
    undefined,
  )

  // Only look up the saved conversation while the menu is open.
  useEffect(() => {
    if (!menu.isOpen || !canFork) return
    const sub = client.chat.sessionHistory.subscribe(
      { sessionId },
      {
        onData: (history) => setChat(history?.chat.projectId === projectId ? history.chat : null),
        onError: (cause) => setError(cause.message),
      },
    )
    return () => {
      sub.unsubscribe()
      setChat(null)
    }
  }, [client, menu.isOpen, canFork, projectId, sessionId])

  return (
    <>
      {menu.renameInput ?? (
        <button
          type="button"
          ref={menu.triggerRef}
          data-testid={testId}
          data-origin={origin}
          aria-haspopup="menu"
          onContextMenu={menu.open}
          onKeyDown={menu.onTriggerKeyDown}
          onClick={() => request({ sessionId, type: "select" })}
          className={className}
        >
          {children(name)}
        </button>
      )}
      {menu.popup}
      {error && <WindowNotice role="alert" testId="session-menu-error" message={error} />}
    </>
  )
}
