import { getAgent, isPiAgent } from "@pi-lab/shared/agents/catalog"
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
import {
  type SetupAgentId as HarnessId,
  SETUP_AGENT_IDS,
  useAgentRun,
} from "../components/AgentRun/AgentRun"
import { ApprovalChoices } from "../components/ApprovalChoices"
import {
  ProviderFields,
  type ProviderFieldValues,
} from "../components/ProviderFields/ProviderFields"
import { SegmentedToggle } from "../components/SegmentedToggle"
import { ShellKeyWarningButton } from "../components/ShellKeyWarning/ShellKeyWarning"
import { Switch } from "../components/Switch"
import {
  type InterfaceLanguage,
  LANGUAGES,
  useInterfaceLanguage,
  useTranslate,
} from "../i18n/language"
import { localServerOff } from "../machines/localServer"
import { RequestErrors } from "../notifications/RequestErrors"
import { WindowNotice } from "../notifications/WindowNotice"
import { useDefaultAgentId } from "../preferences/preferences"
import { useTheme } from "../providers/ThemeProvider"
import { useTRPC, useTRPCClient } from "../trpc/react"
import { LookMark } from "../visualLook/LookMark"
import { SetupActionDialog } from "./SetupActionDialog"

interface FirstRunSetupProps {
  onClose: (outcome: "finished" | "skipped") => void
}

const PLACEHOLDER_HARNESSES: HarnessStatus[] = SETUP_AGENT_IDS.map((id) => {
  const agent = getAgent(id)
  return { id, label: agent?.label ?? id, executable: agent?.command ?? id, state: "missing" }
})

type AuthMethod = AgentAuthMethod

/** The command a user can run to see what the status check sees. */
const STATUS_COMMAND: Readonly<Record<HarnessId, string>> = {
  "claude-code": "auth status",
  codex: "login status",
  gemini: "models",
  opencode: "auth list",
  pi: "--no-extensions --list-models",
  omp: "models --no-extensions --json",
}

/** OpenCode's sign-in choices. "Shell settings" shows only when it was saved earlier. */
const OPENCODE_AUTH_LABELS: Readonly<Record<"subscription" | "api-key" | "shell-key", string>> = {
  subscription: "OpenCode login",
  "api-key": "Provider",
  "shell-key": "Shell settings",
}

/** CLI login and provider keys are separate choices for each Pi agent. */
function authMethodLabel(id: HarnessId, method: AuthMethod): string {
  if (isPiAgent(id)) return method === "subscription" ? "CLI login" : "Provider"
  if (id === "opencode" && method !== "other-provider") return OPENCODE_AUTH_LABELS[method]
  if (method === "subscription") return "Subscription"
  if (method === "api-key") return "API key"
  return method === "shell-key" ? "Shell settings" : "Other provider"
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
  const checkingHarnesses = harnessCheck.isFetching
  const recheckAll = () => {
    void harnessCheck.refetch()
    void githubCheck.refetch()
    void zoteroCheck.refetch()
  }
  const settings = useQuery(trpc.settings.get.queryOptions())
  const startAtLogin = useQuery(trpc.system.startAtLogin.queryOptions())
  const [, setDefaultAgent, defaultAgentError, defaultAgentPending] = useDefaultAgentId()
  const [selectedAgent, setSelectedAgent] = useState<HarnessId | null>(null)
  const [selectionTouched, setSelectionTouched] = useState(false)
  const [apiOpenFor, setApiOpenFor] = useState<HarnessId | null>(null)
  const [moreAgentsOpen, setMoreAgentsOpen] = useState(false)
  const [apiKey, setApiKey] = useState("")
  const [structuredChatChoice, setStructuredChatChoice] = useState<boolean>()
  const editorSettings = settings.data?.editor
  const structuredChat = structuredChatChoice ?? editorSettings?.structuredChat ?? false
  const [soundChoice, setSoundChoice] = useState<boolean>()
  // Before the first setup the sound starts off; later it shows what Settings has.
  const savedSounds = settings.data?.agents.setupCompleted ? settings.data.notifications : undefined
  const savedSoundOn =
    savedSounds !== undefined &&
    [
      savedSounds.agentTurnCompletion,
      savedSounds.terminalCompletion,
      savedSounds.workflowCompletion,
    ].some(({ sound }) => sound !== "silent")
  const soundOn = soundChoice ?? savedSoundOn
  const { resolvedMode, setMode } = useTheme()
  const [language, setLanguage] = useInterfaceLanguage()
  const t = useTranslate()
  const agentRun = useAgentRun()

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
        await complete.mutateAsync({
          // Running setup again keeps the sounds chosen in Settings unless the switch changed.
          ...(savedSounds && soundOn === savedSoundOn
            ? {}
            : { sound: soundOn ? "success" : "silent" }),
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
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="app-no-drag ms-auto"
          onClick={skipSetup}
          disabled={skip.isPending || setStartAtLogin.isPending}
        >
          {t("Skip setup")}
        </Button>
      </header>

      <div data-testid="first-run-setup-scroll" className="min-h-0 flex-1 overflow-y-auto">
        <div ref={columnRef} className="mx-auto flex w-full max-w-3xl flex-col gap-2.5 px-4 py-3">
          <section className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
            <fieldset aria-label={t("Theme")} className="flex items-center gap-2">
              <span>{t("Theme")}</span>
              <div className="min-w-28">
                <SegmentedToggle
                  testIdPrefix="setup-theme"
                  selected={resolvedMode}
                  options={[
                    { value: "light", label: t("Light") },
                    { value: "dark", label: t("Dark") },
                  ]}
                  onSelect={setMode}
                />
              </div>
            </fieldset>
            <div className="flex items-center gap-2">
              <span>{t("Completion sound")}</span>
              <Switch
                testId="setup-completion-sound"
                label={t("Completion sound")}
                help={undefined}
                checked={soundOn}
                disabled={complete.isPending}
                onChange={setSoundChoice}
              />
            </div>
            <label className="flex items-center gap-2">
              <span>{t("Language")}</span>
              <select
                aria-label={t("Language")}
                value={language}
                onChange={(event) => setLanguage(event.target.value as InterfaceLanguage)}
                className="rounded-md border border-border bg-background px-1.5 py-1 text-xs"
              >
                {LANGUAGES.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <div
              className="flex items-center gap-2"
              title={
                startAtLogin.data?.available === false
                  ? t("Start at login is available in packaged desktop builds.")
                  : t("Launch PI Lab in the background when you sign in.")
              }
            >
              <span>{t("Start at login")}</span>
              <Switch
                testId="setup-start-at-login"
                label={t("Start at login")}
                help={undefined}
                checked={loginAvailable && startAtLoginChoice}
                disabled={!loginAvailable || setStartAtLogin.isPending}
                onChange={setStartAtLoginChoice}
              />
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
            <div className="grid items-start gap-2 sm:grid-cols-2">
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
                    // OpenCode and the Pi agents store keys per provider.
                    if (harness.id !== "opencode" && !isPiAgent(harness.id))
                      saveApiKey.mutate({ agentId: harness.id, apiKey })
                  }}
                  onRetry={() => void harnessCheck.refetch()}
                  onSignIn={() => agentRun.start(harness.id, harness.label, "sign-in")}
                  onInstall={() => agentRun.start(harness.id, harness.label, "install")}
                />
              ))}
            </div>
            <div className="mt-2 grid items-start gap-2 sm:grid-cols-2">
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
              <fieldset
                aria-label={t("Default session mode")}
                title={
                  editorSettings?.saveAgentChats === false
                    ? t("Turn on chat saving in Agents & worktrees to use structured chat.")
                    : undefined
                }
                className="flex min-h-9.5 items-center justify-end gap-2 text-xs"
              >
                <span>{t("Default session mode")}</span>
                <div className="min-w-36">
                  <SegmentedToggle
                    testIdPrefix="setup-session-mode"
                    selected={structuredChat ? "chat" : "terminal"}
                    options={[
                      {
                        value: "terminal",
                        label: t("Terminal"),
                        disabled: !editorSettings || complete.isPending,
                      },
                      {
                        value: "chat",
                        label: t("Chat"),
                        disabled:
                          !editorSettings ||
                          complete.isPending ||
                          editorSettings.saveAgentChats === false,
                      },
                    ]}
                    onSelect={(value) => setStructuredChatChoice(value === "chat")}
                  />
                </div>
              </fieldset>
            </div>
          </section>

          <section className="flex flex-wrap items-center gap-x-8 gap-y-2 rounded-lg border border-border bg-card px-3 py-2">
            <h2 className="font-medium text-sm">{t("Local integrations")}</h2>
            <Integration
              title="GitHub"
              checking={githubCheck.isFetching}
              detail={githubCheck.data?.account ?? t(compactState(githubCheck.data?.state))}
              description="Clone, push, and create pull requests."
              state={githubCheck.data?.state ?? "error"}
            />
            <Integration
              title="Zotero"
              checking={zoteroCheck.isFetching}
              detail={
                zoteroCheck.data === "running" || zoteroCheck.data === "ready"
                  ? t("Detected")
                  : zoteroCheck.data === "installed"
                    ? t("Installed")
                    : t("Not found")
              }
              description="Use your local library as a research source."
              state={
                zoteroCheck.data === "running" || zoteroCheck.data === "ready"
                  ? "authenticated"
                  : zoteroCheck.data === "installed"
                    ? "unauthenticated"
                    : "missing"
              }
            />
          </section>

          {defaultAgentError && (
            <WindowNotice
              role="alert"
              testId="setup-default-agent-error"
              message={defaultAgentError}
            />
          )}
          <RequestErrors
            requests={{
              harnessCheck,
              githubCheck,
              zoteroCheck,
              providerKeys,
              settings,
              startAtLogin,
              setStartAtLogin,
              updateAgents,
              saveApiKey,
              complete,
              skip,
            }}
            testId="first-run-setup-error"
          />

          <footer className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={skipSetup}
              disabled={skip.isPending || setStartAtLogin.isPending}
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
                updateAgents.isPending ||
                setStartAtLogin.isPending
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
      <LookMark kind="busy" className="size-3">
        <Loader2 className="size-3 animate-spin" aria-hidden />
      </LookMark>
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
  /** The saved provider choice; null for agents with no provider choice. */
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
  const [installOpen, setInstallOpen] = useState(false)
  const [errorOpen, setErrorOpen] = useState(false)
  const agent = getAgent(harness.id)
  const signedIn = !checking && harness.state === "authenticated"
  const opencode = harness.id === "opencode"
  const pi = isPiAgent(harness.id)
  const otherProvider = OTHER_PROVIDER_AGENT_IDS.includes(harness.id)
  const methods: readonly AuthMethod[] = pi
    ? ["subscription", "other-provider"]
    : [
        "subscription",
        "api-key",
        // No longer offered: a choice saved earlier shows until another one is picked.
        ...(authMethod === "shell-key" ? ["shell-key" as const] : []),
        ...(otherProvider ? ["other-provider" as const] : []),
      ]
  const piProvider = pi && authMethod === "other-provider"
  const usesProvider =
    providerReady && (opencode ? authMethod === "api-key" : authMethod === "other-provider")
  const status =
    piProvider && harness.state !== "missing" && harness.state !== "error"
      ? usesProvider
        ? "authenticated"
        : "unauthenticated"
      : harness.state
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
    !piProvider &&
    harness.state === "unauthenticated"
  const failed = !checking && harness.state === "error"
  const t = useTranslate()
  /** Show the selected provider status even if the CLI has a separate login. */
  const statusLabel = (): string => {
    if (piProvider && !providerReady && status === "unauthenticated")
      return t("Provider setup incomplete")
    if (usesProvider)
      return t(getProviderPreset(providerChoice?.provider ?? "")?.label ?? "Provider")
    if (usesApiKey) return t("API key")
    if (usesShellKey) return t("Use my shell's settings")
    if (signedIn) return t("Detected")
    if (harness.state === "unauthenticated") return t("Sign in needed")
    return harness.message ?? t("Not detected")
  }
  return (
    <div
      data-testid={`setup-agent-${harness.id}`}
      className={cn(
        // The whole card highlights when its select area is hovered; the area itself
        // opts out of the default button hover, which would draw a hard-edged block.
        "rounded-lg border px-3 py-2 transition-colors has-[[data-card-select]:enabled:hover]:bg-muted/60",
        selected ? "border-primary bg-primary/5" : "border-border",
      )}
    >
      <div className="flex items-start gap-3">
        <button
          type="button"
          data-card-select
          data-no-hover
          className="flex h-10 min-w-0 flex-1 flex-col text-start"
          onClick={detected ? onSelect : undefined}
          disabled={!detected}
        >
          <span className="flex w-full min-w-0 items-center gap-2 font-medium text-sm">
            <span className="shrink-0">{harness.label}</span>
            {checking ? null : <StateIcon state={status} />}
            {checking ? (
              <CheckingLabel />
            ) : (
              <span
                title={statusLabel()}
                className={cn(
                  "min-w-0 truncate font-normal text-xs",
                  detected ? "text-emerald-600" : "text-muted-foreground",
                )}
              >
                {statusLabel()}
              </span>
            )}
          </span>
          {detected ? (
            <span className="mt-0.5 block text-[11px] text-muted-foreground">
              {selected ? t("Default agent") : t("Click to set as default")}
            </span>
          ) : null}
        </button>
        {failed ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={`setup-error-show-${harness.id}`}
              onClick={() => setErrorOpen(true)}
            >
              {t("Details")}
            </Button>
            {errorOpen && (
              <SetupActionDialog
                title={`${t("Check failed")} · ${harness.label}`}
                pending={false}
                onClose={() => setErrorOpen(false)}
              >
                <div className="space-y-3 text-muted-foreground text-xs">
                  <p>{harness.message}</p>
                  <p>
                    {t("Run")}{" "}
                    <code className="font-mono text-foreground" dir="ltr">
                      {harness.executable} {STATUS_COMMAND[harness.id]}
                    </code>{" "}
                    {t("in a terminal to inspect the CLI result, then try again.")}
                  </p>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setErrorOpen(false)
                        onRetry()
                      }}
                    >
                      <RefreshCw className="size-3.5" aria-hidden />
                      {t("Retry detection")}
                    </Button>
                  </div>
                </div>
              </SetupActionDialog>
            )}
          </>
        ) : null}
        {needsSignIn ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid={`setup-sign-in-${harness.id}`}
            onClick={onSignIn}
          >
            {t("Sign in")}
          </Button>
        ) : null}
        {harness.state === "authenticated" && !localServerOff() && !isPiAgent(harness.id) && (
          <ChatImport machine={t("This Mac")} agent={{ id: harness.id, label: harness.label }} />
        )}
        {!checking && harness.state === "missing" && agent?.installCommands && (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={`setup-install-show-${harness.id}`}
              onClick={() => setInstallOpen(true)}
            >
              {t("Install")}
            </Button>
            {installOpen && (
              <SetupActionDialog
                title={`${t("Install")} · ${harness.label}`}
                pending={false}
                onClose={() => setInstallOpen(false)}
              >
                <div
                  data-testid={`setup-install-${harness.id}`}
                  className="space-y-3 text-muted-foreground text-xs"
                >
                  {agent.about && <p>{t(agent.about)}</p>}
                  <p>{t("Official install commands (Install runs the first):")}</p>
                  {agent.installCommands.map((command) => (
                    <code
                      key={command}
                      className="block cursor-text select-text break-all rounded-md bg-muted p-2 font-mono text-foreground"
                      dir="ltr"
                    >
                      {command}
                    </code>
                  ))}
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setInstallOpen(false)}
                    >
                      {t("Cancel")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      data-testid={`setup-install-run-${harness.id}`}
                      onClick={() => {
                        setInstallOpen(false)
                        onInstall()
                      }}
                    >
                      {t("Install")}
                    </Button>
                  </div>
                </div>
              </SetupActionDialog>
            )}
          </>
        )}
      </div>
      <div className="flex h-6 items-center gap-2">
        <fieldset
          aria-label={`${harness.label} ${t("sign-in method")}`}
          className="m-0 flex min-w-0 overflow-hidden rounded-md border border-border p-0 text-[11px]"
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
                "min-w-0 truncate px-2 py-0.5",
                authMethod === method
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted",
              )}
            >
              {t(authMethodLabel(harness.id, method))}
            </button>
          ))}
        </fieldset>
        <ShellKeyWarningButton
          testId={`setup-shell-key-warning-${harness.id}`}
          agentId={harness.id}
          agentLabel={harness.label}
        />
      </div>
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

/** One integration and its state, on the integrations row. */
function Integration({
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
    <div className="flex items-center gap-2" title={t(description)}>
      <span className="font-medium text-sm">{title}</span>
      {checking ? (
        <CheckingLabel />
      ) : (
        <>
          <StateIcon state={state} />
          <span
            className={cn(
              "text-xs",
              state === "authenticated" ? "text-emerald-600" : "text-muted-foreground",
            )}
          >
            {detail}
          </span>
        </>
      )}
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
