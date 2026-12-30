import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { lazy, Suspense, useState } from "react"
import type { ChatStorage } from "../../../../../shared/clientApi"
import {
  chatSize,
  cleanupPeriods,
  cleanupResult,
  useChatStorage,
  useCleanup,
} from "../../../../Chat/ChatCleanup"
import { ChatImport } from "../../../../Chat/ChatImport"
import { useChatSavingFailure } from "../../../../Chat/ChatSavingNotice"
import { useTranslate } from "../../../../i18n/language"
import { localServerOff } from "../../../../machines/localServer"
import {
  MACHINES_REFRESH_MS,
  MachineScope,
  useMachines,
  whileMachinesAdded,
} from "../../../../machines/machines"
import { RequestErrors } from "../../../../notifications/RequestErrors"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../trpc/react"
import { RequiresCapability } from "../../../../trpc/serverCapabilities"
import { FieldLabel, SelectField, ToggleField } from "./SettingsControls"

const RemovedChats = lazy(() => import("./RemovedChats"))

/** The machine picker stays on the desktop. Only chat settings use the selected server. */
export function ChatSettings() {
  const t = useTranslate()
  const machines = useMachines(whileMachinesAdded(MACHINES_REFRESH_MS)) ?? []
  const [choice, setChoice] = useState<string | null>(null)
  const local = !localServerOff()
  const selected = choice ?? (local ? "local" : machines[0]?.machineId)
  const machine = machines.find((entry) => entry.machineId === selected)
  const name = machine?.name ?? t("This Mac")
  return (
    <>
      {machines.length > 0 && (
        <SelectField
          testId="settings-chat-machine"
          label="Chat storage"
          value={selected ?? ""}
          options={[
            ...(local ? [{ value: "local", label: "This Mac" }] : []),
            ...machines.map((entry) => ({ value: entry.machineId, label: entry.name })),
          ]}
          onChange={setChoice}
        />
      )}
      {(local && selected === "local") || machine?.state === "connected" ? (
        <MachineScope key={selected} machineId={machine?.machineId ?? null}>
          <MachineChatSettings name={name} />
        </MachineScope>
      ) : (
        <p role="status" className="px-4 py-3 text-muted-foreground text-sm">
          {machine && <>{machine.name} · </>}
          {t("Disconnected")}
        </p>
      )}
    </>
  )
}

function MachineChatSettings({ name }: { name: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const settingsQuery = useQuery(trpc.settings.get.queryOptions())
  const savingFailure = useChatSavingFailure()
  const updateChatSettings = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: (_, patch) =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
          patch.chatCleanupPeriod &&
            queryClient.invalidateQueries({ queryKey: trpc.chat.storage.queryKey() }),
        ]),
    }),
  )
  const chatSettingsDisabled = !settingsQuery.data || updateChatSettings.isPending
  const searchEnabled = settingsQuery.data?.editor?.agentChatSearchEnabled ?? false
  return (
    <>
      <div data-testid="settings-chat-copy" className="divide-y divide-border">
        <RequiresCapability capability="structured-chat">
          <ChatMode />
        </RequiresCapability>
        <SelectField
          testId="settings-chat-prompts"
          label="Prompts in the chat view"
          description="Where an agent's permission requests, questions and plans show when its session is shown as a chat."
          value={settingsQuery.data?.editor?.chatPromptStyle ?? "cards"}
          disabled={chatSettingsDisabled}
          options={[
            { value: "cards", label: "Cards in the chat" },
            { value: "bar", label: "Bar above the input box" },
          ]}
          onChange={(value) =>
            updateChatSettings.mutate({ chatPromptStyle: value === "bar" ? "bar" : "cards" })
          }
        />
        {settingsQuery.data?.editor?.saveAgentChats === true && (
          <RequiresCapability capability="structured-chat">
            <p role="note" className="px-4 py-2 text-sm">
              {t(
                "Turning off chat saving blocks new structured chats. Open structured chats keep saving until you close them.",
              )}
            </p>
          </RequiresCapability>
        )}
        <ToggleField
          testId="settings-save-agent-chats"
          label="Save a local copy of agent chats"
          description="Chats are saved on this machine only, not synced anywhere"
          checked={settingsQuery.data?.editor?.saveAgentChats ?? true}
          disabled={chatSettingsDisabled}
          onChange={(saveAgentChats) => updateChatSettings.mutate({ saveAgentChats })}
        />
        <RequiresCapability capability="chat-cleanup">
          <Storage
            name={name}
            disabled={chatSettingsDisabled}
            limit={settingsQuery.data?.editor?.limitChatToolOutput ?? false}
            period={settingsQuery.data?.editor?.chatCleanupPeriod ?? "month"}
            onLimit={(limitChatToolOutput) => updateChatSettings.mutate({ limitChatToolOutput })}
            onPeriod={(chatCleanupPeriod) => updateChatSettings.mutate({ chatCleanupPeriod })}
          />
        </RequiresCapability>
      </div>
      <ChatImport machine={name} className="px-4 py-3" />
      <RequiresCapability capability="agent-chat-search">
        <div data-testid="settings-chat-access" className="divide-y divide-border">
          <ToggleField
            testId="settings-agent-chat-search"
            label="Let agents search past chats"
            description="Agents can read entire chats. Results go to the searching agent’s provider, which may differ from the original chat’s provider. Chats can contain secrets."
            checked={searchEnabled}
            disabled={chatSettingsDisabled}
            onChange={(agentChatSearchEnabled) =>
              updateChatSettings.mutate({ agentChatSearchEnabled })
            }
          />
          <SelectField
            testId="settings-agent-chat-search-scope"
            label="Projects agents can search"
            description="New agents use these settings. Turning search off immediately stops access for running agents too."
            value={settingsQuery.data?.editor?.agentChatSearchScope ?? "project"}
            disabled={chatSettingsDisabled || !searchEnabled}
            options={[
              { value: "project", label: "Agent’s own project" },
              { value: "all", label: "All projects on this machine" },
            ]}
            onChange={(value) =>
              updateChatSettings.mutate({
                agentChatSearchScope: value === "all" ? "all" : "project",
              })
            }
          />
        </div>
      </RequiresCapability>
      {savingFailure && <p className="px-4 py-2 text-destructive text-sm">{savingFailure}</p>}
      <RequestErrors
        requests={{ updateChatSettings, settingsQuery }}
        testId="settings-chats-error"
      />
    </>
  )
}

/** Keep storage visible and manageable even when recording has been turned off. */
function Storage({
  name,
  disabled,
  limit,
  period: savedPeriod,
  onLimit,
  onPeriod,
}: {
  name: string
  disabled: boolean
  limit: boolean
  period: ChatStorage["period"]
  onLimit: (limit: boolean) => void
  onPeriod: (period: ChatStorage["period"]) => void
}) {
  const t = useTranslate()
  const storage = useChatStorage(true)
  const cleanup = useCleanup()
  const [expanded, setExpanded] = useState(false)
  const current = storage.data
  const period = current?.period ?? savedPeriod
  const busy = disabled || cleanup.isPending
  return (
    <div data-testid="settings-chat-storage" className="divide-y divide-border">
      <ToggleField
        testId="settings-limit-chat-output"
        label="Limit saved tool output to 64 KiB per call"
        description="Applies to new chats only. Existing chats keep their saved output."
        checked={limit}
        disabled={busy}
        onChange={onLimit}
      />
      <SelectField
        testId="settings-chat-period"
        label="Clean up chats inactive for more than"
        description="Clean up deletes whole chats, including chats from removed projects. Running chats are kept."
        value={period}
        disabled={busy}
        options={[...cleanupPeriods]}
        onChange={(value) => {
          cleanup.reset()
          onPeriod(value as ChatStorage["period"])
        }}
      />
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <FieldLabel
          label={
            <>
              {t("Saved chats")} · {name}
            </>
          }
          description={
            current &&
            (current.reclaimPending && !current.eligibleCount ? (
              t("Clean up again to reclaim disk space.")
            ) : (
              <span>
                {t("Available to clean up")} · {chatSize(current.eligibleBytes)}
              </span>
            ))
          }
        />
        <span
          data-testid="settings-chat-size"
          className="ms-auto shrink-0 text-sm tabular-nums"
          title={current ? t("{bytes} bytes").replace("{bytes}", String(current.bytes)) : undefined}
        >
          {current ? chatSize(current.bytes) : storage.error ? t("Unavailable") : t("Loading…")}
        </span>
        <Button
          size="sm"
          variant="outline"
          data-testid="settings-chat-cleanup"
          disabled={
            busy ||
            !current ||
            storage.isError ||
            (!current.eligibleCount && !current.reclaimPending && !cleanup.isError)
          }
          onClick={() => cleanup.mutate({ period })}
        >
          {cleanup.isPending ? t("Cleaning up…") : t("Clean up")}
        </Button>
      </div>
      <RequestErrors requests={{ cleanup, storage }} testId="settings-chat-storage-error" />
      {!storage.error && cleanup.data ? (
        <p role="status" className="px-4 py-2 text-muted-foreground text-sm">
          {cleanupResult(cleanup.data, t)}
        </p>
      ) : null}
      {current && current.removedCount > 0 && (
        <div className="px-4 py-3">
          <button
            type="button"
            className="text-sm underline underline-offset-4"
            data-testid="settings-removed-chats"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {t("Chats from removed projects")} ({current.removedCount})
          </button>
          {expanded && (
            <Suspense fallback={<p className="text-muted-foreground text-xs">{t("Loading…")}</p>}>
              <RemovedChats />
            </Suspense>
          )}
        </div>
      )}
    </div>
  )
}

/** Set the launch preference for the selected server without changing existing sessions. */
function ChatMode() {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const editor = useQuery(trpc.settings.get.queryOptions()).data?.editor
  const savingOff = editor?.saveAgentChats === false
  const updateEditor = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
    }),
  )
  return (
    <>
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <label htmlFor="settings-chat-mode" className="text-foreground text-sm">
            {t("Default session mode")}
          </label>
          <span id="settings-chat-mode-info" className="text-muted-foreground text-xs">
            {savingOff
              ? t("Turn on chat saving in Agents & worktrees to use structured chat.")
              : t(
                  "Structured chat runs Codex, Claude Code, Antigravity, Pi or Oh My Pi without a terminal.",
                )}
          </span>
          {updateEditor.error && (
            <WindowNotice
              key={updateEditor.submittedAt}
              role="alert"
              testId="settings-chat-editor-error"
              message={updateEditor.error.message}
            />
          )}
        </div>
        <select
          id="settings-chat-mode"
          data-testid="settings-chat-mode"
          aria-describedby="settings-chat-mode-info"
          disabled={!editor || updateEditor.isPending}
          value={editor?.structuredChat ? "structured" : "terminal"}
          onChange={(event) =>
            updateEditor.mutate({ structuredChat: event.target.value === "structured" })
          }
          className="rounded-md border border-border bg-background px-2 py-1 text-foreground text-sm outline-none"
        >
          <option value="terminal">{t("Terminal")}</option>
          <option value="structured" disabled={savingOff}>
            {t("Chat")}
          </option>
        </select>
      </div>
      {editor?.agentChatReactions !== undefined && (
        <ToggleField
          testId="settings-agent-chat-reactions"
          label="Allow agent emoji reactions"
          description="Give agents a tool to react to your messages with emoji in new Chat sessions."
          checked={editor.agentChatReactions}
          disabled={updateEditor.isPending}
          onChange={(agentChatReactions) => updateEditor.mutate({ agentChatReactions })}
        />
      )}
    </>
  )
}
