import { Button } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useLayoutEffect, useRef, useState } from "react"
import type { PastSession, StartSessionResult } from "../../shared/clientApi"
import { useTranslate } from "../i18n/language"
import { useMachineScope } from "../machines/machines"
import { projectRoute } from "../machines/projectRoute"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC } from "../trpc/react"
import { useServerCapability } from "../trpc/serverCapabilities"
import { type SavedChatTarget, useOpenSavedChat } from "./ChatSearch"
import { ContinueWithDialog } from "./ContinueWithDialog"
import { SavedChatView } from "./PastSessions"

/** Use the existing read-only chat view without inventing a project for a scratch directory. */
export default function NoProjectChat({
  target,
  onBack,
  onLaunch,
}: {
  target: SavedChatTarget
  onBack: () => void
  onLaunch: () => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const machineId = useMachineScope()?.machineId ?? null
  const navigate = useNavigate()
  const openSavedChat = useOpenSavedChat()
  const panel = useRef<HTMLDivElement>(null)
  const [chosen, setChosen] = useState("")
  const [handoff, setHandoff] = useState<PastSession | null>(null)
  const projects = useQuery(trpc.projects.list.queryOptions())
  const projectId = projects.data?.find((p) => p.id === chosen)?.id ?? ""
  const supported = useServerCapability("chat-handoff")
  const agents = useQuery(trpc.agents.list.queryOptions(undefined, { enabled: !!handoff }))
  const capabilities = useQuery(
    trpc.projects.capabilities.queryOptions(
      { id: projectId },
      { enabled: !!handoff && !!projectId },
    ),
  )
  useLayoutEffect(() => {
    panel.current?.focus()
  }, [])

  /** Show the running tab on its own machine, as Tasks does for a live session. */
  const show = (agentId: string, label: string, result: StartSessionResult) => {
    onLaunch()
    void navigate({
      ...projectRoute(machineId, projectId),
      search: {
        notificationId: `import-session-${result.sessionId}`,
        notificationKind: "agent",
        notificationSessionId: result.sessionId,
        notificationWorkspaceId: result.workspaceId,
        notificationAgentId: agentId,
        notificationLabel: label,
      },
    })
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("Close")}
        className="absolute inset-0"
        onClick={onBack}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={target.title}
        tabIndex={-1}
        data-testid="unassigned-chat-view"
        className="app-no-drag relative flex h-full max-h-[44rem] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl outline-none"
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            !handoff &&
            event.currentTarget.contains(event.target as Node)
          )
            onBack()
        }}
      >
        <div className="flex items-center justify-between gap-3 border-border border-b px-4 py-2">
          <span className="truncate font-medium text-sm">
            {t("No project")} · {target.title}
          </span>
          <Button variant="ghost" size="sm" onClick={onBack}>
            {t("Back to chats")}
          </Button>
        </div>
        <div className="flex items-center justify-between gap-3 border-border border-b bg-muted/40 px-4 py-3 text-sm">
          {projects.error ? (
            <WindowNotice
              role="alert"
              testId="chat-projects-error"
              message={projects.error.message}
            />
          ) : projects.data?.length ? (
            <>
              <div>
                <label htmlFor="chat-project-choice">
                  {t("Choose a project to continue this chat.")}
                </label>
                <p className="text-muted-foreground text-xs">
                  {t("Continuing with the same agent adds this chat to the selected project.")}
                </p>
              </div>
              <select
                id="chat-project-choice"
                data-testid="chat-project-choice"
                className="max-w-[40%] truncate rounded-md border border-border bg-background px-2 py-1"
                value={projectId}
                onChange={(event) => setChosen(event.currentTarget.value)}
              >
                <option value="">{t("Choose a project")}</option>
                {projects.data.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <p className="text-muted-foreground">
              {projects.isPending
                ? t("Loading…")
                : t("No project yet. Add a project to continue this chat.")}
            </p>
          )}
        </div>
        <SavedChatView
          chatId={target.chatId}
          visible
          match={
            target.itemId
              ? { itemId: target.itemId, commandSnippet: target.commandSnippet, request: 1 }
              : undefined
          }
          destinationProjectId={projectId}
          onOpen={openSavedChat}
          onDelete={onBack}
          onContinue={({ agentId, agentLabel }, result) => show(agentId, agentLabel, result)}
          onContinueWith={supported ? setHandoff : undefined}
        />
        {handoff && projectId && (
          <ContinueWithDialog
            source={handoff}
            destinationProjectId={projectId}
            agents={agents.data ?? []}
            gitAvailable={capabilities.data?.git === true}
            onClose={() => setHandoff(null)}
            onStarted={(agentId, result) =>
              show(
                agentId,
                agents.data?.find((agent) => agent.id === agentId)?.label ?? agentId,
                result,
              )
            }
          />
        )}
      </div>
    </div>
  )
}
