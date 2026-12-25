import type { NotificationSound } from "@pi-lab/local-db"
import { getAgent } from "@pi-lab/shared/agents/catalog"
import type { AgentAuthMethod } from "@pi-lab/shared/agents/command"
import {
  getProviderPreset,
  OTHER_PROVIDER_AGENT_IDS,
  providerChoiceReady,
  providerKeyId,
} from "@pi-lab/shared/providers/catalog"
import { Button, cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckCircle2, CircleAlert, CircleHelp, Loader2, Plus, RefreshCw } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { ChatImport } from "../Chat/ChatImport"
import { useAgentRun } from "../components/AgentRun/AgentRun"
import { ApprovalChoices } from "../components/ApprovalChoices"
import {
  ProviderFields,
  type ProviderFieldValues,
} from "../components/ProviderFields/ProviderFields"
import { ShellKeyWarning } from "../components/ShellKeyWarning/ShellKeyWarning"
import {
  type InterfaceLanguage,
  LANGUAGES,
  useInterfaceLanguage,
  useTranslate,
} from "../i18n/language"
import { localServerOff } from "../machines/localServer"
import {
  DEVICE_SETTINGS_QUERY_KEY,
  useDeviceMachineSettings,
  useMachines,
} from "../machines/machines"
import { NOTIFICATION_SOUND_OPTIONS, playNotificationSound } from "../notifications/sounds"
import { useDefaultAgentId } from "../preferences/preferences"
import { type ThemeMode, useTheme } from "../providers/ThemeProvider"
import { desktopIpc } from "../trpc/client"
import { useTRPC, useTRPCClient } from "../trpc/react"

interface FirstRunSetupProps {
  onClose: (outcome: "finished" | "skipped") => void
}

const PLACEHOLDER_HARNESSES: HarnessStatus[] = [
  { id: "claude-code", label: "Claude Code", executable: "claude", state: "missing" },
  { id: "codex", label: "Codex", executable: "codex", state: "missing" },
  { id: "gemini", label: "Gemini", executable: "agy", state: "missing" },
  { id: "opencode", label: "OpenCode", executable: "opencode", state: "missing" },
]

type HarnessId = "claude-code" | "codex" | "gemini" | "opencode"
type AuthMethod = AgentAuthMethod

/** The command a user can run to see what the status check sees. */
const STATUS_COMMAND: Readonly<Record<HarnessId, string>> = {
  "claude-code": "auth status",
  codex: "login status",
  gemini: "models",
  opencode: "auth list",
}

/** OpenCode's sign-in choices: a provider and key saved in PI Lab, its own login, or the shell. */
const OPENCODE_AUTH_LABELS: Readonly<Record<"subscription" | "api-key" | "shell-key", string>> = {
  subscription: "OpenCode login",
  "api-key": "Provider",
  "shell-key": "Shell settings",
}

type HarnessStatus = {
  id: HarnessId
  label: string
  executable: string
  state: "missing" | "authenticated" | "unauthenticated" | "error"
  message?: string
}

/** Compact local-only setup: detected subscriptions first, opt-in encrypted API keys second. */
export function FirstRunSetup({ onClose }: FirstRunSetupProps) {
  const trpc = useTRPC()
  const client = useTRPCClient()
  const headerRef = useRef<HTMLElement>(null)
  const columnRef = useRef<HTMLDivElement>(null)

  // Size the window to the wizard content while the wizard is shown, and restore it after.
  useEffect(() => {
    const header = headerRef.current
    const column = columnRef.current
    if (!header || !column) return
    const fit = (): void => {
      void client.system.fitWindowToContent.mutate({
        width: Math.ceil(column.offsetWidth),
        height: Math.ceil(header.offsetHeight + column.offsetHeight),
      })
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(column)
    return () => {
      observer.disconnect()
      void client.system.restoreWindowSize.mutate()
    }
  }, [client])
  const queryClient = useQueryClient()
  // Each row has its own check, so a fast row shows its result while a slow one
  // still says Checking….
  const harnessCheck = useQuery(trpc.setup.harnesses.queryOptions(undefined, { staleTime: 0 }))
  const githubCheck = useQuery(trpc.setup.github.queryOptions(undefined, { staleTime: 0 }))
  const zoteroCheck = useQuery(trpc.setup.zotero.queryOptions(undefined, { staleTime: 0 }))
  const agyHooks = useQuery(trpc.setup.agyHooks.queryOptions(undefined, { staleTime: 0 }))
  const installAgyHooks = useMutation(
    trpc.setup.installAgyHooks.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.setup.agyHooks.queryKey() }),
    }),
  )
  const checkingHarnesses = harnessCheck.isFetching
  const recheckAll = () => {
    void harnessCheck.refetch()
    void githubCheck.refetch()
    void zoteroCheck.refetch()
  }
  const settings = useQuery(trpc.settings.get.queryOptions())
  const startAtLogin = useQuery(trpc.system.startAtLogin.queryOptions())
  const appChannel = useQuery({
    queryKey: ["setup-app-channel"],
    queryFn: async () => (await window.piLab?.appIcon?.getChannel()) ?? "alpha",
  })
  const updateGeneral = useMutation(
    trpc.settings.updateGeneral.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
    }),
  )
  const [, setDefaultAgent, defaultAgentError, defaultAgentPending] = useDefaultAgentId()
  const [selectedAgent, setSelectedAgent] = useState<HarnessId | null>(null)
  const [selectionTouched, setSelectionTouched] = useState(false)
  const [apiOpenFor, setApiOpenFor] = useState<HarnessId | null>(null)
  const [moreAgentsOpen, setMoreAgentsOpen] = useState(false)
  const [apiKey, setApiKey] = useState("")
  const [structuredChatChoice, setStructuredChatChoice] = useState<boolean>()
  const editorSettings = settings.data?.editor
  const structuredChat = structuredChatChoice ?? editorSettings?.structuredChat ?? false
  const [completionSound, setCompletionSound] = useState<NotificationSound>("silent")
  const [soundPreview, setSoundPreview] = useState("")
  const loadedCompletionSound = useRef(false)
  const { mode, setMode } = useTheme()
  const [language, setLanguage] = useInterfaceLanguage()
  const t = useTranslate()
  const agentRun = useAgentRun()

  useEffect(() => {
    if (!settings.data || loadedCompletionSound.current) return
    loadedCompletionSound.current = true
    if (settings.data.agents.setupCompleted) {
      setCompletionSound(settings.data.notifications.agentTurnCompletion.sound)
    }
  }, [settings.data])

  useEffect(() => {
    if (selectionTouched) return
    const detected = (harnessCheck.data?.harnesses ?? []).filter(
      (harness) => harness.state === "authenticated",
    )
    if (detected.length === 1) setSelectedAgent(detected[0]?.id ?? null)
    if (detected.length !== 1) setSelectedAgent(null)
  }, [harnessCheck.data?.harnesses, selectionTouched])

  const updateAgents = useMutation(
    trpc.settings.updateAgents.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
          // The shell key warning shows only for agents on Subscription.
          queryClient.invalidateQueries({ queryKey: trpc.setup.shellKeyWarnings.queryKey() }),
        ]),
    }),
  )
  const authMethodFor = (agentId: HarnessId): AuthMethod =>
    settings.data?.agents.launchDefaults?.[agentId]?.authMethod ?? "subscription"
  /** The provider choice of an agent that runs on a model provider (OpenCode, or Other provider); null for others. */
  const providerChoiceFor = (agentId: HarnessId): ProviderFieldValues | null =>
    agentId === "opencode" || OTHER_PROVIDER_AGENT_IDS.includes(agentId)
      ? (settings.data?.agents.launchDefaults?.[agentId] ?? {})
      : null
  const providerKeys = useQuery(trpc.providers.keys.queryOptions())
  /** True when the agent's provider choice is one a launch can use. */
  const providerReadyFor = (agentId: HarnessId): boolean => {
    const choice = providerChoiceFor(agentId)
    if (!choice) return false
    const keyId = choice.provider ? providerKeyId(choice.provider, choice.providerUrl) : null
    return providerChoiceReady(
      agentId,
      choice,
      keyId !== null && (providerKeys.data?.[keyId] ?? false),
    )
  }
  /** A saved key, or for OpenCode a provider choice a launch can use. */
  const apiConfiguredFor = (agentId: HarnessId): boolean =>
    agentId === "opencode"
      ? providerReadyFor(agentId)
      : (harnessCheck.data?.apiConfigured[agentId] ?? false)
  const setAuthMethod = (agentId: HarnessId, authMethod: AuthMethod) => {
    const previous = authMethodFor(agentId)
    // OpenCode's model means a provider's model with "Provider" and
    // provider/model otherwise, and Other provider's model is the provider's,
    // so a change to or from a provider clears it.
    const clearsModel =
      agentId === "opencode" || authMethod === "other-provider" || previous === "other-provider"
    return updateAgents.mutateAsync({
      launchDefaults: { [agentId]: clearsModel ? { authMethod, model: "" } : { authMethod } },
    })
  }

  const saveApiKey = useMutation(
    trpc.setup.saveApiKey.mutationOptions({
      onSuccess: async (_result, variables) => {
        setApiKey("")
        setApiOpenFor(null)
        // Saving a key from the API key choice makes that agent use it.
        await setAuthMethod(variables.agentId, "api-key")
        await queryClient.invalidateQueries({ queryKey: trpc.setup.harnesses.queryKey() })
        await queryClient.invalidateQueries({ queryKey: trpc.setup.environment.queryKey() })
      },
    }),
  )
  const complete = useMutation(trpc.setup.complete.mutationOptions())
  const skip = useMutation(trpc.setup.skip.mutationOptions())
  const setStartAtLogin = useMutation(
    trpc.system.setStartAtLogin.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.system.startAtLogin.queryKey() }),
    }),
  )

  /** Start at login is proposed on; the OS setting changes only when setup finishes. */
  const [startAtLoginChoice, setStartAtLoginChoice] = useState(true)
  const loginAvailable = startAtLogin.data !== undefined && startAtLogin.data.available !== false

  /** Multi-machine: off for a new device; saved only when setup finishes. Locked on while a machine is added. */
  const deviceSettings = useDeviceMachineSettings()
  const machines = useMachines(false)
  const multiMachineLocked = (machines ?? []).length > 0
  const [multiMachineTouched, setMultiMachineTouched] = useState<boolean | null>(null)
  const multiMachineChoice =
    multiMachineLocked || (multiMachineTouched ?? deviceSettings?.multiMachine === true)
  const setMultiMachine = useMutation({
    mutationFn: (on: boolean) => desktopIpc().desktop.machines.setMultiMachine.mutate({ on }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: DEVICE_SETTINGS_QUERY_KEY }),
  })

  const chooseAgent = (agentId: HarnessId) => {
    setSelectionTouched(true)
    setSelectedAgent((current) => (current === agentId ? null : agentId))
  }

  const finish = () => {
    const saved = selectedAgent ? setDefaultAgent(selectedAgent) : Promise.resolve(true)
    void saved
      .then(async (ok) => {
        if (!ok) return
        if (loginAvailable && startAtLogin.data?.enabled !== startAtLoginChoice) {
          await setStartAtLogin.mutateAsync({ enabled: startAtLoginChoice })
        }
        if (deviceSettings !== null && deviceSettings.multiMachine !== multiMachineChoice) {
          await setMultiMachine.mutateAsync(multiMachineChoice)
        }
        await complete.mutateAsync({
          sound: completionSound,
          ...(structuredChatChoice === undefined ? {} : { structuredChat: structuredChatChoice }),
        })
        await queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
        onClose("finished")
      })
      .catch(() => undefined)
  }

  const skipSetup = () => {
    void skip.mutateAsync().then(
      async () => {
        await queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
        onClose("skipped")
      },
      () => undefined,
    )
  }

  const previewSound = () => {
    setSoundPreview(t("Playing preview…"))
    void playNotificationSound(completionSound, { suppressed: false }).then((result) => {
      if (result.status === "failed") {
        setSoundPreview(`${t("Could not play preview:")} ${result.error.message}`)
        return
      }
      setSoundPreview(
        result.status === "silent" ? t("Silent selected.") : t("Played completion preview."),
      )
    })
  }

  const error =
    harnessCheck.error ??
    githubCheck.error ??
    zoteroCheck.error ??
    settings.error ??
    appChannel.error ??
    updateGeneral.error ??
    startAtLogin.error ??
    setStartAtLogin.error ??
    setMultiMachine.error ??
    saveApiKey.error ??
    updateAgents.error ??
    (defaultAgentError ? new Error(defaultAgentError) : null) ??
    complete.error ??
    skip.error

  const selectClass = "w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"

  return (
    <div
      data-testid="first-run-setup"
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-run-setup-title"
      className="fixed inset-0 z-[100] flex flex-col overflow-hidden bg-background text-foreground"
    >
      {agentRun.dialog}
      <header
        ref={headerRef}
        className="app-drag flex h-12 shrink-0 items-center border-border border-b pr-6 pl-24"
      >
        <h1 id="first-run-setup-title" className="font-semibold text-sm">
          {t("Set up PI Lab")}
        </h1>
        <span className="ms-3 text-muted-foreground text-xs">
          {t("Local-only · no PI Lab account")}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="app-no-drag ms-auto"
          onClick={skipSetup}
          disabled={skip.isPending || setStartAtLogin.isPending || updateGeneral.isPending}
        >
          {t("Skip setup")}
        </Button>
      </header>

      <div data-testid="first-run-setup-scroll" className="min-h-0 flex-1 overflow-y-auto">
        <div ref={columnRef} className="mx-auto flex w-full max-w-3xl flex-col gap-2.5 px-4 py-3">
          <section className="rounded-lg border border-border bg-card p-3">
            <h2 className="font-medium text-sm">{t("Appearance and notifications")}</h2>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <label className="flex flex-col gap-1 text-xs">
                <span>{t("Theme")}</span>
                <select
                  aria-label={t("Theme mode")}
                  value={mode === "system" ? "dark" : mode}
                  onChange={(event) => setMode(event.target.value as ThemeMode)}
                  className={selectClass}
                >
                  <option value="light">{t("Light")}</option>
                  <option value="dark">{t("Dark")}</option>
                </select>
              </label>
              <div className="flex flex-col gap-1 text-xs sm:col-span-2">
                <span>{t("Completion sound")}</span>
                <div className="flex items-center gap-2">
                  <select
                    aria-label={t("Completion sound")}
                    value={completionSound}
                    onChange={(event) =>
                      setCompletionSound(event.target.value as NotificationSound)
                    }
                    className={cn(selectClass, "min-w-0 flex-1")}
                  >
                    {NOTIFICATION_SOUND_OPTIONS.map((sound) => (
                      <option key={sound.id} value={sound.id}>
                        {t(sound.label)}
                      </option>
                    ))}
                  </select>
                  <Button type="button" variant="outline" size="sm" onClick={previewSound}>
                    {t("Preview sound")}
                  </Button>
                </div>
                <span aria-live="polite" className="min-h-4 text-[11px] text-muted-foreground">
                  {soundPreview}
                </span>
              </div>
              <label className="flex flex-col gap-1 text-xs">
                <span>{t("Default agent view")}</span>
                <select
                  disabled={!editorSettings || complete.isPending}
                  value={structuredChat ? "chat" : "terminal"}
                  onChange={(event) => setStructuredChatChoice(event.target.value === "chat")}
                  className={selectClass}
                >
                  <option value="terminal">{t("Terminal")}</option>
                  <option value="chat" disabled={editorSettings?.saveAgentChats === false}>
                    {t("Chat")}
                  </option>
                </select>
              </label>
              {appChannel.data && appChannel.data !== "alpha" ? (
                <div className="col-span-2 flex flex-col gap-1 text-xs sm:col-span-4">
                  <label className="flex items-center gap-2">
                    <span className="shrink-0">{t("Update channel")}</span>
                    <select
                      aria-label={t("Update channel")}
                      value={settings.data?.publicUpdateChannel ?? "stable"}
                      disabled={!settings.data || updateGeneral.isPending}
                      onChange={(event) =>
                        updateGeneral.mutate({
                          publicUpdateChannel: event.target.value as "stable" | "beta",
                        })
                      }
                      className={cn(selectClass, "w-40")}
                    >
                      <option value="stable">{t("Stable")}</option>
                      <option value="beta">{t("Beta")}</option>
                    </select>
                  </label>
                  <p className="text-[11px] text-muted-foreground">
                    {t(
                      "Stable for everyday work; Beta for trying new features. Both use your projects and settings.",
                    )}{" "}
                    {t(
                      "This selects future updates. Switching to Stable will not install an older version. You can change this later in Settings.",
                    )}
                  </p>
                </div>
              ) : null}
            </div>
          </section>

          <section className="rounded-lg border border-border bg-card p-3">
            <div className="mb-2 flex items-center justify-between gap-4">
              <div className="flex min-w-0 items-baseline gap-3">
                <h2 className="shrink-0 font-medium text-sm">{t("Coding agents")}</h2>
                {selectedAgent && settings.data ? (
                  <ApprovalChoices
                    agentId={selectedAgent}
                    mode={settings.data.agents.launchDefaults?.[selectedAgent]?.permissionMode}
                    setup
                    pending={updateAgents.isPending}
                    onChange={(permissionMode) =>
                      updateAgents.mutate({
                        launchDefaults: { [selectedAgent]: { permissionMode } },
                      })
                    }
                  />
                ) : (
                  <p className="truncate text-muted-foreground text-xs">
                    {t(
                      "Detected CLI subscriptions are ready to use. Choose a default only if you want one.",
                    )}
                  </p>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={recheckAll}
                disabled={
                  harnessCheck.isFetching || githubCheck.isFetching || zoteroCheck.isFetching
                }
              >
                <RefreshCw className="size-3.5" aria-hidden />
                {t("Recheck")}
              </Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {(harnessCheck.data?.harnesses ?? PLACEHOLDER_HARNESSES).map((harness) => (
                <HarnessCard
                  key={harness.id}
                  harness={harness}
                  checking={checkingHarnesses}
                  selected={selectedAgent === harness.id}
                  apiConfigured={apiConfiguredFor(harness.id)}
                  providerChoice={providerChoiceFor(harness.id)}
                  providerReady={providerReadyFor(harness.id)}
                  onSaveProvider={(patch) =>
                    void updateAgents
                      .mutateAsync({ launchDefaults: { [harness.id]: patch } })
                      .catch(() => undefined)
                  }
                  authMethod={authMethodFor(harness.id)}
                  apiOpen={apiOpenFor === harness.id}
                  apiKey={apiOpenFor === harness.id ? apiKey : ""}
                  saving={saveApiKey.isPending || updateAgents.isPending}
                  onSelect={() => chooseAgent(harness.id)}
                  onChooseAuth={(method) => {
                    const keySaved = harnessCheck.data?.apiConfigured[harness.id] ?? false
                    // OpenCode's provider, key and model are chosen in its card.
                    if (method === "api-key" && !keySaved && harness.id !== "opencode") {
                      setApiOpenFor(harness.id)
                      setApiKey("")
                      return
                    }
                    setApiOpenFor(null)
                    void setAuthMethod(harness.id, method).catch(() => undefined)
                  }}
                  onOpenApi={() => {
                    setApiOpenFor(harness.id)
                    setApiKey("")
                  }}
                  onApiKeyChange={setApiKey}
                  onSaveApi={() => {
                    // OpenCode's keys are per provider, saved in its ProviderFields.
                    if (harness.id !== "opencode")
                      saveApiKey.mutate({ agentId: harness.id, apiKey })
                  }}
                  onRetry={() => void harnessCheck.refetch()}
                  onSignIn={() => agentRun.start(harness.id, harness.label, "sign-in")}
                  onInstall={() => agentRun.start(harness.id, harness.label, "install")}
                />
              ))}
              <button
                type="button"
                data-testid="setup-add-agent"
                onClick={() => setMoreAgentsOpen((open) => !open)}
                aria-expanded={moreAgentsOpen}
                className="flex flex-col items-start justify-center gap-0.5 rounded-lg border border-border border-dashed px-3 py-2 text-start text-muted-foreground text-sm hover:bg-muted/50"
              >
                <span className="flex items-center gap-1.5">
                  <Plus className="size-3.5" aria-hidden />
                  {t("Add another agent")}
                </span>
                {moreAgentsOpen ? (
                  <span className="text-[11px]">{t("Coming soon: more agents.")}</span>
                ) : null}
              </button>
            </div>
            {selectedAgent === null && !checkingHarnesses ? (
              <p className="mt-2 text-muted-foreground text-xs">{t("No default selected.")}</p>
            ) : null}
            <div
              data-testid="setup-agy-hooks-row"
              className="mt-2 flex items-center justify-between gap-3 text-xs"
            >
              <p className="min-w-0 text-muted-foreground">
                {t(
                  "Chat view for Antigravity: PI Lab adds its own entry to agy's hooks file. It does nothing in agy sessions PI Lab did not start.",
                )}{" "}
                <span className="cursor-text select-text font-mono">
                  {agyHooks.data?.file ?? ""}
                </span>
                {installAgyHooks.error ? (
                  <span role="alert" className="block text-destructive">
                    {installAgyHooks.error.message}
                  </span>
                ) : null}
              </p>
              {agyHooks.data?.installed ? (
                <span
                  data-testid="setup-agy-hooks-installed"
                  className="shrink-0 text-muted-foreground"
                >
                  {t("Installed")}
                </span>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="setup-agy-hooks"
                  disabled={installAgyHooks.isPending || agyHooks.data === undefined}
                  onClick={() => installAgyHooks.mutate()}
                >
                  {t("Install hooks")}
                </Button>
              )}
            </div>
            {!localServerOff() && (
              <ChatImport
                machine={t("This Mac")}
                className="-mx-3 -mb-3 mt-3 border-border border-t p-3"
              />
            )}
          </section>

          <section className="rounded-lg border border-border bg-card p-3">
            <h2 className="font-medium text-sm">{t("Local integrations")}</h2>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <IntegrationCard
                title="GitHub"
                checking={githubCheck.isFetching}
                detail={githubCheck.data?.account ?? compactState(githubCheck.data?.state)}
                description="Clone, push, and create pull requests."
                state={githubCheck.data?.state ?? "error"}
              />
              <IntegrationCard
                title="Zotero"
                checking={zoteroCheck.isFetching}
                detail={
                  zoteroCheck.data === "running"
                    ? t("Detected")
                    : zoteroCheck.data === "installed"
                      ? t("Installed")
                      : t("Not found")
                }
                description="Use your local library as a research source."
                state={
                  zoteroCheck.data === "running"
                    ? "authenticated"
                    : zoteroCheck.data === "installed"
                      ? "unauthenticated"
                      : "missing"
                }
              />
            </div>
          </section>

          <div className="grid gap-2.5 sm:grid-cols-3">
            <section
              data-testid="first-run-multi-machine-card"
              className="flex flex-col gap-1 rounded-lg border border-border bg-card p-3 text-xs"
            >
              <h2 className="font-medium text-sm">{t("Multi-machine")}</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  role="switch"
                  aria-label={t("Multi-machine")}
                  aria-checked={multiMachineChoice}
                  data-testid="setup-multi-machine"
                  disabled={deviceSettings === null || multiMachineLocked}
                  onClick={() => setMultiMachineTouched(!multiMachineChoice)}
                  className={cn(
                    "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full disabled:opacity-50",
                    multiMachineChoice ? "bg-primary" : "bg-muted",
                  )}
                >
                  <span
                    className={cn(
                      "inline-block size-4 transform rounded-full bg-background shadow transition-transform",
                      multiMachineChoice ? "translate-x-4" : "translate-x-0.5",
                    )}
                  />
                </button>
                <span className="text-[11px] text-muted-foreground">
                  {multiMachineLocked
                    ? t("On while a machine is added. Remove all machines to turn it off.")
                    : t("Run persistent projects on remote machines over SSH")}
                </span>
              </div>
            </section>
            <section
              data-testid="first-run-start-at-login-card"
              className="flex flex-col gap-1 rounded-lg border border-border bg-card p-3 text-xs"
            >
              <h2 className="font-medium text-sm">{t("Start at login")}</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  role="switch"
                  aria-label={t("Start at login")}
                  aria-checked={loginAvailable && startAtLoginChoice}
                  data-testid="setup-start-at-login"
                  disabled={!loginAvailable || setStartAtLogin.isPending}
                  onClick={() => setStartAtLoginChoice((current) => !current)}
                  className={cn(
                    "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full disabled:opacity-50",
                    loginAvailable && startAtLoginChoice ? "bg-primary" : "bg-muted",
                  )}
                >
                  <span
                    className={cn(
                      "inline-block size-4 transform rounded-full bg-background shadow transition-transform",
                      loginAvailable && startAtLoginChoice ? "translate-x-4" : "translate-x-0.5",
                    )}
                  />
                </button>
                <span className="text-[11px] text-muted-foreground">
                  {startAtLogin.data?.available === false
                    ? t("Start at login is available in packaged desktop builds.")
                    : t("Launch PI Lab in the background when you sign in.")}
                </span>
              </div>
            </section>
            <section
              data-testid="first-run-language-card"
              className="rounded-lg border border-border bg-card p-3"
            >
              <label className="flex flex-col gap-1 text-xs">
                <h2 className="font-medium text-sm">{t("Language")}</h2>
                <select
                  aria-label={t("Language")}
                  value={language}
                  onChange={(event) => setLanguage(event.target.value as InterfaceLanguage)}
                  className={selectClass}
                >
                  {LANGUAGES.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            </section>
          </div>

          {error ? (
            <p
              data-testid="first-run-setup-error"
              className="cursor-text select-text rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-destructive text-xs"
            >
              {error.message}
            </p>
          ) : null}

          <footer className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={skipSetup}
              disabled={skip.isPending || setStartAtLogin.isPending || updateGeneral.isPending}
            >
              {t("Skip setup")}
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="first-run-setup-finish"
              onClick={finish}
              disabled={
                defaultAgentPending ||
                complete.isPending ||
                saveApiKey.isPending ||
                updateGeneral.isPending ||
                updateAgents.isPending ||
                setStartAtLogin.isPending ||
                setMultiMachine.isPending
              }
            >
              {t("Finish setup")}
            </Button>
          </footer>
        </div>
      </div>
    </div>
  )
}

function CheckingLabel() {
  const t = useTranslate()
  return (
    <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
      <Loader2 className="size-3 animate-spin" aria-hidden />
      {t("Checking…")}
    </span>
  )
}

function HarnessCard({
  harness,
  checking,
  selected,
  apiConfigured,
  providerChoice,
  providerReady,
  onSaveProvider,
  authMethod,
  apiOpen,
  apiKey,
  saving,
  onSelect,
  onChooseAuth,
  onOpenApi,
  onApiKeyChange,
  onSaveApi,
  onRetry,
  onSignIn,
  onInstall,
}: {
  harness: HarnessStatus
  checking: boolean
  selected: boolean
  apiConfigured: boolean
  /** The saved provider choice of OpenCode, Claude Code or Codex; null for agents with no provider choice. */
  providerChoice: ProviderFieldValues | null
  /** True when that provider choice is one a launch can use. */
  providerReady: boolean
  onSaveProvider: (patch: ProviderFieldValues) => void
  authMethod: AuthMethod
  apiOpen: boolean
  apiKey: string
  saving: boolean
  onSelect: () => void
  onChooseAuth: (method: AuthMethod) => void
  onOpenApi: () => void
  onApiKeyChange: (value: string) => void
  onSaveApi: () => void
  onRetry: () => void
  /** Runs the agent's own login in a terminal window. */
  onSignIn: () => void
  /** Runs the agent's official install command in a terminal window. */
  onInstall: () => void
}) {
  const signedIn = !checking && harness.state === "authenticated"
  const opencode = harness.id === "opencode"
  // OpenCode's "api-key" is its provider choice; Claude Code and Codex have "other-provider".
  const otherProvider = OTHER_PROVIDER_AGENT_IDS.includes(harness.id)
  const methods: readonly AuthMethod[] = otherProvider
    ? ["subscription", "api-key", "shell-key", "other-provider"]
    : ["subscription", "api-key", "shell-key"]
  const usesProvider =
    providerReady && (opencode ? authMethod === "api-key" : authMethod === "other-provider")
  const usesApiKey = authMethod === "api-key" && apiConfigured && !opencode
  const usesShellKey = authMethod === "shell-key"
  // Usable as the default when the picked sign-in method is ready.
  const detected =
    usesProvider || usesApiKey || usesShellKey || (authMethod === "subscription" && signedIn)
  // The CLI's own login is what the card shows: offer to sign in.
  const needsSignIn =
    !checking &&
    !usesProvider &&
    !usesApiKey &&
    !usesShellKey &&
    harness.state === "unauthenticated"
  const t = useTranslate()
  return (
    <div
      className={cn(
        // The whole card highlights when its select area is hovered; the area itself
        // opts out of the default button hover, which would draw a hard-edged block.
        "rounded-lg border px-3 py-2 transition-colors has-[[data-card-select]:enabled:hover]:bg-muted/60",
        selected ? "border-primary bg-primary/5" : "border-border",
      )}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <button
          type="button"
          data-card-select
          data-no-hover
          className="min-w-36 flex-1 text-start"
          onClick={detected ? onSelect : undefined}
          disabled={!detected}
        >
          <span className="flex items-center gap-2 font-medium text-sm">
            {harness.label}
            {checking ? null : <StateIcon state={harness.state} />}
            {checking ? (
              <CheckingLabel />
            ) : (
              <span
                className={cn(
                  "font-normal text-xs",
                  detected ? "text-emerald-600" : "text-muted-foreground",
                )}
              >
                {usesProvider
                  ? t(getProviderPreset(providerChoice?.provider ?? "")?.label ?? "Provider")
                  : usesApiKey
                    ? t("API key")
                    : usesShellKey
                      ? t("Use my shell's settings")
                      : signedIn
                        ? t("Detected")
                        : harness.state === "missing"
                          ? t("Not detected")
                          : harness.state === "unauthenticated"
                            ? t("Sign in needed")
                            : (harness.message ?? t("Not detected"))}
              </span>
            )}
          </span>
          {detected ? (
            <span className="mt-0.5 block text-[11px] text-muted-foreground">
              {selected ? t("Default agent") : t("Click to set as default")}
            </span>
          ) : null}
        </button>
        <fieldset
          aria-label={`${harness.label} ${t("sign-in method")}`}
          className="m-0 flex min-w-0 shrink-0 overflow-hidden p-0 rounded-md border border-border text-[11px]"
        >
          {methods.map((method) => (
            <button
              key={method}
              type="button"
              aria-pressed={authMethod === method}
              data-testid={`setup-auth-${harness.id}-${method}`}
              disabled={saving}
              onClick={() => onChooseAuth(method)}
              className={cn(
                "px-2 py-0.5",
                authMethod === method
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted",
              )}
            >
              {opencode && method !== "other-provider"
                ? t(OPENCODE_AUTH_LABELS[method])
                : method === "subscription"
                  ? t("Subscription")
                  : method === "api-key"
                    ? t("API key")
                    : method === "shell-key"
                      ? t("Shell settings")
                      : t("Other provider")}
            </button>
          ))}
        </fieldset>
      </div>
      <ShellKeyWarning
        className="mt-2"
        testId={`setup-shell-key-warning-${harness.id}`}
        agentId={harness.id}
        agentLabel={harness.label}
      />
      {needsSignIn ? (
        <div className="mt-2 flex items-center gap-2 rounded-md bg-muted/60 p-2 text-[11px] text-muted-foreground">
          <p className="min-w-0 flex-1">
            {t("Sign in with the CLI's own login. PI Lab never reads or stores it.")}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid={`setup-sign-in-${harness.id}`}
            onClick={onSignIn}
          >
            {t("Sign in")}
          </Button>
        </div>
      ) : null}
      {!checking && harness.state === "missing" && getAgent(harness.id)?.installCommands ? (
        <div
          data-testid={`setup-install-${harness.id}`}
          className="mt-2 rounded-md bg-muted/60 p-2 text-[11px] text-muted-foreground"
        >
          <p>{t(getAgent(harness.id)?.about ?? "")}</p>
          <div className="mt-1 flex items-end gap-2">
            <div className="min-w-0 flex-1">
              {t("Official install commands (Install runs the first):")}
              {(getAgent(harness.id)?.installCommands ?? []).map((command) => (
                <code
                  key={command}
                  className="mt-1 block cursor-text select-text break-all font-mono text-foreground"
                  dir="ltr"
                >
                  {command}
                </code>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={`setup-install-run-${harness.id}`}
              title={(getAgent(harness.id)?.installCommands ?? [])[0]}
              onClick={onInstall}
            >
              {t("Install")}
            </Button>
          </div>
        </div>
      ) : null}
      {providerChoice && authMethod === (opencode ? "api-key" : "other-provider") ? (
        <ProviderFields
          agentId={harness.id}
          agentLabel={harness.label}
          configured={providerChoice}
          compact
          onSave={onSaveProvider}
        />
      ) : null}
      {authMethod === "api-key" && apiConfigured && !apiOpen && !opencode ? (
        <button
          type="button"
          className="mt-1 text-[11px] text-muted-foreground underline underline-offset-4"
          onClick={onOpenApi}
        >
          {t("API key saved · replace")}
        </button>
      ) : null}
      {!checking && harness.state === "error" ? (
        <div className="mt-2 flex items-center gap-2 rounded-md bg-muted/60 p-2 text-xs">
          <p className="min-w-0 flex-1 text-muted-foreground">
            {t("Run")}{" "}
            <code className="font-mono text-foreground" dir="ltr">
              {harness.executable} {STATUS_COMMAND[harness.id]}
            </code>{" "}
            {t("in a terminal to inspect the CLI result, then try again.")}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw className="size-3.5" aria-hidden />
            {t("Retry detection")}
          </Button>
        </div>
      ) : null}
      {apiOpen ? (
        <div className="mt-2 flex gap-2">
          <input
            aria-label={`${harness.label} ${t("API key")}`}
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(event) => onApiKeyChange(event.target.value)}
            className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs"
            placeholder={t("API key")}
          />
          <Button
            type="button"
            size="sm"
            onClick={onSaveApi}
            disabled={saving || apiKey.trim().length === 0}
          >
            {t("Save")}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function IntegrationCard({
  title,
  detail,
  description,
  state,
  checking,
}: {
  title: string
  checking: boolean
  detail: string
  description: string
  state: HarnessStatus["state"]
}) {
  const t = useTranslate()
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="font-medium text-sm">{title}</span>
        {checking ? null : <StateIcon state={state} />}
        {checking ? (
          <span className="ms-auto">
            <CheckingLabel />
          </span>
        ) : (
          <span
            className={cn(
              "ms-auto text-xs",
              state === "authenticated" ? "text-emerald-600" : "text-muted-foreground",
            )}
          >
            {detail}
          </span>
        )}
      </div>
      <p className="mt-0.5 text-muted-foreground text-xs">{t(description)}</p>
    </div>
  )
}

function compactState(state: HarnessStatus["state"] | undefined): string {
  if (state === "authenticated") return "Detected"
  if (state === "missing") return "Not found"
  return "Not connected"
}

function StateIcon({ state }: { state: HarnessStatus["state"] }) {
  const t = useTranslate()
  if (state === "authenticated")
    return <CheckCircle2 className="size-4 text-emerald-600" aria-label={t("Detected")} />
  if (state === "error")
    return <CircleAlert className="size-4 text-destructive" aria-label={t("Check failed")} />
  return <CircleHelp className="size-4 text-muted-foreground" aria-hidden />
}
