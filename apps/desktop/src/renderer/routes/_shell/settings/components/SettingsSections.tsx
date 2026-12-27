import type {
  AgentSettings,
  NotificationEventSettings,
  NotificationSettings,
  ProjectConfigStorage,
} from "@pi-lab/local-db"
import {
  ANALYSIS_FORMAT_LABELS,
  ANALYSIS_FORMATS,
  type AnalysisFormat,
  type ChatPromptStyle,
  DEFAULT_EDITOR_SETTINGS,
  type EditorSettings,
  type ProjectCardButton,
  type PythonRunDestination,
} from "@pi-lab/local-db/editor-settings"
import {
  AGENT_EFFORT_LEVELS,
  type AgentAuthMethod,
  getAgent,
  isPiAgent,
  OTHER_PROVIDER_AGENT_IDS,
} from "@pi-lab/shared"
import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useLayoutEffect, useState } from "react"
import { type CaffeineMode, type CaffeineScope, useCaffeine } from "../../../../caffeine"
import {
  SETUP_AGENT_IDS,
  type SetupAgentId,
  useAgentRun,
} from "../../../../components/AgentRun/AgentRun"
import { ApprovalChoices } from "../../../../components/ApprovalChoices"
import { ProjectMarkdownChoice } from "../../../../components/ProjectMarkdownChoice"
import {
  ProviderFields,
  type ProviderFieldValues,
} from "../../../../components/ProviderFields/ProviderFields"
import { ShellKeyWarning } from "../../../../components/ShellKeyWarning/ShellKeyWarning"
import { allEditorThemes, defaultEditorThemeId } from "../../../../Editor/components/editorThemes"
import {
  type InterfaceLanguage,
  LANGUAGES,
  useInterfaceLanguage,
  useTranslate,
} from "../../../../i18n/language"
import {
  ISSUE_ACTION_LABELS,
  type IssueKind,
  useOpenIssueForm,
} from "../../../../issueReport/issueForms"
import { RequestErrors } from "../../../../notifications/RequestErrors"
import {
  NOTIFICATION_SOUND_OPTIONS,
  type NotificationSoundId,
  playNotificationSound,
} from "../../../../notifications/sounds"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import {
  EDITOR_FONT_DEFAULT_FAMILY,
  EDITOR_FONT_DEFAULT_SIZE,
  EDITOR_FONT_MAX_SIZE,
  EDITOR_FONT_MIN_SIZE,
  type LocalEchoPreference,
  type NewSessionKind,
  PROJECT_PANEL_LABELS,
  useAnalysisChartColors,
  useAnalysisFlatList,
  useDefaultAgentId,
  useDefaultResultsFolder,
  useDigitalRainDensity,
  useDigitalRainSpeed,
  useEditorFontFamily,
  useEditorFontSize,
  useExperimentalPlanProject,
  useExperimentalV2,
  useExperimentRunsFile,
  useExperimentRunsSource,
  useExperimentTracker,
  useFetchExperimentsInstructions,
  useLabMemory,
  useLinkTaskAgent,
  useLocalEcho,
  useNewSessionKind,
  useProjectTabDefaults,
  useRestoreProjectTabs,
  useShowAnalysisSection,
  useShowClusterSection,
  useShowCodeChanges,
  useShowEditorSection,
  useShowExperimentsSection,
  useShowFilesPanel,
  useShowLabSection,
  useShownNavEntries,
  useShowProjectCardTimeline,
  useShowProjectHoverAttention,
  useShowProjectHoverSummary,
  useShowResearchHeartbeatSection,
  useShowSkillsPanel,
  useShowStatusBar,
  useSidebarFeatureHelp,
  useSwitchChat,
  useTerminalChat,
} from "../../../../preferences/preferences"
import { type ThemeMode, useTheme } from "../../../../providers/ThemeProvider"
import {
  bindingFromEvent,
  findShortcutConflict,
  formatBinding,
  SHORTCUTS,
  useShortcutBindings,
} from "../../../../shortcuts/shortcuts"
import { useTRPC } from "../../../../trpc/react"
import { RequiresCapability } from "../../../../trpc/serverCapabilities"
import { useProjectCardButtons } from "../../../../trpc/useProjectCardButtons"
import { requestUpdateCheck } from "../../../../updates/UpdateFeedback"
import { ProjectSetupWizard } from "../../components/ProjectSetupWizard"
import { CHANNEL_NAMES } from "../../components/StatusBar/StatusBar"
import {
  oldRunsSentence,
  oldSessionsSentence,
} from "../../projects/components/CentralPanel/RestoreOutcome"
import { ExperimentsStructureSelect } from "../../science/components/ScienceAnalysis/components/ExperimentsStructure"
import { PALETTES } from "../../science/components/ScienceAnalysis/components/MetricChart/palettes"
import { LibrarySourceChooser } from "../../science/components/ScienceLibrary/components/LibrarySourceChooser"
import { AgyHooks } from "./AgyHooks"
import { AlphaTestingResets } from "./AlphaTestingResets"
import { AppThemeGallery } from "./AppThemeGallery"
import { ChatMode, ChatSettings } from "./ChatSettings"
import { ResetApp } from "./ResetApp"
import {
  FieldLabel,
  SelectField,
  SettingsSection,
  TextAreaField,
  TextField,
  ToggleField,
} from "./SettingsControls"
import { UxThemeGallery } from "./UxThemeGallery"

const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  muted: false,
  agentInput: { enabled: true, sound: "chime" },
  agentTurnCompletion: { enabled: true, sound: "success" },
  terminalCompletion: { enabled: true, sound: "success" },
  workflowStart: { enabled: false, sound: "pulse" },
  workflowCompletion: { enabled: true, sound: "success" },
  workflowFailure: { enabled: true, sound: "alert" },
}

/** Buttons that open the GitHub bug report and feature request forms. */
function IssueReportButtons() {
  const t = useTranslate()
  const openIssueForm = useOpenIssueForm()
  const [error, setError] = useState<string | null>(null)
  const choose = (kind: IssueKind) => {
    setError(null)
    openIssueForm(kind).catch((cause: unknown) =>
      setError(`${t("Could not open the issue form")}: ${String(cause)}`),
    )
  }
  return (
    <div className="px-4 py-3">
      <div className="flex gap-2">
        {(["bug", "feature"] as const).map((kind) => (
          <Button
            key={kind}
            type="button"
            variant="outline"
            size="sm"
            data-testid={`settings-issue-report-${kind}`}
            onClick={() => choose(kind)}
          >
            {t(ISSUE_ACTION_LABELS[kind])}
          </Button>
        ))}
      </div>
      {error ? (
        <WindowNotice
          role="alert"
          onDismiss={() => setError(null)}
          testId="settings-issue-error"
          message={error}
        />
      ) : null}
    </div>
  )
}

/** A code fingerprint as Settings shows it: its first 8 hex digits. */
function shortFingerprint(fingerprint: string): string {
  return fingerprint.slice(0, 8)
}

/** How often Settings asks again while a terminal service of an older version runs. */
const DRAINING_POLL_MS = 5_000

/**
 * The app version, the code fingerprints of the running PTY daemon (the
 * "terminal service") and of the daemon this build would start, and the
 * services of older versions that keep their terminals after an update. When
 * terminals run on one, "N terminals run on an older version" with a "Restart
 * them" button (agents resume their conversation, shells reopen fresh in the
 * same folder). Never a prompt.
 */
function VersionInfo() {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const app = useQuery(trpc.system.appInfo.queryOptions())
  const daemon = useQuery({ ...trpc.server.ptyDaemon.queryOptions(), refetchOnMount: "always" })
  const daemons = useQuery({
    ...trpc.server.ptyDaemons.queryOptions(),
    refetchOnMount: "always",
    refetchInterval: (query) =>
      query.state.data?.some((entry) => entry.state === "draining") ? DRAINING_POLL_MS : false,
  })
  const draining = (daemons.data ?? []).filter((entry) => entry.state === "draining")
  const old = useQuery({
    ...trpc.terminal.oldSessions.queryOptions(),
    enabled: draining.length > 0,
    refetchInterval: DRAINING_POLL_MS,
  })
  const oldCount = draining.length > 0 ? (old.data?.restartable.length ?? 0) : 0
  const runCount = draining.length > 0 ? (old.data?.staying.length ?? 0) : 0
  const restart = useMutation(
    trpc.terminal.restartOldSessions.mutationOptions({
      onSettled: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.server.ptyDaemons.queryKey() })
        void queryClient.invalidateQueries({ queryKey: trpc.terminal.oldSessions.queryKey() })
      },
    }),
  )
  const failed = restart.data?.failed ?? []
  const running = daemon.data?.running
  const runningText =
    running === undefined
      ? ""
      : running === null
        ? t("Not running")
        : `${t("Running:")} ${running.fingerprint === null ? t("Unknown") : shortFingerprint(running.fingerprint)}`
  return (
    <div className="flex flex-col gap-1 px-4 py-3">
      <p className="text-sm">
        {t("Version")}{" "}
        <span data-testid="settings-app-version">
          {app.data
            ? `${CHANNEL_NAMES[app.data.channel]} ${app.data.commit ?? app.data.version}`
            : ""}
        </span>
      </p>
      <p className="text-sm">
        {t("Terminal service")}{" "}
        <span data-testid="settings-pty-daemon">
          {daemon.data
            ? `${runningText} · ${t("This app:")} ${shortFingerprint(daemon.data.thisBuild)}`
            : ""}
        </span>
      </p>
      {draining.map((entry, index) => (
        <p
          // Fingerprints may be unknown (null) for very old services; the order is stable.
          // biome-ignore lint/suspicious/noArrayIndexKey: entries have no other stable id.
          key={`${entry.fingerprint ?? "unknown"}-${entry.protocol}-${index}`}
          data-testid="settings-pty-daemon-draining"
          className="text-sm"
        >
          {t("Older version:")}{" "}
          {entry.fingerprint === null ? t("Unknown") : shortFingerprint(entry.fingerprint)}
          {" · "}
          {entry.sessions === 1
            ? t("1 terminal")
            : t("{count} terminals").replace("{count}", String(entry.sessions))}
        </p>
      ))}
      <p className="text-muted-foreground text-xs">
        {t(
          "Code fingerprints of the terminal service new terminals start on and of this app's. After an update, terminals keep running on the service of the older version until they end; that service then stops.",
        )}
      </p>
      {oldCount > 0 ? (
        <div data-testid="settings-old-sessions" className="flex items-center gap-3 pt-1">
          <p className="text-sm">{oldSessionsSentence(t, oldCount)}</p>
          <Button
            data-testid="settings-restart-old-sessions"
            size="sm"
            variant="outline"
            disabled={restart.isPending}
            onClick={() => restart.mutate()}
          >
            {t("Restart them")}
          </Button>
        </div>
      ) : null}
      {oldCount > 0 ? (
        <p className="text-muted-foreground text-xs">
          {t(
            "Agents resume their conversation and shells waiting at their prompt reopen in the same folder, on this version. A shell still running a command keeps going on the older version.",
          )}
        </p>
      ) : null}
      {runCount > 0 ? (
        <p data-testid="settings-old-runs" className="text-sm">
          {oldRunsSentence(t, runCount)}
        </p>
      ) : null}
      {failed.map((entry) => (
        <WindowNotice
          key={entry.sessionId}
          role="alert"
          testId="settings-restart-error"
          message={`${t("Could not restart an agent:")} ${entry.reason}`}
        />
      ))}
      <RequestErrors
        requests={{ app, daemon, daemons, old, restart }}
        testId="settings-version-error"
      />
    </div>
  )
}

/** General — app-wide behavior (DB-backed via `settings.updateGeneral`). The default
 *  Settings landing (⌘,). */
export function GeneralSection() {
  const t = useTranslate()
  const [language, setLanguage] = useInterfaceLanguage()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  // The main process saves the remembered quit choice without the renderer, so read the
  // settings again each time General opens.
  const settingsQuery = useQuery({ ...trpc.settings.get.queryOptions(), refetchOnMount: "always" })
  const startAtLoginQuery = useQuery(trpc.system.startAtLogin.queryOptions())
  const updateGeneral = useMutation(
    trpc.settings.updateGeneral.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
    }),
  )
  const setStartAtLogin = useMutation(
    trpc.system.setStartAtLogin.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.system.startAtLogin.queryKey() }),
    }),
  )
  const keepRunningAfterClose = settingsQuery.data?.keepRunningAfterClose ?? true
  const quitChoice = settingsQuery.data?.quitChoice ?? "ask"
  const publicUpdateChannel = settingsQuery.data?.publicUpdateChannel ?? "stable"
  const [restoreProjectTabs, setRestoreProjectTabs] = useRestoreProjectTabs()

  return (
    <SettingsSection
      testId="settings-section-general"
      title="General"
      description="App-wide behavior."
    >
      <SelectField
        testId="settings-interface-language"
        label="Language"
        description="Choose the language used by PI Lab."
        value={language}
        options={LANGUAGES.map((item) => ({ value: item.code, label: item.label }))}
        onChange={(next) => setLanguage(next as InterfaceLanguage)}
      />
      <SelectField
        testId="settings-update-channel"
        label="Update channel"
        description="Choose Stable or Beta for the public PI Lab app. Restart PI Lab after changing channels. Local development builds do not auto-update."
        value={publicUpdateChannel}
        options={[
          { value: "stable", label: "Stable" },
          { value: "beta", label: "Beta" },
        ]}
        onChange={(next) =>
          updateGeneral.mutate({ publicUpdateChannel: next as "stable" | "beta" })
        }
      />
      <div className="px-4 py-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="settings-check-for-updates"
          onClick={requestUpdateCheck}
        >
          {t("Check for updates")}
        </Button>
      </div>
      <VersionInfo />
      <IssueReportButtons />
      <ToggleField
        testId="settings-keep-running-after-close"
        label="Keep running after window closes"
        description="Keep PI Lab running after its last window closes."
        checked={keepRunningAfterClose}
        onChange={(value) => updateGeneral.mutate({ keepRunningAfterClose: value })}
      />
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div>
          <p className="text-sm">{t("When quitting")}</p>
          <p className="text-muted-foreground text-xs" data-testid="settings-quit-choice">
            {quitChoice === "background"
              ? t("Remembered: Move to background")
              : t("Ask every time")}
          </p>
        </div>
        {quitChoice === "background" ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="settings-quit-choice-reset"
            onClick={() => updateGeneral.mutate({ quitChoice: "ask" })}
          >
            {t("Ask every time")}
          </Button>
        ) : null}
      </div>
      <ToggleField
        testId="settings-start-at-login"
        label="Start at login"
        description="Launch PI Lab in the background when you sign in."
        checked={startAtLoginQuery.data?.enabled ?? false}
        disabled={startAtLoginQuery.data?.available === false || setStartAtLogin.isPending}
        onChange={(value) => setStartAtLogin.mutate({ enabled: value })}
      />
      {startAtLoginQuery.data?.available === false ? (
        <p className="px-4 py-3 text-muted-foreground text-xs">
          {t("Start at login is available in packaged desktop builds.")}
        </p>
      ) : null}
      <RequestErrors
        requests={{ updateGeneral, setStartAtLogin, startAtLoginQuery }}
        testId="settings-general-error"
      />
      <ToggleField
        testId="settings-restore-project-tabs"
        label="Restore project tabs"
        description="Reopen files and restore terminal and agent tabs when PI Lab relaunches."
        checked={restoreProjectTabs}
        onChange={setRestoreProjectTabs}
      />
      <RunSetupAgainField />
      <AlphaTestingResets />
      <ResetApp />
    </SettingsSection>
  )
}

/** Reopen the setup wizard from General or Agents settings. */
function RunSetupAgainField() {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <div>
        <p className="text-sm">{t("First-launch setup")}</p>
        <p className="text-muted-foreground text-xs">
          {t("Recheck harnesses and local integrations or change initial preferences.")}
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-testid="settings-run-setup"
        onClick={() => {
          window.location.hash = "#/setup"
        }}
      >
        {t("Run setup again")}
      </Button>
    </div>
  )
}

/** Appearance keeps layout, palette and light/dark/system mode independent. */
export function AppearanceSection() {
  const t = useTranslate()
  const { mode, setMode } = useTheme()
  const [digitalRainDensity, setDigitalRainDensity] = useDigitalRainDensity()
  const [digitalRainSpeed, setDigitalRainSpeed] = useDigitalRainSpeed()
  const [statusBar, setStatusBar] = useShowStatusBar()
  const [featureHelp, setFeatureHelp] = useSidebarFeatureHelp()

  return (
    <SettingsSection
      testId="settings-section-appearance"
      title="Appearance"
      description="How PI Lab looks."
    >
      <UxThemeGallery />
      <SelectField
        testId="settings-theme-mode"
        label="Theme mode"
        description="Use a light, dark, or system-matched interface."
        value={mode}
        options={[
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
          { value: "system", label: "System" },
        ]}
        onChange={(value) => setMode(value as ThemeMode)}
      />
      <AppThemeGallery />
      <ToggleField
        testId="settings-status-bar"
        label="Status bar (footer)"
        description="Show a small status bar at the bottom of the window."
        checked={statusBar}
        onChange={setStatusBar}
      />
      <ToggleField
        testId="settings-feature-help"
        label="Feature help box"
        description="Show the “What’s this?” box in the sidebar, which explains the control under the pointer."
        checked={featureHelp}
        onChange={setFeatureHelp}
      />
      <div
        id="appearance-advanced"
        data-testid="appearance-advanced"
        className="flex flex-col gap-1 px-4 py-3"
      >
        <h3 className="font-medium text-sm">{t("Advanced")}</h3>
        <p className="text-muted-foreground text-xs">
          {t("These controls apply globally across PI Lab.")}
        </p>
      </div>
      <div className="border-border border-t px-4 pt-3">
        <h4 className="font-medium text-sm">{t("Digital Rain thumbnails")}</h4>
        <p className="mt-1 text-muted-foreground text-xs">
          {t(
            "Black-and-white ASCII rain uses freshly sampled project files every time PI Lab launches.",
          )}
        </p>
      </div>
      <SelectField
        testId="settings-digital-rain-density"
        label="Digital Rain density"
        description="Caps the number of visible streams in every Digital Rain thumbnail."
        value={digitalRainDensity}
        options={[
          { value: "sparse", label: "Sparse" },
          { value: "normal", label: "Normal" },
          { value: "dense", label: "Dense" },
        ]}
        onChange={(value) => setDigitalRainDensity(value as typeof digitalRainDensity)}
      />
      <SelectField
        testId="settings-digital-rain-speed"
        label="Digital Rain speed"
        description="Sets the low-frequency animation rate for every Digital Rain thumbnail."
        value={digitalRainSpeed}
        options={[
          { value: "slow", label: "Slow" },
          { value: "normal", label: "Normal" },
          { value: "fast", label: "Fast" },
        ]}
        onChange={(value) => setDigitalRainSpeed(value as typeof digitalRainSpeed)}
      />
    </SettingsSection>
  )
}

/** Global font controls shared by every editor. */
function EditorTypography() {
  const t = useTranslate()
  const trpc = useTRPC()
  const fontsQuery = useQuery(trpc.system.fonts.queryOptions())
  const [fontFamily, setFontFamily] = useEditorFontFamily()
  const [fontSize, setFontSize] = useEditorFontSize()
  const detectedFamilies = fontsQuery.data?.families ?? []
  const familyOptions = [
    { value: EDITOR_FONT_DEFAULT_FAMILY, label: "System monospace (default)" },
    ...(fontFamily !== EDITOR_FONT_DEFAULT_FAMILY && !detectedFamilies.includes(fontFamily)
      ? [{ value: fontFamily, label: `${fontFamily} (currently unavailable)` }]
      : []),
    ...detectedFamilies.map((family) => ({ value: family, label: family })),
  ]
  const fontError =
    fontsQuery.data?.error ??
    (fontsQuery.error
      ? "System fonts could not be detected. The default monospace font is still available."
      : null)

  return (
    <div id="editor-typography" data-testid="editor-typography">
      <SelectField
        testId="settings-editor-font-family"
        label="Editor font family"
        description={
          fontsQuery.isPending
            ? "Detecting fonts installed on this system…"
            : "System-installed fonts."
        }
        value={fontFamily}
        options={familyOptions}
        onChange={setFontFamily}
      />
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <label htmlFor="settings-editor-font-size" className="text-foreground text-sm">
            {t("Editor font size")}
          </label>
          <span className="text-muted-foreground text-xs">
            {EDITOR_FONT_MIN_SIZE}–{EDITOR_FONT_MAX_SIZE} {t("pixels.")}
          </span>
        </div>
        <input
          id="settings-editor-font-size"
          data-testid="settings-editor-font-size"
          type="number"
          min={EDITOR_FONT_MIN_SIZE}
          max={EDITOR_FONT_MAX_SIZE}
          step={1}
          value={fontSize}
          onChange={(event) => setFontSize(Number(event.target.value))}
          className="w-20 rounded-md border border-border bg-background px-2 py-1 text-foreground text-sm outline-none"
        />
      </div>
      {fontError ? (
        <WindowNotice role="alert" testId="settings-editor-font-error" message={fontError} />
      ) : null}
      <div className="flex justify-end px-4 py-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="settings-editor-font-reset"
          onClick={() => {
            setFontFamily(EDITOR_FONT_DEFAULT_FAMILY)
            setFontSize(EDITOR_FONT_DEFAULT_SIZE)
          }}
        >
          {t("Reset editor typography")}
        </Button>
      </div>
    </div>
  )
}

/** Editor preferences persisted in the DB, including the in-editor gear controls. */
/**
 * A skill linked to an action (Plan research, Auto-research), by its folder name in the
 * project or user skills folders. Typed, then saved with Save; saving an empty name unlinks.
 */
function SkillLinkField({
  testId,
  label,
  description,
  setting,
  saved,
}: {
  testId: string
  label: string
  description: string
  setting: "planResearchSkill" | "autoResearchSkill"
  saved: string
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  // The typed name, or null while it shows the saved one.
  const [draft, setDraft] = useState<string | null>(null)
  const update = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () => {
        setDraft(null)
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
      },
    }),
  )
  const typed = (draft ?? saved).trim()
  return (
    <div className="flex flex-col gap-2 px-4 py-3 text-sm">
      <span>{t(label)}</span>
      <p className="text-muted-foreground text-xs">{t(description)}</p>
      <div className="flex items-center gap-2">
        <input
          type="text"
          data-testid={testId}
          aria-label={t(label)}
          value={draft ?? saved}
          placeholder={t("Not linked")}
          onChange={(event) => setDraft(event.target.value)}
          className="w-56 rounded-md border border-border bg-background px-2 py-1 font-mono text-foreground text-xs outline-none"
        />
        <Button
          data-testid={`${testId}-save`}
          variant="outline"
          size="sm"
          disabled={typed === saved || update.isPending}
          onClick={() => update.mutate({ [setting]: typed })}
        >
          {t("Save")}
        </Button>
      </div>
      {update.error ? (
        <WindowNotice
          key={update.submittedAt}
          role="alert"
          testId="settings-skill-link-error"
          message={update.error.message}
        />
      ) : null}
    </div>
  )
}

/**
 * The skill the Analysis view's Report button starts an agent with, by its
 * folder name in the project or user skills folders. Typed, then saved with Save.
 */
function ReportSkillField({ saved }: { saved: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  // The typed name, or null while it shows the saved one.
  const [draft, setDraft] = useState<string | null>(null)
  const update = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () => {
        setDraft(null)
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
      },
    }),
  )
  const typed = draft?.trim() ?? ""
  return (
    <div className="flex flex-col gap-2 px-4 py-3 text-sm">
      <span>{t("Report skill")}</span>
      <p className="text-muted-foreground text-xs">
        {t(
          "Skill the Report button in Analysis starts an agent with: its folder name in the project or user skills folders.",
        )}
      </p>
      <div className="flex items-center gap-2">
        <input
          type="text"
          data-testid="settings-report-skill"
          aria-label={t("Report skill")}
          value={draft ?? saved}
          placeholder={DEFAULT_EDITOR_SETTINGS.reportSkill}
          onChange={(event) => setDraft(event.target.value)}
          className="w-56 rounded-md border border-border bg-background px-2 py-1 font-mono text-foreground text-xs outline-none"
        />
        <Button
          data-testid="settings-report-skill-save"
          variant="outline"
          size="sm"
          disabled={typed === "" || typed === saved || update.isPending}
          onClick={() => update.mutate({ reportSkill: typed })}
        >
          {t("Save")}
        </Button>
      </div>
      {update.error ? (
        <WindowNotice
          key={update.submittedAt}
          role="alert"
          testId="settings-report-skill-error"
          message={update.error.message}
        />
      ) : null}
    </div>
  )
}

export function EditorSection() {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const settingsQuery = useQuery(trpc.settings.get.queryOptions())
  const editor: EditorSettings = settingsQuery.data?.editor ?? DEFAULT_EDITOR_SETTINGS
  const { resolvedMode } = useTheme()
  const customEditorThemes = editor.customEditorThemes ?? []
  const pythonRunDestination = editor.pythonRunDestination ?? "central"
  const update = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
    }),
  )
  const importThemes = useMutation(trpc.system.importEditorThemes.mutationOptions())
  const [themeErrors, setThemeErrors] = useState<string[]>([])
  const [persistenceError, setPersistenceError] = useState("")
  const patch = (next: Partial<EditorSettings>) => {
    setPersistenceError("")
    update.mutate(next, {
      onError: (error) => setPersistenceError(error.message),
    })
  }
  const themes = allEditorThemes(customEditorThemes)

  const importCustomThemes = async () => {
    setThemeErrors([])
    const result = await importThemes.mutateAsync()
    const byId = new Map(customEditorThemes.map((theme) => [theme.id, theme]))
    for (const theme of result.themes) byId.set(theme.id, theme)
    if (result.themes.length > 0) {
      setPersistenceError("")
      await update
        .mutateAsync({
          customEditorThemes: [...byId.values()],
          editorTheme: result.themes[0]?.id ?? editor.editorTheme,
        })
        .catch((error: Error) => {
          setPersistenceError(error.message)
        })
    }
    setThemeErrors(result.errors.map((error) => `${error.filename}: ${error.message}`))
  }

  const removeCustomTheme = (id: string) => {
    patch({
      customEditorThemes: customEditorThemes.filter((theme) => theme.id !== id),
      // Back to the stored default, which follows the app's light/dark appearance.
      ...(editor.editorTheme === id ? { editorTheme: DEFAULT_EDITOR_SETTINGS.editorTheme } : {}),
    })
  }

  return (
    <SettingsSection
      testId="settings-section-editor"
      title="Editor"
      description="Built-in editor behaviour."
    >
      <EditorTypography />
      <ToggleField
        testId="settings-editor-autosave"
        label="Autosave"
        description="Save on a short delay instead of ⌘S."
        checked={editor.autosave}
        onChange={(value) => patch({ autosave: value })}
      />
      <ToggleField
        testId="settings-editor-vim"
        label="Vim mode"
        description="CodeMirror Vim keymap."
        checked={editor.vim}
        onChange={(value) => patch({ vim: value })}
      />
      <ToggleField
        testId="settings-editor-diagnostics"
        label="Python diagnostics"
        description="Type-check and lint open Python files."
        checked={editor.diagnosticsEnabled}
        onChange={(value) => patch({ diagnosticsEnabled: value })}
      />
      <ToggleField
        testId="settings-editor-format-on-save"
        label="Format on save"
        description="Run ruff format on ⌘S."
        checked={editor.formatOnSave}
        onChange={(value) => patch({ formatOnSave: value })}
      />
      <ToggleField
        testId="settings-editor-show-hidden-files"
        label="Show hidden files"
        description="List files and folders whose name starts with a dot in the file tree."
        checked={editor.showHiddenFiles}
        onChange={(value) => patch({ showHiddenFiles: value })}
      />
      <ToggleField
        testId="settings-editor-confirm-file-delete"
        label="Confirm before deleting files"
        description="Ask before moving a file or folder in the file tree to the Trash."
        checked={editor.confirmFileDelete}
        onChange={(value) => patch({ confirmFileDelete: value })}
      />
      <SelectField
        testId="settings-editor-checker"
        label="Type checker"
        description="Python type checker for diagnostics."
        value={editor.typeChecker}
        options={[
          { value: "ty", label: "ty" },
          { value: "pyrefly", label: "pyrefly" },
        ]}
        onChange={(value) => patch({ typeChecker: value as EditorSettings["typeChecker"] })}
      />
      <SelectField
        testId="settings-python-run-destination"
        label="Run Python in"
        description="Default destination for the Run button."
        value={pythonRunDestination}
        options={[
          { value: "central", label: "New tab" },
          { value: "below-editor", label: "Below editor" },
        ]}
        onChange={(value) => patch({ pythonRunDestination: value as PythonRunDestination })}
      />
      <SelectField
        testId="settings-research-diary-format"
        label="Research journal format"
        description="File format of each project's research journal (md/research-diary). Switching to or from Quarto renames the journal file when its panel next opens."
        value={editor.researchDiaryFormat}
        options={[
          { value: "md", label: ".md" },
          { value: "qmd", label: ".qmd (Quarto Markdown)" },
          { value: "myst", label: ".md (MyST Markdown)" },
        ]}
        onChange={(value) =>
          patch({ researchDiaryFormat: value as EditorSettings["researchDiaryFormat"] })
        }
      />
      <SelectField
        testId="settings-analysis-format"
        label="Analysis format"
        description="Format agents write analysis in. A project can choose its own in Edit project."
        value={editor.analysisFormat}
        options={ANALYSIS_FORMATS.map((format) => ({
          value: format,
          label: ANALYSIS_FORMAT_LABELS[format],
        }))}
        onChange={(value) => patch({ analysisFormat: value as AnalysisFormat })}
      />
      <ReportSkillField saved={editor.reportSkill ?? DEFAULT_EDITOR_SETTINGS.reportSkill} />
      <SelectField
        testId="settings-editor-theme"
        label="Editor theme"
        description="Color theme for the code editor."
        value={
          themes.some((theme) => theme.id === editor.editorTheme)
            ? editor.editorTheme
            : defaultEditorThemeId(resolvedMode)
        }
        groups={[
          {
            label: "Light",
            options: themes
              .filter((theme) => theme.mode === "light")
              .map((theme) => ({
                value: theme.id,
                label: theme.label,
              })),
          },
          {
            label: "Dark",
            options: themes
              .filter((theme) => theme.mode === "dark")
              .map((theme) => ({
                value: theme.id,
                label: theme.label,
              })),
          },
        ]}
        onChange={(value) => patch({ editorTheme: value })}
      />
      <div className="flex flex-col gap-3 px-4 py-3" data-testid="settings-editor-theme-gallery">
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-col">
            <span className="text-foreground text-sm">{t("Custom themes")}</span>
            <span className="text-muted-foreground text-xs">
              {t("Import one or more VS Code JSON color themes.")}
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="settings-import-editor-themes"
            disabled={importThemes.isPending}
            onClick={() => void importCustomThemes()}
          >
            {t("Import themes…")}
          </Button>
        </div>
        {customEditorThemes.length > 0 ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {customEditorThemes.map((theme) => (
              <div
                key={theme.id}
                data-testid="settings-custom-editor-theme"
                className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2"
                style={{
                  background: theme.colors.background,
                  color: theme.colors.foreground,
                }}
              >
                <button
                  type="button"
                  className="truncate text-left text-xs"
                  aria-pressed={editor.editorTheme === theme.id}
                  onClick={() => patch({ editorTheme: theme.id })}
                >
                  {theme.name}
                </button>
                <button
                  type="button"
                  data-testid={`settings-remove-editor-theme-${theme.id}`}
                  className="self-start text-[10px] opacity-75 hover:opacity-100"
                  onClick={() => removeCustomTheme(theme.id)}
                >
                  {t("Remove")}
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {themeErrors.length > 0 || importThemes.error || persistenceError ? (
          <WindowNotice
            role="alert"
            testId="settings-editor-theme-errors"
            message={[...themeErrors, importThemes.error?.message, persistenceError]
              .filter(Boolean)
              .join("\n")}
          />
        ) : null}
      </div>
    </SettingsSection>
  )
}

/** Agents & worktrees — default agent + the session/quit policies (DB-backed). */
export function AgentsSection() {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const agentsQuery = useQuery(trpc.agents.list.queryOptions(undefined, { staleTime: 0 }))
  const settingsQuery = useQuery(trpc.settings.get.queryOptions())
  const [defaultAgent, setDefaultAgent, defaultAgentError] = useDefaultAgentId()
  const updateGeneral = useMutation(
    trpc.settings.updateGeneral.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
    }),
  )
  const updateAgents = useMutation(
    trpc.settings.updateAgents.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
        void queryClient.invalidateQueries({ queryKey: trpc.agents.list.queryKey() })
        // The shell key warning shows only for agents on Subscription.
        void queryClient.invalidateQueries({ queryKey: trpc.setup.shellKeyWarnings.queryKey() })
      },
    }),
  )

  const apiKeysQuery = useQuery(trpc.setup.apiKeys.queryOptions())
  const saveApiKey = useMutation(
    trpc.setup.saveApiKey.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.setup.apiKeys.queryKey() }),
    }),
  )

  // Each CLI's login state, for Sign in on its row.
  const loginQuery = useQuery(trpc.setup.harnesses.queryOptions(undefined, { staleTime: 0 }))
  const agentRun = useAgentRun()

  const agents = agentsQuery.data ?? []
  const worktreePerAgent = settingsQuery.data?.worktreePerAgent ?? false
  const agentSettings: AgentSettings = settingsQuery.data?.agents ?? {
    launchDefaults: {},
    defaultAgentId: null,
    projectConfigStorage: "app",
    executableOverrides: {},
    setupCompleted: false,
  }

  return (
    <SettingsSection
      testId="settings-section-agents"
      title="Agents & worktrees"
      description="Defaults for launching external CLI agents."
    >
      <RunSetupAgainField />
      <ChatSettings />
      <SelectField
        testId="settings-default-agent"
        label="Default terminal agent"
        description="Used when you open an agent in a project."
        value={defaultAgent}
        options={agents.map((agent) => ({ value: agent.id, label: agent.label }))}
        onChange={setDefaultAgent}
      />
      {settingsQuery.data && agents.some((agent) => agent.id === defaultAgent) && (
        <TerminalArgsField
          key={defaultAgent}
          args={agentSettings.launchDefaults?.[defaultAgent]?.terminalArgs ?? []}
          onSave={(terminalArgs) =>
            updateAgents.mutate({ launchDefaults: { [defaultAgent]: { terminalArgs } } })
          }
        />
      )}
      {agents
        .filter((agent): agent is typeof agent & { id: SetupAgentId } =>
          SETUP_AGENT_IDS.includes(agent.id as SetupAgentId),
        )
        .map((agent) => (
          <AgentLaunchDefaultsField
            key={agent.id}
            agent={agent}
            configured={agentSettings.launchDefaults?.[agent.id] ?? {}}
            apiKeySaved={apiKeysQuery.data?.[agent.id] ?? false}
            savingKey={saveApiKey.isPending || updateAgents.isPending}
            onSave={(value) => updateAgents.mutate({ launchDefaults: { [agent.id]: value } })}
            onSaveKey={(apiKey) =>
              // OpenCode and the Pi agents store keys per provider.
              agent.id === "opencode" || isPiAgent(agent.id)
                ? Promise.resolve()
                : saveApiKey.mutateAsync({ agentId: agent.id, apiKey })
            }
          />
        ))}
      <SecretProtectionField />
      <ToggleField
        testId="settings-worktree-per-agent"
        label="New worktree per agent"
        description="Always isolate each agent in its own git worktree."
        checked={worktreePerAgent}
        onChange={(value) => updateGeneral.mutate({ worktreePerAgent: value })}
      />
      <SelectField
        testId="settings-project-config-storage"
        label="Per-project config storage"
        description="Keep project launch choices in app memory, .pi-lab/config.json, or both."
        value={agentSettings.projectConfigStorage}
        options={[
          { value: "app", label: "App memory" },
          { value: "project", label: ".pi-lab/config.json" },
          { value: "both", label: "Both (project file wins)" },
        ]}
        onChange={(value) =>
          updateAgents.mutate({ projectConfigStorage: value as ProjectConfigStorage })
        }
      />
      {agentRun.dialog}
      {loginQuery.error ? (
        <WindowNotice
          role="alert"
          testId="settings-sign-in-error"
          message={`${t("Could not check agent sign-in:")} ${loginQuery.error.message}`}
        />
      ) : null}
      <div className="divide-y divide-border">
        {agents.map((agent) => (
          <AgentExecutableField
            key={`${agent.id}:${agentSettings.executableOverrides[agent.id] ?? ""}`}
            agent={agent}
            needsSignIn={
              (!isPiAgent(agent.id) ||
                agentSettings.launchDefaults?.[agent.id]?.authMethod !== "other-provider") &&
              loginQuery.data?.harnesses.find((status) => status.id === agent.id)?.state ===
                "unauthenticated"
            }
            onSignIn={() => agentRun.start(agent.id as SetupAgentId, agent.label, "sign-in")}
            onInstall={() => agentRun.start(agent.id as SetupAgentId, agent.label, "install")}
            configured={agentSettings.executableOverrides[agent.id] ?? ""}
            onSave={(value) => {
              const next = { ...agentSettings.executableOverrides }
              if (value) next[agent.id] = value
              else delete next[agent.id]
              updateAgents.mutate({ executableOverrides: next })
            }}
          />
        ))}
      </div>
      {defaultAgentError && (
        <WindowNotice
          role="alert"
          testId="settings-default-agent-error"
          message={defaultAgentError}
        />
      )}
      <RequestErrors
        requests={{ agentsQuery, apiKeysQuery }}
        testId="settings-agent-lookup-error"
      />
      <RequestErrors
        requests={{ updateGeneral, updateAgents, saveApiKey }}
        testId="settings-agents-error"
      />
      <SkillLinkField
        testId="settings-plan-research-skill"
        label="Plan research skill"
        description="Skill the Plan research button runs: its folder name in the project or user skills folders. Empty means not linked."
        setting="planResearchSkill"
        saved={settingsQuery.data?.editor?.planResearchSkill ?? ""}
      />
      <SkillLinkField
        testId="settings-auto-research-skill"
        label="Auto-research skill"
        description="Skill the Auto-research button starts an agent with: its folder name in the project or user skills folders. Empty means not linked."
        setting="autoResearchSkill"
        saved={settingsQuery.data?.editor?.autoResearchSkill ?? ""}
      />
    </SettingsSection>
  )
}

/** Switch that moves the key protecting saved API keys into the macOS Keychain. */
function SecretProtectionField() {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const protectionQuery = useQuery(trpc.server.secretProtection.queryOptions())
  const setProtection = useMutation(
    trpc.server.setSecretProtection.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.server.secretProtection.queryKey() }),
    }),
  )
  return (
    <>
      <ToggleField
        testId="settings-secret-protection"
        label="Protect saved keys with Keychain"
        description="Saved API keys are protected by a file only you can read. With Keychain on, macOS Keychain holds the key that protects them."
        checked={protectionQuery.data === "keychain"}
        disabled={protectionQuery.data === undefined || setProtection.isPending}
        onChange={(on) => setProtection.mutate({ mode: on ? "keychain" : "file" })}
      />
      <RequestErrors
        requests={{ setProtection, protectionQuery }}
        testId="settings-secret-protection-error"
        format={(message) => `${t("Could not change key protection")}: ${message}`}
      />
    </>
  )
}

/** Edit one argv entry per line so spaces can be used without quoting. */
function TerminalArgsField({ args, onSave }: { args: string[]; onSave: (args: string[]) => void }) {
  const t = useTranslate()
  const saved = args.join("\n")
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <label className="flex flex-col gap-1 px-4 py-3 text-sm">
      <span>{t("Default terminal arguments")}</span>
      <span className="text-muted-foreground text-xs">
        {t("Enter one argument per line, with no quotes around arguments that contain spaces.")}
      </span>
      <textarea
        data-testid="settings-default-terminal-args"
        rows={2}
        className="rounded-md border border-border bg-background px-2 py-1 font-mono text-sm"
        value={draft ?? saved}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft === null) return
          const terminalArgs = draft.split("\n").filter((arg) => arg.trim() !== "")
          if (terminalArgs.join("\n") !== saved) onSave(terminalArgs)
          setDraft(null)
        }}
      />
    </label>
  )
}

/** Per-provider launch choices; empty values leave the CLI's own defaults intact. */
function AgentLaunchDefaultsField({
  agent,
  configured,
  apiKeySaved,
  savingKey,
  onSave,
  onSaveKey,
}: {
  agent: { id: string; label: string; available: boolean }
  configured: {
    model?: string
    effort?: string
    authMethod?: AgentAuthMethod
    permissionMode?: string
    modelPermissions?: Record<string, string>
  } & ProviderFieldValues
  apiKeySaved: boolean
  savingKey: boolean
  onSave: (value: AgentSettings["launchDefaults"][string] & ProviderFieldValues) => void
  onSaveKey: (apiKey: string) => Promise<unknown>
}) {
  const t = useTranslate()
  const [model, setModel] = useState(configured.model ?? "")
  useEffect(() => setModel(configured.model ?? ""), [configured.model])
  const [apiKey, setApiKey] = useState("")
  const [keyOpen, setKeyOpen] = useState(false)
  const authMethod = configured.authMethod ?? "subscription"
  // OpenCode runs on a model provider: with "api-key" it takes a provider, key and model.
  const providerAgent = agent.id === "opencode"
  // Agents with "other-provider" use the same provider controls.
  const otherProvider = OTHER_PROVIDER_AGENT_IDS.includes(agent.id)
  const showProviderFields =
    (providerAgent && authMethod === "api-key") || authMethod === "other-provider"
  const showKeyInput = authMethod === "api-key" && !providerAgent && (!apiKeySaved || keyOpen)
  const effortLevels =
    isPiAgent(agent.id) && showProviderFields ? [] : (AGENT_EFFORT_LEVELS[agent.id] ?? [])
  return (
    <div>
      {isPiAgent(agent.id) ? (
        <SelectField
          testId={`settings-agent-auth-${agent.id}`}
          label={`${agent.label} ${t("sign-in")}`}
          description={
            authMethod === "other-provider"
              ? "New agents use another provider's model, with the provider, key and model below."
              : "New agents use the CLI's own login."
          }
          value={authMethod}
          options={[
            { value: "subscription", label: "CLI login" },
            { value: "other-provider", label: "Provider and key saved in PI Lab" },
          ]}
          onChange={(value) => onSave({ authMethod: value as AgentAuthMethod, model: "" })}
        />
      ) : providerAgent ? (
        <SelectField
          testId={`settings-agent-auth-${agent.id}`}
          label={`${agent.label} ${t("sign-in")}`}
          description={
            authMethod === "api-key"
              ? "New OpenCode agents use the provider, key and model below."
              : authMethod === "shell-key"
                ? "New OpenCode agents use the provider variables your login shell sets and OpenCode's own config; PI Lab stores nothing."
                : "New OpenCode agents use the providers you connected with opencode auth login."
          }
          value={authMethod}
          options={[
            { value: "api-key", label: "Provider and key saved in PI Lab" },
            { value: "subscription", label: "OpenCode's own login" },
            { value: "shell-key", label: "Use my shell's settings" },
          ]}
          // The model means a provider's model with "Provider" and provider/model
          // otherwise, so a change of choice clears it.
          onChange={(value) => onSave({ authMethod: value as AgentAuthMethod, model: "" })}
        />
      ) : (
        <SelectField
          testId={`settings-agent-auth-${agent.id}`}
          label={`${agent.label} ${t("sign-in")}`}
          description={
            authMethod === "api-key"
              ? apiKeySaved
                ? "New agents use the API key saved in PI Lab."
                : "Save an API key below; agents cannot start until one is saved."
              : authMethod === "shell-key"
                ? "New agents use the key and routing variables your login shell sets; PI Lab stores nothing."
                : authMethod === "other-provider"
                  ? "New agents use another provider's model, with the provider, key and model below."
                  : "New agents use the CLI's own login (your subscription)."
          }
          value={authMethod}
          options={[
            { value: "subscription", label: "Subscription" },
            { value: "api-key", label: "API key" },
            { value: "shell-key", label: "Use my shell's settings" },
            ...(otherProvider ? [{ value: "other-provider", label: "Other provider" }] : []),
          ]}
          // Other provider's model is the provider's, so a change to or from it clears the model.
          onChange={(value) =>
            onSave(
              value === "other-provider" || authMethod === "other-provider"
                ? { authMethod: value as AgentAuthMethod, model: "" }
                : { authMethod: value as AgentAuthMethod },
            )
          }
        />
      )}
      {showProviderFields ? (
        <ProviderFields
          agentId={agent.id}
          agentLabel={agent.label}
          configured={configured}
          compact={false}
          onSave={onSave}
        />
      ) : null}
      {agent.id === "gemini" && agent.available && <AgyHooks />}
      <ShellKeyWarning
        className="mx-4 my-2"
        testId={`settings-shell-key-warning-${agent.id}`}
        agentId={agent.id}
        agentLabel={agent.label}
      />
      {authMethod === "api-key" && apiKeySaved && !keyOpen && !providerAgent ? (
        <div className="flex justify-end px-4 pb-2">
          <button
            type="button"
            className="text-muted-foreground text-xs underline underline-offset-4"
            onClick={() => setKeyOpen(true)}
          >
            {t("API key saved · replace")}
          </button>
        </div>
      ) : null}
      {showKeyInput ? (
        <div className="flex items-center justify-end gap-2 px-4 pb-2">
          <input
            data-testid={`settings-agent-api-key-${agent.id}`}
            aria-label={`${agent.label} ${t("API key")}`}
            type="password"
            autoComplete="off"
            placeholder={t("API key")}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            className="w-64 rounded border border-border bg-background px-2 py-1.5 text-xs"
          />
          <Button
            type="button"
            size="sm"
            disabled={savingKey || apiKey.trim().length === 0}
            onClick={() =>
              void onSaveKey(apiKey).then(
                () => {
                  setApiKey("")
                  setKeyOpen(false)
                },
                () => undefined,
              )
            }
          >
            {t("Save")}
          </Button>
        </div>
      ) : null}
      {showProviderFields ? null : (
        <label className="flex items-center justify-between gap-4 px-4 py-3">
          <span className="text-sm">
            {agent.label} {t("model")}
          </span>
          <input
            data-testid={`settings-agent-model-${agent.id}`}
            aria-label={`${agent.label} ${t("model")}`}
            data-feature-help={
              providerAgent
                ? "The model new agents use, as provider/model. Leave empty to use OpenCode's default."
                : "The model new agents use. Leave empty to use the CLI default."
            }
            placeholder={t("CLI default")}
            value={model}
            onChange={(event) => setModel(event.target.value)}
            onBlur={() => onSave({ model: model.trim() })}
            className="w-64 rounded border border-border bg-background px-2 py-1.5 text-xs"
          />
        </label>
      )}
      <ApprovalChoices
        agentId={agent.id}
        mode={configured.permissionMode}
        modelPermissions={configured.modelPermissions}
        onModelChange={(model, permission) => onSave({ modelPermissions: { [model]: permission } })}
        setup={false}
        pending={savingKey}
        onChange={(permissionMode) => onSave({ permissionMode })}
      />
      {effortLevels.length > 0 ? (
        <SelectField
          testId={`settings-agent-effort-${agent.id}`}
          label={`${agent.label} ${t("effort")}`}
          description="Applies when opening a new agent. Available effort levels depend on the model and installed CLI."
          value={configured.effort ?? ""}
          options={[
            { value: "", label: "CLI default" },
            ...effortLevels.map((value) => ({ value, label: value })),
          ]}
          onChange={(effort) => onSave({ effort })}
        />
      ) : null}
    </div>
  )
}

function AgentExecutableField({
  agent,
  needsSignIn,
  onSignIn,
  onInstall,
  configured,
  onSave,
}: {
  agent: { id: string; label: string; available: boolean; executable: string }
  /** The CLI is installed but not signed in (its own login). */
  needsSignIn: boolean
  /** Runs the agent's own login in a terminal window. */
  onSignIn: () => void
  /** Runs the agent's official install command in a terminal window. */
  onInstall: () => void
  configured: string
  onSave: (value: string) => void
}) {
  const t = useTranslate()
  const [value, setValue] = useState(configured)
  const catalog = getAgent(agent.id)
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <span className="min-w-0">
        <span className="block text-sm">
          {agent.label} {t("executable")}
        </span>
        <span className="block truncate text-muted-foreground text-xs">
          {agent.available
            ? `${t("Detected:")} ${agent.executable}`
            : `${t("Not found:")} ${agent.executable}`}
        </span>
        {agent.available && needsSignIn ? (
          <span className="mt-1 flex items-center gap-2 text-xs">
            <span className="text-amber-600 dark:text-amber-400">{t("Sign in needed")}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={`settings-agent-sign-in-${agent.id}`}
              onClick={onSignIn}
            >
              {t("Sign in")}
            </Button>
          </span>
        ) : null}
        {!agent.available && catalog?.installCommands ? (
          <span
            data-testid={`settings-agent-install-${agent.id}`}
            className="mt-1 block text-muted-foreground text-xs"
          >
            {catalog.about ? <span className="block">{t(catalog.about)}</span> : null}
            {t("Official install commands (Install runs the first):")}
            {catalog.installCommands.map((command) => (
              <code key={command} className="block select-text break-all font-mono" dir="ltr">
                {command}
              </code>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-1"
              data-testid={`settings-agent-install-run-${agent.id}`}
              onClick={onInstall}
            >
              {t("Install")}
            </Button>
          </span>
        ) : null}
      </span>
      <input
        data-testid={`settings-agent-executable-${agent.id}`}
        aria-label={`${agent.label} ${t("executable path")}`}
        data-feature-help={
          agent.available
            ? `${t("Detected:")} ${agent.executable}`
            : `${t("Not found:")} ${agent.executable}`
        }
        value={value}
        placeholder={catalog?.command ?? ""}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => onSave(value.trim())}
        className="w-64 shrink-0 rounded border border-border bg-background px-2 py-1.5 text-xs"
      />
    </div>
  )
}

const NOTIFICATION_EVENTS: ReadonlyArray<{
  key: Exclude<keyof NotificationSettings, "muted">
  label: string
  description: string
}> = [
  {
    key: "agentInput",
    label: "Agent needs input",
    description: "When an interactive agent is waiting for a permission, answer, or next turn.",
  },
  {
    key: "agentTurnCompletion",
    label: "Agent finished its turn",
    description: "When a submitted interactive agent turn returns to its normal input prompt.",
  },
  {
    key: "terminalCompletion",
    label: "Terminal command finished",
    description: "When a command submitted in a project terminal returns to its shell prompt.",
  },
  {
    key: "workflowStart",
    label: "Routine started",
    description: "When a routine begins running.",
  },
  {
    key: "workflowCompletion",
    label: "Routine completed",
    description: "When a routine finishes successfully.",
  },
  {
    key: "workflowFailure",
    label: "Routine failed",
    description: "When a routine cannot start or finishes unsuccessfully.",
  },
]

/** Native banner and custom-sound preferences, persisted together in the DB. */
export function NotificationsSection() {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const settingsQuery = useQuery(trpc.settings.get.queryOptions())
  const notifications: NotificationSettings =
    settingsQuery.data?.notifications ?? DEFAULT_NOTIFICATION_SETTINGS
  const [previewError, setPreviewError] = useState("")
  const [previewMessage, setPreviewMessage] = useState("")
  const update = useMutation(
    trpc.settings.updateNotifications.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
    }),
  )

  const patchEvent = (
    key: Exclude<keyof NotificationSettings, "muted">,
    patch: Partial<NotificationEventSettings>,
  ) => update.mutate({ [key]: patch })

  const preview = async (label: string, sound: NotificationSoundId) => {
    setPreviewError("")
    setPreviewMessage(`${t("Playing")} ${t(label)} ${t("preview…")}`)
    const result = await playNotificationSound(sound, { suppressed: false })
    if (result.status === "failed") {
      console.error("Notification sound preview failed", result.error)
      setPreviewMessage("")
      setPreviewError(`${t("Could not play")} ${t(label)}: ${result.error.message}`)
      return
    }
    setPreviewMessage(
      result.status === "silent"
        ? `${t(label)} ${t("is set to Silent.")}`
        : `${t("Played")} ${t(label)} ${t("preview.")}`,
    )
  }

  return (
    <SettingsSection
      testId="settings-section-notifications"
      title="Notifications"
      description="Choose which agent and routine events notify you while PI Lab is unfocused."
    >
      <ToggleField
        testId="settings-notifications-muted"
        label="Mute all notifications"
        description="Suppress native banners and sounds without changing the event choices below."
        checked={notifications.muted}
        onChange={(muted) => update.mutate({ muted })}
      />
      {NOTIFICATION_EVENTS.map((event) => {
        const value = notifications[event.key]
        return (
          <div
            key={event.key}
            data-testid={`settings-notification-${event.key}`}
            className="flex items-center justify-between gap-4 px-4 py-3"
          >
            <div className="flex min-w-0 flex-col">
              <span className="text-foreground text-sm">{t(event.label)}</span>
              <span className="text-muted-foreground text-xs">{t(event.description)}</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={value.enabled}
                aria-label={`${t(event.label)} ${t("notifications")}`}
                data-feature-help={
                  value.enabled ? t("On. Click to turn off.") : t("Off. Click to turn on.")
                }
                data-testid={`settings-notification-${event.key}-enabled`}
                onClick={() => patchEvent(event.key, { enabled: !value.enabled })}
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                  value.enabled ? "bg-primary" : "bg-muted"
                }`}
              >
                <span
                  className={`inline-block size-4 transform rounded-full bg-background shadow transition-transform ${
                    value.enabled ? "translate-x-4" : "translate-x-0.5"
                  }`}
                />
              </button>
              <select
                aria-label={`${t(event.label)} ${t("sound")}`}
                data-feature-help={t("The sound played with this notification.")}
                data-testid={`settings-notification-${event.key}-sound`}
                value={value.sound}
                onChange={(change) =>
                  patchEvent(event.key, { sound: change.target.value as NotificationSoundId })
                }
                className="rounded-md border border-border bg-background px-2 py-1 text-foreground text-sm outline-none"
              >
                {NOTIFICATION_SOUND_OPTIONS.map((sound) => (
                  <option key={sound.id} value={sound.id}>
                    {t(sound.label)}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`${t("Preview")} ${t(event.label)} ${t("sound")}`}
                data-feature-help={t("Play the chosen sound once.")}
                data-testid={`settings-notification-${event.key}-preview`}
                onClick={() => void preview(event.label, value.sound)}
              >
                {t("Preview")}
              </Button>
            </div>
          </div>
        )
      })}
      <RequestErrors requests={{ update }} testId="settings-notifications-error" />
      {previewError && (
        <WindowNotice role="alert" testId="notification-preview-error" message={previewError} />
      )}
      <p
        data-testid="notification-preview-status"
        aria-live="polite"
        className="min-h-8 px-4 py-2 text-muted-foreground text-xs"
      >
        {previewMessage}
      </p>
      <RecentNotifications />
    </SettingsSection>
  )
}

/** Recent information notifications kept by the server, newest first. */
function RecentNotifications() {
  const t = useTranslate()
  const trpc = useTRPC()
  const historyQuery = useQuery({
    ...trpc.server.notificationHistory.queryOptions(),
    refetchOnMount: "always",
  })
  const events = historyQuery.data ?? []
  return (
    <div data-testid="settings-recent-notifications" className="flex flex-col gap-2 px-4 py-3">
      <span className="text-foreground text-sm">{t("Recent notifications")}</span>
      {historyQuery.error ? (
        <WindowNotice
          role="alert"
          testId="settings-recent-notifications-error"
          message={historyQuery.error.message}
        />
      ) : events.length === 0 && historyQuery.data ? (
        <p
          data-testid="settings-recent-notifications-empty"
          className="text-muted-foreground text-xs"
        >
          {t("No notifications yet")}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {events.map((event) => (
            <li
              key={event.id}
              data-testid="settings-recent-notification"
              className="flex items-start justify-between gap-4"
            >
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-foreground text-sm">{event.request.title}</span>
                <span className="truncate text-muted-foreground text-xs">{event.request.body}</span>
              </div>
              <time
                dateTime={new Date(event.at).toISOString()}
                className="shrink-0 text-muted-foreground text-xs"
              >
                {new Date(event.at).toLocaleString()}
              </time>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Persisted sleep-prevention mode and blocker scope, applied immediately by main. */
export function CaffeineSection() {
  const t = useTranslate()
  const { status, setMode, setScope } = useCaffeine()

  return (
    <SettingsSection
      testId="settings-section-caffeine"
      title="Caffeine"
      description="Prevent the computer from sleeping."
    >
      <SelectField
        testId="settings-caffeine-mode"
        label="Mode"
        description="Off never blocks sleep, On always blocks it, and Auto follows tracked work."
        value={status.mode}
        options={[
          { value: "off", label: "Off" },
          { value: "on", label: "On" },
          { value: "auto", label: "Auto" },
        ]}
        onChange={(mode) => setMode(mode as CaffeineMode)}
      />
      <SelectField
        testId="settings-caffeine-scope"
        label="Blocker scope"
        description="Keep the system running, or keep both the system and display awake."
        value={status.scope}
        options={[
          { value: "system-only", label: "System only" },
          { value: "system-plus-display", label: "System and display" },
        ]}
        onChange={(scope) => setScope(scope as CaffeineScope)}
      />
      <p
        data-testid="settings-caffeine-status"
        data-held={status.held}
        aria-live="polite"
        className="px-4 py-3 text-muted-foreground text-xs"
      >
        {t("Power blocker")} {status.held ? t("active") : t("idle")}.
      </p>
    </SettingsSection>
  )
}

/** Library — choose the source (Zotero local/cloud, or a folder of PDFs) + connect. */
export function LibrarySection() {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const status = useQuery(trpc.science.library.getStatus.queryOptions())
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.science.library.getStatus.queryKey() })
    void queryClient.invalidateQueries({
      queryKey: trpc.science.library.listCollections.queryKey(),
    })
    void queryClient.invalidateQueries({ queryKey: trpc.science.library.listItems.queryKey() })
    void queryClient.invalidateQueries({ queryKey: trpc.science.library.getCollection.queryKey() })
  }
  const connect = useMutation(
    trpc.science.library.connect.mutationOptions({ onSuccess: () => invalidate() }),
  )
  const disconnect = useMutation(
    trpc.science.library.disconnect.mutationOptions({ onSuccess: () => invalidate() }),
  )

  const data = status.data
  const connected = data?.connected ?? false
  const sourceLabel =
    data?.kind === "folder"
      ? t("Local folder")
      : data?.mode === "local"
        ? t("Zotero — Local desktop API")
        : t("Zotero — Cloud Web API")
  const detail =
    data?.kind === "folder"
      ? `${data.folderPath} · ${t("read-only")}`
      : `${data?.libraryType === "group" ? t("Group") : t("User")} ${t("library")} ${data?.libraryId} · ${
          data?.canWrite ? t("file attachment enabled") : t("read-only")
        }`

  return (
    <SettingsSection
      testId="settings-section-library"
      title="Library"
      description="Browse a library in the Library tab — Zotero (local or cloud), or a folder of PDFs."
    >
      <RequestErrors requests={{ disconnect, status }} testId="settings-library-error" />
      {connected ? (
        <div className="flex flex-col gap-3 px-4 py-3">
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 flex-col">
              <span className="text-foreground text-sm">
                {t("Connected")} — {sourceLabel}
              </span>
              <span className="cursor-text select-text truncate text-muted-foreground text-xs">
                {detail}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="settings-library-disconnect"
              data-feature-label={t("Disconnect library")}
              data-feature-help={t(
                "Disconnect this library source so you can select a different Zotero library or PDF folder.",
              )}
              className="shrink-0 text-muted-foreground"
              disabled={disconnect.isPending}
              onClick={() => disconnect.mutate()}
            >
              {t("Disconnect")}
            </Button>
          </div>
          <p className="text-muted-foreground/70 text-xs">
            {t("To switch source, disconnect and choose again.")}
          </p>
        </div>
      ) : (
        <div className="px-4 py-4">
          <LibrarySourceChooser
            onConnect={(values) => connect.mutate(values)}
            isPending={connect.isPending}
            error={connect.error?.message ?? null}
          />
        </div>
      )}
    </SettingsSection>
  )
}

/** Project view — layout toggles for the project workspace. */
export function ProjectViewSection() {
  const t = useTranslate()
  const trpc = useTRPC()
  const projectsQuery = useQuery(trpc.projects.list.queryOptions())
  const projects = projectsQuery.data ?? []
  const [selectedProjectId, setSelectedProjectId] = useState("")
  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? projects[0]
  const [showCodeChanges, setShowCodeChanges] = useShowCodeChanges()
  const [showSkillsPanel, setShowSkillsPanel] = useShowSkillsPanel()
  const [defaultTabs, setDefaultTabs] = useProjectTabDefaults()
  const [showFilesPanel, setShowFilesPanel] = useShowFilesPanel()
  return (
    <SettingsSection
      testId="settings-section-project-view"
      title="Project view"
      description="What shows in the project workspace."
    >
      <fieldset>
        <legend className="px-4 pt-3 text-sm">{t("Default right panel tabs")}</legend>
        {Object.entries(PROJECT_PANEL_LABELS).map(([id, label]) => (
          <ToggleField
            key={id}
            testId={`settings-tab-${id}`}
            label={label}
            checked={defaultTabs.includes(id)}
            disabled={
              defaultTabs.includes(id) && !defaultTabs.some((tab) => tab !== id && tab !== "files")
            }
            onChange={(checked) =>
              setDefaultTabs(
                checked ? [...defaultTabs, id] : defaultTabs.filter((tab) => tab !== id),
              )
            }
          />
        ))}
      </fieldset>
      <ToggleField
        testId="settings-show-code-changes"
        label='Show "Code diffs" panel'
        description="Reveal the git working-tree diff in the right sidebar (off by default)."
        checked={showCodeChanges}
        onChange={setShowCodeChanges}
      />
      <ToggleField
        testId="settings-show-skills"
        label='Show "Skills" panel'
        description="Reveal project-local and global skills in the right sidebar (off by default)."
        checked={showSkillsPanel}
        onChange={setShowSkillsPanel}
      />
      <ToggleField
        testId="settings-show-files-panel"
        label="Show Files panel"
        description="Show the file tree as a left column in projects that have not set it themselves (off by default)."
        checked={showFilesPanel}
        onChange={setShowFilesPanel}
      />
      <div className="flex flex-col gap-3 px-4 py-3">
        <label htmlFor="settings-main-project" className="text-sm">
          {t("Project files")}
        </label>
        <select
          id="settings-main-project"
          data-testid="settings-main-project"
          aria-label={t("Project")}
          value={selectedProject?.id ?? ""}
          onChange={(event) => setSelectedProjectId(event.target.value)}
          className="rounded border border-border bg-background px-2 py-1 text-sm"
        >
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
        {selectedProject ? (
          <ProjectMarkdownChoice
            key={selectedProject.id}
            projectId={selectedProject.id}
            kind="main"
            currentPath={selectedProject.mainRelPath}
          />
        ) : (
          <p className="text-muted-foreground text-xs">
            {t("Add a project to choose its main readme.")}
          </p>
        )}
      </div>
    </SettingsSection>
  )
}

/**
 * Sections — enable or hide the optional app sections. Cluster and Analysis are
 * live surfaces: their toggle gates the sidebar nav row and guards the route.
 * Experiments and Research Heartbeat have no surface yet, so their rows are shown
 * as not-yet-available (a disabled toggle with a "when available" hint) rather
 * than pretending to hide something that doesn't exist.
 */
export function SectionsSection() {
  const [showCluster, setShowCluster] = useShowClusterSection()
  const [showLab, setShowLab] = useShowLabSection()
  const [memory, setMemory] = useLabMemory()
  const [showAnalysis, setShowAnalysis] = useShowAnalysisSection()
  const [showEditor, setShowEditor] = useShowEditorSection()
  const [shownNavEntries, setShownNavEntry] = useShownNavEntries()
  const [showExperiments] = useShowExperimentsSection()
  const [showResearchHeartbeat] = useShowResearchHeartbeatSection()
  return (
    <SettingsSection
      testId="settings-section-sections"
      title="Sections"
      description="Show or hide the optional app sections in the sidebar."
    >
      <ToggleField
        testId="settings-show-lab-section"
        label="Lab manager"
        description="Set up an orchestrator for each project. Hiding Lab manager leaves running agents open."
        checked={showLab}
        onChange={setShowLab}
      />
      {showLab && (
        <ToggleField
          testId="settings-lab-memory"
          label="Include project memory"
          description="Send saved decisions for the selected project when starting its orchestrator. Turning this off keeps the notes on this device."
          checked={memory}
          onChange={setMemory}
        />
      )}
      <ToggleField
        testId="settings-show-cluster-section"
        label="Cluster"
        description="Show the Cluster section for monitoring compute machines."
        checked={showCluster}
        onChange={setShowCluster}
      />
      <ToggleField
        testId="settings-show-analysis-section"
        label="Analysis"
        description="Show the Analysis section for browsing and previewing data files."
        checked={showAnalysis}
        onChange={setShowAnalysis}
      />
      <ToggleField
        testId="settings-show-editor-section"
        label="Editor"
        description="Always show the Editor section for files outside your projects. When off, it shows only while such a file is open."
        checked={showEditor}
        onChange={setShowEditor}
      />
      <ToggleField
        testId="settings-show-notes-section"
        label="Notes"
        description="Show or hide the optional app sections in the sidebar."
        checked={shownNavEntries.has("notes")}
        onChange={(next) => setShownNavEntry("notes", next)}
      />
      <ToggleField
        testId="settings-show-experiments-section"
        label="Experiments"
        description="Available in a future release — this section isn't built yet."
        checked={showExperiments}
        onChange={() => undefined}
        disabled
      />
      <ToggleField
        testId="settings-show-research-heartbeat-section"
        label="Research Heartbeat"
        description="Available in a future release — this section isn't built yet."
        checked={showResearchHeartbeat}
        onChange={() => undefined}
        disabled
      />
    </SettingsSection>
  )
}

/** The Settings > Dashboard rows, in card order. */
const PROJECT_CARD_BUTTON_ROWS: { id: ProjectCardButton; label: string }[] = [
  { id: "tasks", label: "Tasks" },
  { id: "analysis", label: "Analysis" },
  { id: "latex", label: "LaTeX Editor" },
  { id: "auto-research", label: "Auto-research" },
]

/**
 * Dashboard — which action buttons every Projects Dashboard card shows. A
 * hidden button's action moves to the card's right-click menu. The switches
 * never add a button a card would not offer (for example Analysis while the
 * Analysis section is hidden).
 */
export function DashboardSection() {
  const t = useTranslate()
  const [shown, setShown, error] = useProjectCardButtons()
  const [showTimeline, setShowTimeline] = useShowProjectCardTimeline()
  return (
    <SettingsSection
      testId="settings-section-dashboard"
      title="Project card buttons"
      description="Choose the buttons shown on every project card in the Projects Dashboard. A hidden button's action stays in the card's right-click menu."
    >
      {PROJECT_CARD_BUTTON_ROWS.map((row) => (
        <ToggleField
          key={row.id}
          testId={`settings-card-button-${row.id}`}
          label={row.label}
          checked={shown.has(row.id)}
          onChange={(next) => setShown(row.id, next)}
        />
      ))}
      <ToggleField
        testId="settings-project-card-timeline"
        label="Show project timeline"
        checked={showTimeline}
        onChange={setShowTimeline}
      />
      {error ? (
        <WindowNotice
          role="alert"
          testId="settings-card-buttons-error"
          message={`${t("Could not save the card buttons:")} ${error}`}
        />
      ) : null}
    </SettingsSection>
  )
}

/** Choose which information appears when pointing at or focusing a project. */
export function ProjectHoverSettingsSection() {
  const [showSummary, setShowSummary] = useShowProjectHoverSummary()
  const [showAttention, setShowAttention] = useShowProjectHoverAttention()
  return (
    <SettingsSection title="Project hover summary">
      <ToggleField
        testId="settings-project-hover-summary"
        label="Project summary on hover"
        checked={showSummary}
        onChange={setShowSummary}
      />
      <ToggleField
        testId="settings-project-hover-attention"
        label="Waiting agents on project hover"
        checked={showAttention}
        onChange={setShowAttention}
      />
    </SettingsSection>
  )
}

/**
 * Remote experiments — configure the "Fetch remote experiments" button. Only the
 * extra instructions text is user-editable; the scaffolded skill name/path stays
 * fixed server-side. The instructions are appended to the agent's prompt at launch.
 * (Named "Remote experiments" to disambiguate from the disabled "Experiments"
 * section row in the Sections settings.)
 */
export function ExperimentsSection() {
  const [instructions, setInstructions] = useFetchExperimentsInstructions()
  const [runsSource, setRunsSource] = useExperimentRunsSource()
  const [runsFile, setRunsFile] = useExperimentRunsFile()
  const [resultsFolder, setResultsFolder] = useDefaultResultsFolder()
  const [flatList, setFlatList] = useAnalysisFlatList()
  const [chartColors, setChartColors] = useAnalysisChartColors()
  return (
    <SettingsSection
      testId="settings-section-experiments"
      title="Remote experiments"
      description="Configure the “Fetch remote experiments” button."
    >
      <TextAreaField
        testId="settings-fetch-experiments-instructions"
        label="Fetch instructions"
        description="Extra instructions appended to the agent prompt when fetching remote experiments. The fetch-experiments skill is scaffolded on first use and editable in the project."
        value={instructions}
        placeholder="e.g. Only pull the latest run's metrics into results/."
        onChange={setInstructions}
      />
      <SelectField
        testId="settings-experiment-runs-source"
        label="Experiment runs source"
        description="Where the Project status card reads experiment runs from."
        value={runsSource}
        options={[{ value: "experiments-md", label: "EXPERIMENTS.md file" }]}
        onChange={(next) => {
          if (next === "experiments-md") setRunsSource(next)
        }}
      />
      <TextField
        testId="settings-experiment-runs-file"
        label="Experiments file"
        description="Path relative to each project. Its table's status column gives the running, finished and failed counts."
        value={runsFile}
        placeholder="EXPERIMENTS.md"
        onChange={setRunsFile}
      />
      <TextField
        testId="settings-results-folder"
        label="Results folder"
        description="Folder relative to each project that Analysis lists. Its folders are grouped by the experiments folder structure below. A project can choose its own folder in Analysis."
        value={resultsFolder}
        placeholder="results"
        onChange={setResultsFolder}
      />
      <div className="flex items-start justify-between gap-4 px-4 py-3">
        <FieldLabel
          label="Experiments folder structure"
          description="How Analysis groups the results folder into experiments and runs, for every project. A project can choose its own in Analysis, under its results folder."
        />
        <div className="w-56 shrink-0">
          <ExperimentsStructureSelect projectId={null} testId="settings-experiments-structure" />
        </div>
      </div>
      <SelectField
        testId="settings-analysis-chart-colors"
        label="Chart colors"
        description="The color map of Analysis charts. A table's Chart settings can choose another for that file name."
        value={chartColors}
        options={PALETTES.map((palette) => ({ value: palette.id, label: palette.label }))}
        onChange={setChartColors}
      />
      <ToggleField
        testId="settings-analysis-flat-list"
        label="Hide folders"
        description="Analysis lists the files directly, each with its path, without folders."
        checked={flatList}
        onChange={setFlatList}
      />
    </SettingsSection>
  )
}

/** Optional previews have independent switches. */
export function ExperimentalSection() {
  const t = useTranslate()
  const trpc = useTRPC()
  const projectsQuery = useQuery(trpc.projects.list.queryOptions())
  const projects = projectsQuery.data ?? []
  const [selectedProjectId, setSelectedProjectId] = useState("")
  const [planningProjectId, setPlanningProjectId] = useState<string | null>(null)
  const planningProject = useQuery({
    ...trpc.projects.get.queryOptions({ id: planningProjectId ?? "" }),
    enabled: planningProjectId !== null,
  })
  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? projects[0]
  const [wrapper, setWrapper] = useTerminalChat()
  const [switchChat, setSwitchChat] = useSwitchChat()

  const [tracker, setTracker] = useExperimentTracker()
  const [experimentalV2, setExperimentalV2] = useExperimentalV2()
  const [linkTaskAgent, setLinkTaskAgent] = useLinkTaskAgent()
  const [planProjectEnabled, setPlanProjectEnabled] = useExperimentalPlanProject()
  return (
    <SettingsSection
      testId="settings-section-experimental"
      title="Experimental"
      description="Preview features that aren't final — they may change or break."
    >
      <ToggleField
        testId="settings-terminal-chat"
        label="Chat view for terminal sessions"
        description="Show the transcript and send messages while the terminal keeps running."
        checked={wrapper}
        onChange={setWrapper}
      />
      <ToggleField
        testId="settings-switch-chat"
        label="Switch between Terminal and Chat"
        description="Stop an idle agent and resume the same conversation in the other mode."
        checked={switchChat}
        onChange={setSwitchChat}
      />
      <ToggleField
        testId="settings-experimental-v2"
        label="Experimental v2 features"
        description="Enable upcoming v2 surfaces (integrations, teams) as they become available."
        checked={experimentalV2}
        onChange={setExperimentalV2}
      />
      <ToggleField
        testId="settings-link-task-agent"
        label="Link to running agent"
        description="Allow linking a task to an agent already running in its project."
        checked={linkTaskAgent}
        onChange={setLinkTaskAgent}
      />
      <ToggleField
        testId="settings-experimental-plan-project"
        label="Plan project"
        description="Enable the project planning wizard."
        checked={planProjectEnabled}
        onChange={setPlanProjectEnabled}
      />
      {planProjectEnabled ? (
        <div className="flex flex-col gap-3 px-4 py-3">
          {selectedProject ? (
            <>
              <label htmlFor="settings-plan-project" className="text-sm">
                {t("Project")}
              </label>
              <select
                id="settings-plan-project"
                data-testid="settings-plan-project"
                aria-label={t("Project")}
                value={selectedProject.id}
                onChange={(event) => setSelectedProjectId(event.target.value)}
                className="rounded border border-border bg-background px-2 py-1 text-sm"
              >
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="outline"
                onClick={() => setPlanningProjectId(selectedProject.id)}
              >
                {t("Plan this project")}
              </Button>
              {planningProjectId === selectedProject.id && planningProject.data ? (
                <ProjectSetupWizard
                  project={planningProject.data}
                  optional={false}
                  onDone={() => setPlanningProjectId(null)}
                />
              ) : null}
            </>
          ) : (
            <p className="text-muted-foreground text-xs">{t("Add a project to plan it.")}</p>
          )}
        </div>
      ) : null}
      <ToggleField
        testId="settings-experiment-tracker"
        label="Experiment tracker"
        description="Show an Experiment tracker button in Analysis. Start exp-tracking locally with exptrack serve before opening its dashboard."
        checked={tracker}
        onChange={setTracker}
      />
    </SettingsSection>
  )
}

/** Shortcuts — rebind the app-global shortcuts; editor keys shown for reference. */
export function ShortcutsSection() {
  const t = useTranslate()
  const { bindingFor, setBinding, resetBinding } = useShortcutBindings()
  const [newSessionKind, setNewSessionKind] = useNewSessionKind()
  const [recording, setRecording] = useState<string | null>(null)
  const [conflict, setConflict] = useState<{
    binding: string
    existingLabel: string
    targetLabel: string
  } | null>(null)

  useLayoutEffect(() => {
    if (!recording) return
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const binding = bindingFromEvent(event)
      if (binding) {
        const existing = findShortcutConflict(recording, binding, bindingFor)
        if (existing) {
          const target = SHORTCUTS.find((shortcut) => shortcut.id === recording)
          setConflict({
            binding,
            existingLabel: existing.label,
            targetLabel: target?.label ?? "this action",
          })
          return
        }
        setConflict(null)
        setBinding(recording, binding)
        setRecording(null)
      }
    }
    window.addEventListener("keydown", onKeyDown, { capture: true })
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true })
  }, [bindingFor, recording, setBinding])

  const toggleRecording = (shortcutId: string): void => {
    setConflict(null)
    setRecording((current) => (current === shortcutId ? null : shortcutId))
  }

  const resetShortcut = (shortcutId: string): void => {
    const target = SHORTCUTS.find((shortcut) => shortcut.id === shortcutId)
    if (!target) return
    const existing = findShortcutConflict(shortcutId, target.defaultBinding, bindingFor)
    if (existing) {
      setConflict({
        binding: target.defaultBinding,
        existingLabel: existing.label,
        targetLabel: target.label,
      })
      setRecording(shortcutId)
      return
    }
    setConflict(null)
    if (recording === shortcutId) setRecording(null)
    resetBinding(shortcutId)
  }

  return (
    <SettingsSection
      testId="settings-section-shortcuts"
      title="Shortcuts"
      description="App-global shortcuts can be rebound; editor keys are shown for reference."
    >
      {conflict ? (
        <p
          role="alert"
          data-testid="shortcut-conflict"
          className="cursor-text select-text bg-destructive/10 px-4 py-3 text-destructive text-xs"
        >
          {formatBinding(conflict.binding)} {t("cannot be used for")} {t(conflict.targetLabel)}{" "}
          {t("because it is already assigned to")} {t(conflict.existingLabel)}.{" "}
          {t("Choose another shortcut or cancel.")}
        </p>
      ) : null}
      {SHORTCUTS.map((shortcut) => (
        <div key={shortcut.id} className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="flex min-w-0 flex-col">
            <span className="text-foreground text-sm">{t(shortcut.label)}</span>
            <span className="text-muted-foreground text-xs">{t(shortcut.description)}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <kbd
              data-testid={`shortcut-${shortcut.id}`}
              data-shortcut-recording={recording === shortcut.id}
              className="min-w-12 rounded-md border border-border bg-muted px-2 py-1 text-center font-mono text-foreground text-xs"
            >
              {recording === shortcut.id
                ? t("Press keys…")
                : formatBinding(bindingFor(shortcut.id))}
            </kbd>
            {shortcut.editable ? (
              <>
                <button
                  type="button"
                  data-testid={`shortcut-${shortcut.id}-rebind`}
                  data-feature-help={t("Record a new key combination for this app shortcut")}
                  onClick={() => toggleRecording(shortcut.id)}
                  className="rounded-md border border-border px-2 py-1 text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground"
                >
                  {recording === shortcut.id ? t("Cancel") : t("Rebind")}
                </button>
                <button
                  type="button"
                  data-testid={`shortcut-${shortcut.id}-reset`}
                  data-feature-help={t("Restore this shortcut's default key combination")}
                  onClick={() => resetShortcut(shortcut.id)}
                  className="rounded-md px-2 py-1 text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground"
                >
                  {t("Reset")}
                </button>
              </>
            ) : (
              <span className="text-muted-foreground/70 text-xs">{t("reference")}</span>
            )}
          </div>
        </div>
      ))}
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <label htmlFor="settings-new-session-kind" className="text-foreground text-sm">
            {t("New session opens")}
          </label>
          <span className="text-muted-foreground text-xs">
            {t("What the New session shortcut opens")}
          </span>
        </div>
        <select
          id="settings-new-session-kind"
          data-testid="settings-new-session-kind"
          value={newSessionKind}
          onChange={(event) => setNewSessionKind(event.target.value as NewSessionKind)}
          className="rounded-md border border-border bg-background px-2 py-1 text-foreground text-sm outline-none"
        >
          <option value="chat-agent" disabled>
            {t("Chat agent (not available yet)")}
          </option>
          <option value="terminal-agent">{t("Terminal agent")}</option>
          <option value="terminal">{t("Terminal")}</option>
        </select>
      </div>
    </SettingsSection>
  )
}

/** Terminal: how local echo shows typed characters before the program echoes them. */
export function TerminalSection() {
  const t = useTranslate()
  const [localEcho, setLocalEcho] = useLocalEcho()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const settingsQuery = useQuery(trpc.settings.get.queryOptions())
  const editor = settingsQuery.data?.editor
  const chatPrompts = editor?.chatPromptStyle ?? "cards"
  const updateEditor = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
    }),
  )
  return (
    <SettingsSection
      testId="settings-section-terminal"
      title="Terminal"
      description="Typing in terminals."
    >
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <label htmlFor="settings-local-echo" className="text-foreground text-sm">
            {t("Local echo")}
          </label>
          <span className="text-muted-foreground text-xs">
            {t(
              "Show typed characters before the program echoes them. Adaptive shows them only when the connection is slow (round trip over 30 ms) and underlines them over 80 ms.",
            )}
          </span>
        </div>
        <select
          id="settings-local-echo"
          data-testid="settings-local-echo"
          value={localEcho}
          onChange={(event) => setLocalEcho(event.target.value as LocalEchoPreference)}
          className="rounded-md border border-border bg-background px-2 py-1 text-foreground text-sm outline-none"
        >
          <option value="adaptive">{t("Adaptive")}</option>
          <option value="always">{t("Always")}</option>
          <option value="off">{t("Off")}</option>
        </select>
      </div>
      <RequiresCapability capability="structured-chat">
        <ChatMode />
      </RequiresCapability>
      <RequestErrors requests={{ updateEditor }} testId="settings-chat-prompts-error" />
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <label htmlFor="settings-chat-prompts" className="text-foreground text-sm">
            {t("Prompts in the chat view")}
          </label>
          <span className="text-muted-foreground text-xs">
            {t(
              "Where an agent's permission requests, questions and plans show when its session is shown as a chat.",
            )}
          </span>
        </div>
        <select
          id="settings-chat-prompts"
          data-testid="settings-chat-prompts"
          value={chatPrompts}
          onChange={(event) =>
            updateEditor.mutate({ chatPromptStyle: event.target.value as ChatPromptStyle })
          }
          className="rounded-md border border-border bg-background px-2 py-1 text-foreground text-sm outline-none"
        >
          <option value="cards">{t("Cards in the chat")}</option>
          <option value="bar">{t("Bar above the input box")}</option>
        </select>
      </div>
    </SettingsSection>
  )
}
