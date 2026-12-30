import { getAgent } from "@pi-lab/shared/agents/catalog"
import { cn } from "@pi-lab/ui"
import { useMutation, useQuery } from "@tanstack/react-query"
import { CheckCircle2, CircleHelp, X } from "lucide-react"
import { useId, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import type { PastSession, StartSessionResult } from "../../shared/clientApi"
import { AgentStart, type BuildPlace, type LaunchChoice } from "../components/AgentStart"
import { keepTabInside } from "../components/windowFocus"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { startOnce } from "../trpc/launch"
import { useTRPCClient } from "../trpc/react"

interface Props {
  source: PastSession
  destinationProjectId?: string
  origin?: "project" | "latex" | "analysis" | "tasks"
  agents: readonly { id: string; label: string; available: boolean }[]
  gitAvailable: boolean
  onClose: () => void
  onStarted: (agentId: string, result: StartSessionResult) => void
}

/** Preview the saved conversation on its own machine. Edits live only in this dialog. */
export function ContinueWithDialog({
  source,
  destinationProjectId,
  origin,
  agents,
  gitAvailable,
  onClose,
  onStarted,
}: Props) {
  const t = useTranslate()
  const client = useTRPCClient()
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    node?.querySelector<HTMLElement>("input:checked")?.focus()
    return () => node?.close()
  }, [])

  const choices = agents.filter(
    (agent) => agent.id !== source.agentId && getAgent(agent.id) !== undefined,
  )
  const [selected, setSelected] = useState<string>()
  const agent =
    choices.find((item) => item.available && item.id === selected) ??
    choices.find((item) => item.available)
  const agentId = agent?.id ?? ""
  const [model, setModel] = useState<string | null>()
  const [edit, setEdit] = useState<string>()
  const { chatId } = source
  const preview = useQuery({
    queryKey: ["handoffPreview", chatId, agentId, model],
    queryFn: () => client.chat.handoffPreview.query({ chatId, agentId, model: model ?? null }),
    enabled: !!agent && model !== undefined,
    gcTime: 0,
    retry: false,
  })
  const text = edit ?? preview.data?.text ?? ""
  const excess = preview.data
    ? new TextEncoder().encode(text).byteLength - preview.data.maxBytes
    : 0
  const launch = useMutation({
    gcTime: 0,
    mutationFn: ({ workspaceMode, choice }: { workspaceMode: BuildPlace; choice: LaunchChoice }) =>
      startOnce((launchId) =>
        client.chat.continueWith.mutate({
          chatId,
          ...(destinationProjectId && { destinationProjectId }),
          agentId,
          workspaceMode,
          origin,
          ...choice,
          text,
          launchId,
        }),
      ),
    onSuccess: (result) => onStarted(agentId, result),
  })
  const error = preview.error ?? launch.error
  return createPortal(
    <dialog
      ref={dialog}
      data-testid="continue-with-dialog"
      aria-modal="true"
      aria-labelledby={id}
      aria-describedby={`${id}-description`}
      className="app-no-drag m-auto max-h-[calc(100vh-2rem)] w-[calc(100vw-2rem)] max-w-lg overflow-y-auto rounded-lg border border-border bg-background text-foreground shadow-xl backdrop:bg-background/75 backdrop:backdrop-blur-sm"
      onKeyDown={keepTabInside}
      onCancel={(event) => {
        event.preventDefault()
        if (!launch.isPending) onClose()
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !launch.isPending) onClose()
      }}
    >
      <div className="flex items-start justify-between gap-2 border-border border-b p-4">
        <div>
          <h2 id={id} className="font-semibold text-sm">
            {t("Continue with…")}
          </h2>
          <p id={`${id}-description`} className="mt-1 text-muted-foreground text-xs">
            {t(
              "The new session gets text only. {agent} keeps its memory and the original chat.",
            ).replace("{agent}", source.agentLabel)}
          </p>
        </div>
        <button type="button" aria-label={t("Close")} disabled={launch.isPending} onClick={onClose}>
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <form onSubmit={(event) => event.preventDefault()}>
        <fieldset className="min-w-0 p-4 pb-3" disabled={launch.isPending}>
          <div className="mb-3 grid grid-cols-3 gap-2">
            {choices.map((item) => (
              <label
                key={item.id}
                className={cn(
                  "flex items-center justify-between gap-1 rounded-lg border px-3 py-2 text-sm has-focus-visible:ring-2",
                  item.id === agentId ? "border-primary bg-primary/5" : "border-border",
                  item.available ? "cursor-pointer hover:bg-accent/40" : "text-muted-foreground",
                )}
              >
                <input
                  type="radio"
                  className="sr-only"
                  name={id}
                  aria-label={item.label}
                  checked={item.id === agentId}
                  disabled={!item.available}
                  onChange={() => {
                    setSelected(item.id)
                    setModel(undefined)
                    launch.reset()
                  }}
                />
                {item.label}
                {item.available ? (
                  <CheckCircle2 className="size-4 text-emerald-600" aria-label={t("Detected")} />
                ) : (
                  <CircleHelp className="size-4" aria-label={t("Not detected")} />
                )}
              </label>
            ))}
          </div>
          {agent ? (
            <>
              <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                <label htmlFor={`${id}-text`}>
                  {t("Text for {agent}").replace("{agent}", agent.label)}
                </label>
                <span className="text-muted-foreground">
                  {preview.isPending
                    ? t("Loading…")
                    : preview.data?.truncated
                      ? t("First request and recent messages")
                      : null}
                </span>
              </div>
              <textarea
                id={`${id}-text`}
                data-testid="continue-with-text"
                className="block h-38 w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-sm"
                value={text}
                disabled={!preview.data && edit === undefined}
                onChange={(event) => setEdit(event.target.value)}
                spellCheck={false}
              />
              <p className="my-2 text-muted-foreground text-xs">
                {t(
                  "{agent} and its provider can also read the full original chat, including tool output, even if you edit this text. The private file is removed when the new session ends.",
                ).replace("{agent}", agent.label)}
              </p>
              {excess > 0 && (
                <p role="alert" className="mb-2 text-destructive text-xs">
                  {t("Shorten the text by {bytes} bytes to fit this model.").replace(
                    "{bytes}",
                    String(excess),
                  )}
                </p>
              )}
              {error && (
                <WindowNotice role="alert" testId="chat-continue-error" message={error.message} />
              )}
              <AgentStart
                currentMachineOnly
                projectId={destinationProjectId ?? source.projectId}
                agentId={agentId}
                autonomous={false}
                dialog
                gitAvailable={gitAvailable}
                onModelChange={setModel}
                onStart={async (workspaceMode, choice) => {
                  await launch.mutateAsync({ workspaceMode, choice })
                }}
              >
                {(start, disabled) => (
                  <div className="mt-3 flex justify-end gap-2 border-border border-t pt-3">
                    <button
                      type="button"
                      className="rounded px-3 py-1.5 text-sm hover:bg-accent"
                      onClick={onClose}
                    >
                      {t("Cancel")}
                    </button>
                    <button
                      type="submit"
                      className="rounded bg-primary px-3 py-1.5 text-primary-foreground text-sm disabled:opacity-50"
                      disabled={
                        disabled || !preview.data || !!preview.error || excess > 0 || !text.trim()
                      }
                      onClick={start}
                    >
                      {t("Start {agent}").replace("{agent}", agent.label)}
                    </button>
                  </div>
                )}
              </AgentStart>
            </>
          ) : (
            <p role="alert" className="text-destructive text-xs">
              {t("No other supported agent is available.")}
            </p>
          )}
        </fieldset>
      </form>
    </dialog>,
    document.body,
  )
}
