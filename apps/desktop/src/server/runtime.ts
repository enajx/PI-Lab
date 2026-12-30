import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, relative, sep } from "node:path"
import {
  agentCredentials,
  agentSessions,
  getAgentSettingsOrDefaults,
  getSettingsOrDefaults,
  projects,
  resolveChatDbPath,
  runChatMigrations,
  serviceCredentials,
  worktrees,
} from "@pi-lab/local-db"
import { eq, ne } from "drizzle-orm"
import {
  type ActivityMonitorPort,
  ActivityRegistry,
  createActivityMonitor,
  systemActivityClock,
  systemActivityScheduler,
} from "../main/activity"
import { isStructuredSession } from "../main/activity/monitor"
import { ActivityStatusFeed } from "../main/activity/statusFeed"
import { readBootId } from "../main/agents/bootId"
import { classifyMissingAgent, recordUserStop } from "../main/agents/conversations"
import { agentLaunchLifecycle } from "../main/agents/launchLifecycle"
import { SHUTDOWN_EXIT_WINDOW_MS, ShutdownWatch } from "../main/agents/shutdownWatch"
import { hasRunningProjectAutomation, restoreAutomationProcess } from "../main/automations/dispatch"
import { ManagedProcesses } from "../main/automations/managedProcesses"
import { AutomationScheduler } from "../main/automations/scheduler"
import { fireRoutine, missedTimes, pollTriggers } from "../main/automations/triggers"
import { ExperimentMonitor } from "../main/background/experimentMonitor"
import { projectLastActivity } from "../main/background/projectActivity"
import { trayProjectSnapshot } from "../main/background/projectSnapshot"
import { CaffeineController } from "../main/caffeine"
import { agyHomeDir } from "../main/chat/agyHooks"
import { ChatRecorder } from "../main/chat/chatRecorder"
import { ChatService } from "../main/chat/chatService"
import { opencodeDatabasePath } from "../main/chat/opencodeTranscript"
import { StructuredChats } from "../main/chat/structured/service"
import { getDb, initDatabase } from "../main/db/db"
import { resolveBundledChatMigrationsDir } from "../main/db/migrationsDir"
import { DICTATION_MODELS, type DictationModel, withTestPins } from "../main/dictation/catalog"
import { resolveWhisperServer, WhisperServerEngine } from "../main/dictation/engine"
import type { MicrophonePort } from "../main/dictation/service"
import { DictationService } from "../main/dictation/service"
import { stopRunningRenders } from "../main/documents/render"
import { loadNativeLanguage } from "../main/i18n/nativeLanguage"
import { tectonicCacheDir } from "../main/latex/runtime"
import { NotebookServers } from "../main/notebooks/notebookServers"
import { createNotificationBrokers } from "../main/notifications"
import { livePythonProbe, liveQuickPythonRuntimeResolver } from "../main/python"
import { liveStandalonePythonDiscoverer } from "../main/python/standaloneInterpreters"
import { QuickPythonRunner } from "../main/quickEdit/pythonRun"
import {
  isTestMode,
  rendererDevServerUrl,
  skillsHomeDirOverride,
  testInstallCommand,
  testStandInDir,
} from "../main/runtime/env"
import { createTestSetupProbe } from "../main/setup/testProbe"
import { busyTerminals } from "../main/terminal/busyTerminals"
import { readDaemonFingerprint } from "../main/terminal/daemonFingerprint"
import { daemonInstance } from "../main/terminal/daemonInstance"
import { resolveDaemonEntry, TerminalSupervisor } from "../main/terminal/supervisor"
import { startDueSignals } from "../main/trpc/attention/signals"
import {
  type AppContext,
  buildAgentCatalog,
  DEFAULT_AGENT_EXECUTABLE_RESOLVER,
  DEFAULT_AGENT_LAUNCH_ENVIRONMENT,
  DEFAULT_HTTP_FETCH,
  DEFAULT_PY_TOOLS_EXEC,
  DEFAULT_PYTHON_ENVIRONMENT_DISCOVERER,
  DEFAULT_PYTHON_RUNTIME_RESOLVER,
  DEFAULT_SETUP_PROBE,
  DEFAULT_SSH_EXEC,
  REFRESH_AGENT_LAUNCH_ENVIRONMENT,
} from "../main/trpc/context"
import { nodeThumbnailImageProcessor } from "../main/trpc/projects/nodeThumbnailImage"
import {
  completePlanningProcess,
  listPlanningAgentSessions,
  reconcilePlanningSessions,
} from "../main/trpc/projects/planning"
import { AnalysisInteractiveController } from "../main/trpc/science/analysis/interactiveController"
import { analysisMedia } from "../main/trpc/science/analysis/mediaGrants"
import { WorkerAnalysisPreview } from "../main/trpc/science/analysis/previewWorker"
import { AgentReviewer } from "../main/trpc/science/tasks/agentReview"
import { watchAutoSpecChecks } from "../main/trpc/science/tasks/autoChecks"
import { watchIssueSync } from "../main/trpc/science/tasks/issues"
import { watchTaskReviews } from "../main/trpc/science/tasks/review"
import { agentRestarts } from "../main/trpc/sessions/restart"
import { restoreStructured } from "../main/trpc/sessions/restoreStructured"
import { seedWritableTemplate } from "../main/trpc/template"
import { hasRunningProjectWorkflow, restoreProjectWorkflow } from "../main/trpc/workflows/workflows"
import type { QuitWork } from "../main/window/userQuit"
import type { BackgroundTraySnapshot } from "../shared/backgroundTray"
import { ensureMachineId } from "./access"
import { AgentChatSearch } from "./agentChatSearch"
import { caffeinateAdapter } from "./caffeinate"
import type { ServerConfig } from "./config"
import { DeviceRegistry } from "./devices"
import { NotificationFeed } from "./notificationFeed"
import {
  createSecretStore,
  isCurrentSecretFormat,
  type KeychainPort,
  macKeychain,
  type SecretStore,
} from "./secrets"
import type { ServerStartStep } from "./startProgress"
import { trashPath } from "./trash"

/** Microphone access belongs to the client device; the server never asks for it. */
const clientOnlyMicrophone: MicrophonePort = {
  status: () => "not-determined",
  request: () => Promise.reject(new Error("The microphone is handled by the PI Lab app")),
  openSettings: () => Promise.reject(new Error("The microphone is handled by the PI Lab app")),
}

/** Opening things on screen is a client action; the server refuses it. */
function clientOnly(action: string): never {
  throw new Error(`${action} runs in the PI Lab app, not on the server`)
}

/**
 * All PI Lab services that do not need a window: database, agents, routines,
 * terminals, status and notifications. Runs in the server process with no
 * Electron, and keeps working while no client is connected.
 */
export class ServerRuntime {
  private readonly terminalSupervisor = new TerminalSupervisor(
    isTestMode && process.env.PI_LAB_TEST_RETAIN_DAEMON !== "1"
      ? { reapDaemonOnDispose: true }
      : {},
  )
  readonly quickPython = new QuickPythonRunner({
    resolveRuntime: liveQuickPythonRuntimeResolver,
    discoverStandalonePython: liveStandalonePythonDiscoverer,
    projectRootForFile: async (filePath) => this.projectRootForFile(filePath),
    probeRuntime: livePythonProbe,
    getDaemonClient: () => this.terminalSupervisor.ensureClient(),
  })
  private readonly managedProcesses: ManagedProcesses
  private readonly processFinalizers = new Set<Promise<void>>()
  readonly analysisInteractive = new AnalysisInteractiveController()
  private readonly analysisPreview = new WorkerAnalysisPreview(__dirname)
  // A first uvx run downloads marimo or JupyterLab, so a server may take minutes to start.
  readonly notebookServers = new NotebookServers(
    { start: 42_700, end: 42_799 },
    5 * 60_000,
    rendererDevServerUrl ? new URL(rendererDevServerUrl).origin : null,
    async () => clientOnly("Opening a notebook in the browser"),
  )
  private readonly agentCatalog = buildAgentCatalog(isTestMode, testInstallCommand)
  private readonly notificationBrokers = createNotificationBrokers()
  readonly experimentMonitor = new ExperimentMonitor(() => this.createAppContext())
  readonly notifications: NotificationFeed
  readonly activityRegistry = new ActivityRegistry({
    clock: systemActivityClock,
    scheduler: systemActivityScheduler,
  })
  private readonly agentChatSearch = new AgentChatSearch(this.activityRegistry, () =>
    this.createAppContext(),
  )
  readonly secrets: SecretStore
  readonly devices: DeviceRegistry
  /** Stable id of this machine, from `machine-id` in the data folder. */
  readonly machineId: string
  /** Tells agents' signal exits at a system shutdown from outside kills. */
  private readonly shutdownWatch = new ShutdownWatch(() => getDb(), SHUTDOWN_EXIT_WINDOW_MS)
  /** This boot of the machine, recorded with agent sessions (a restart changes it). */
  private readonly bootId = readBootId(
    isTestMode ? process.env.PI_LAB_TEST_BOOT_ID?.trim() || undefined : undefined,
  )
  private activityStatus: ActivityStatusFeed | null = null
  private agentLaunchReady: Promise<void> | null = null
  private activityMonitor: ActivityMonitorPort | null = null
  private caffeineController: CaffeineController | null = null
  private automationScheduler: AutomationScheduler | null = null
  private dictation: DictationService | null = null
  private recorder: ChatRecorder | null = null

  /** The server remains usable even if its optional conversation store failed. */
  chatSavingFailed(): boolean {
    return this.recorder?.failed ?? true
  }

  private structured?: StructuredChats
  private chat: ChatService | null = null
  /** Stops putting tasks in review when their agent ends a turn (see `watchTaskReviews`). */
  private stopTaskReviews: (() => void) | null = null
  /** Stops the automatic spec checks of TODO items (see `watchAutoSpecChecks`). */
  private stopAutoSpecChecks: (() => void) | null = null
  /** Stops the GitHub issue sync of linked tasks (see `watchIssueSync`). */
  private stopIssueSync: (() => void) | null = null
  private readonly appSettingsListeners = new Set<() => void>()

  constructor(readonly config: ServerConfig) {
    this.managedProcesses = new ManagedProcesses(join(config.dataDir, "agent-processes"), () =>
      this.terminalSupervisor.ensureClient(),
    )
    this.notifications = new NotificationFeed(
      config.dataDir,
      () => getSettingsOrDefaults(getDb()).notifications,
      isTestMode && process.env.PI_LAB_TEST_NOTIFICATIONS !== "1",
    )
    this.devices = new DeviceRegistry(config.dataDir)
    this.machineId = ensureMachineId(config.dataDir)
    this.secrets = createSecretStore({
      dataDir: config.dataDir,
      keychain: isTestMode ? testKeychain(config.dataDir) : macKeychain,
      hasSavedValues: () => hasCurrentFormatCredentials(),
    })
  }

  /**
   * Open the database, reconcile agents with the PTY daemon, start routines.
   * `onStep` is called as each start step begins (see startProgress.ts).
   */
  async start(onStep: (step: ServerStartStep) => void): Promise<void> {
    onStep("migrating")
    const dbStatus = initDatabase(this.config.build)
    loadNativeLanguage(this.config.profileDir)
    console.log(
      `[pi-lab server] db migrated: applied=${dbStatus.appliedCount} latest=${dbStatus.latestTag ?? "none"}`,
    )
    this.activityMonitor = createActivityMonitor({
      db: getDb(),
      registry: this.activityRegistry,
      getMonitorClient: () => this.terminalSupervisor.ensureMonitorClient(),
      missingSession: (sessionId) =>
        classifyMissingAgent(
          getDb(),
          sessionId,
          (id) => this.terminalSupervisor.sessionState(id),
          this.bootId,
        ),
      // After each reconcile (at start, and after a reconnect when a daemon
      // crashed): restart the agents found gone. Not awaited: restarts wait on
      // agent launches, which wait on the start recovery. Candidates are known
      // before this returns, so a tab asking `sessions.restored` waits for them.
      onSignalExit: (sessionId) => this.shutdownWatch.signalExit(sessionId),
      onReconciled: () => {
        void agentRestarts.restartAll(this.createAppContext()).catch((error: unknown) => {
          console.warn(`[pi-lab server] agent restarts failed: ${String(error)}`)
        })
      },
      notifications: this.notifications,
      scheduler: systemActivityScheduler,
      logger: { warn: (message) => console.warn(message) },
    })
    this.notifications.watch(this.activityRegistry)
    this.stopAutoSpecChecks = watchAutoSpecChecks({
      context: () => this.createAppContext(),
      logger: { warn: (message) => console.warn(message) },
    })
    this.stopIssueSync = watchIssueSync({
      context: () => this.createAppContext(),
      logger: { warn: (message) => console.warn(message) },
    })
    this.chat = new ChatService({
      db: getDb(),
      registry: this.activityRegistry,
      getDaemonClient: () => this.terminalSupervisor.ensureClient(),
      hookRoot: join(this.config.dataDir, "agent-hooks"),
      claudeConfigDir: async () =>
        (await DEFAULT_AGENT_LAUNCH_ENVIRONMENT()).CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
      agyHomeDir: async () => agyHomeDir(await DEFAULT_AGENT_LAUNCH_ENVIRONMENT()),
      piSessionsDir: async (id) => {
        const env = await DEFAULT_AGENT_LAUNCH_ENVIRONMENT()
        return join(
          env.PI_CODING_AGENT_DIR || join(env.HOME || homedir(), `.${id}`, "agent"),
          "sessions",
        )
      },
      opencodeDatabase: async () => {
        const configured = getAgentSettingsOrDefaults(getDb()).executableOverrides.opencode?.trim()
        const candidate = configured || "opencode"
        const executable = await DEFAULT_AGENT_EXECUTABLE_RESOLVER(candidate)
        if (!executable) throw new Error(`OpenCode is not available at ${candidate}`)
        return opencodeDatabasePath(executable, await DEFAULT_AGENT_LAUNCH_ENVIRONMENT())
      },
      logger: { warn: (message) => console.warn(message) },
    })
    const chat = this.chat
    try {
      const store = runChatMigrations(
        resolveChatDbPath(),
        resolveBundledChatMigrationsDir(),
        this.config.build,
      )
      dbStatus.compatibility.chatMigrations = store.history
      this.recorder = new ChatRecorder(
        getDb(),
        store.sqlite,
        () => getSettingsOrDefaults(getDb()).editor.saveAgentChats,
        chat.locate.bind(chat),
      )
    } catch (error) {
      console.warn("[pi-lab] Could not open chats.db", error)
    }
    chat.start(this.recorder)
    this.stopTaskReviews = watchTaskReviews({
      registry: this.activityRegistry,
      db: getDb(),
      lastMessage: (sessionId) => chat.lastMessage(sessionId),
      logger: { warn: (message) => console.warn(message) },
      agentReviewer: new AgentReviewer({
        context: () => this.createAppContext(),
        chat: {
          send: async (sessionId, text) =>
            chat.send(sessionId, text, () => this.activityMonitor?.userInput(sessionId, "\r")),
          lastMessage: async (sessionId) => chat.lastAssistantMessage(sessionId),
        },
        logger: { warn: (message) => console.warn(message) },
      }),
    })
    this.caffeineController = new CaffeineController({
      power: caffeinateAdapter,
      clock: systemActivityClock,
      scheduler: systemActivityScheduler,
      activity: this.activityRegistry,
      initialSettings: getSettingsOrDefaults(getDb()).caffeine,
    })
    this.activityStatus = new ActivityStatusFeed(getDb(), this.activityRegistry)
    const whisperServer = resolveWhisperServer(join(this.config.resourcesDir, "whisper"))
    const enginePidFile = join(this.config.dataDir, "dictation", "whisper-server.pid")
    this.dictation = new DictationService({
      db: getDb(),
      catalog: dictationCatalog(),
      modelsDir: join(this.config.dataDir, "dictation", "models"),
      engine: whisperServer ? new WhisperServerEngine(whisperServer, enginePidFile) : null,
      fetch: DEFAULT_HTTP_FETCH,
      microphone: clientOnlyMicrophone,
      idleMs: 10 * 60_000,
      enginePidFile,
      downloadStallMs: 30_000,
    })
    void this.dictation.start().catch((error) => {
      console.warn(`[pi-lab server] dictation cleanup failed: ${String(error)}`)
    })
    if (this.recorder) {
      const monitor = this.activityMonitor
      this.structured = new StructuredChats(
        this.recorder.sqlite,
        (sessionId, state) => {
          const prompt = state.prompts[0]
          monitor.structuredState(
            sessionId,
            // Only an explicit stop ends the session. A provider crash needs recovery.
            state.closed
              ? { state: "done" }
              : prompt
                ? {
                    state: "waiting",
                    reason: prompt.kind === "question" ? "question" : "permission",
                  }
                : state.turnId
                  ? { state: "working" }
                  : { state: "done", asksQuestion: state.asksQuestion },
          )
          if (state.closed || state.idle) chat.historyChanged()
        },
        (id, agent, conversation) => chat.markStructuredEnd(id, agent, conversation),
      )
      await restoreStructured(this.createAppContext()).catch((error) =>
        console.warn("[pi-lab] Structured session recovery failed", error),
      )
    }
    onStep("reconciling")
    await this.ensureAgentRecovery().catch((error) => {
      console.warn(`[pi-lab server] activity reconciliation skipped: ${String(error)}`)
    })
    // Connect to the running PTY daemons now: one outside the protocol core is
    // stopped on first contact, which takes seconds, and must not fall in the
    // bounded wait of the user's first Quit or Stop Server and Agents.
    void this.terminalSupervisor.listSessionsIfRunning().catch((error: unknown) => {
      console.warn(`[pi-lab server] pty-daemon check at start failed: ${String(error)}`)
    })
    void seedWritableTemplate().catch((error) => {
      console.warn("[pi-lab server] template seed skipped:", error)
    })
    this.startAutomationScheduler()
    this.experimentMonitor.start(isTestMode ? 1000 : 60000)
  }

  /** Share recovery work; a failed connection can be retried by the next launch. */
  private ensureAgentRecovery(): Promise<void> {
    if (this.agentLaunchReady) return this.agentLaunchReady
    if (!this.activityMonitor) return Promise.reject(new Error("Agent monitor is not ready"))
    this.agentLaunchReady = this.activityMonitor
      .reconcile()
      .then(async () => {
        await this.reconcilePlanningAgents()
        await this.recoverBackgroundAgents()
      })
      .catch((error: unknown) => {
        this.agentLaunchReady = null
        throw error
      })
    return this.agentLaunchReady
  }

  /** Attach only unclaimed durable owners, including uncertain spawn replies. */
  private async recoverBackgroundAgents(): Promise<void> {
    await this.managedProcesses.recover((metadata, process) => {
      const ctx = this.createAppContext()
      const completion =
        metadata.kind === "automation"
          ? restoreAutomationProcess(ctx, metadata, process)
          : metadata.kind === "project-workflow"
            ? restoreProjectWorkflow(ctx, metadata, process)
            : metadata.kind === "planning"
              ? process.completion.then(async (result) => {
                  await completePlanningProcess(metadata, result)
                  await process.acknowledge?.()
                })
              : metadata.kind === "task-check" || metadata.kind === "task-review"
                ? // A spec check or a reviewer run from before a restart: its
                  // caller is gone, so the result is dropped; the user can check again.
                  process.completion.then(async () => {
                    await process.acknowledge?.()
                  })
                : Promise.reject(new Error(`Unknown recovered agent mode: ${metadata.kind}`))
      this.trackFinalizer(completion)
    })
  }

  /** Route a file to its longest matching registered project, or null outside every project. */
  projectRouteForFile(path: string): { projectId: string; relPath: string } | null {
    const canonicalPath = realpathSync(path)
    let best: { projectId: string; rootLength: number; relPath: string } | null = null
    for (const project of getDb()
      .select({ id: projects.id, repoPath: projects.repoPath })
      .from(projects)
      .all()) {
      const relPath = relative(project.repoPath, canonicalPath)
      if (
        relPath === "" ||
        relPath === ".." ||
        relPath.startsWith(`..${sep}`) ||
        isAbsolute(relPath)
      ) {
        continue
      }
      if (!best || project.repoPath.length > best.rootLength) {
        best = { projectId: project.id, rootLength: project.repoPath.length, relPath }
      }
    }
    return best ? { projectId: best.projectId, relPath: best.relPath } : null
  }

  /** Find the registered project containing a quick-opened file, if any. */
  private projectRootForFile(filePath: string): string | null {
    const canonicalPath = realpathSync(filePath)
    let best: string | null = null
    for (const project of getDb().select({ repoPath: projects.repoPath }).from(projects).all()) {
      const relPath = relative(project.repoPath, canonicalPath)
      if (relPath === ".." || relPath.startsWith(`..${sep}`) || isAbsolute(relPath)) continue
      if (!best || project.repoPath.length > best.length) best = project.repoPath
    }
    return best
  }

  /** Recent opened projects and durable agent activity, plus all currently live work. */
  traySnapshot(): BackgroundTraySnapshot {
    const activity = projectLastActivity(getDb())
    return trayProjectSnapshot(
      activity.map((project) => ({
        ...project,
        runningExperiments: this.experimentMonitor.count(project.id),
      })),
      [
        ...this.activityRegistry.snapshot().sessions,
        ...activity
          .filter((row) => hasRunningProjectWorkflow(row.id) || hasRunningProjectAutomation(row.id))
          .map((row) => ({ projectId: row.id, state: "working" as const })),
      ],
      Date.now(),
    )
  }

  /** Tell desktop apps that a setting they keep a copy of may have changed. */
  appSettingsChanged(): void {
    for (const listener of this.appSettingsListeners) listener()
  }

  onAppSettingsChanged(listener: () => void): () => void {
    this.appSettingsListeners.add(listener)
    return () => this.appSettingsListeners.delete(listener)
  }

  /** Check a project id against the current project list. */
  hasProject(id: string): boolean {
    return getDb()
      .select({ id: projects.id })
      .from(projects)
      .all()
      .some((project) => project.id === id)
  }

  /**
   * The code fingerprint of the PTY daemon new sessions start on (null when
   * none runs) and the one this build starts (`out/pty-daemon/fingerprint.txt`).
   * Does not start a daemon when none runs.
   */
  async ptyDaemonInfo(): Promise<{
    running: { fingerprint: string | null } | null
    thisBuild: string
  }> {
    return {
      running: await this.terminalSupervisor.runningDaemon(),
      thisBuild: readDaemonFingerprint(dirname(resolveDaemonEntry())),
    }
  }

  /** Every running PTY daemon, current or draining (see `ptyDaemonsSchema`). */
  async ptyDaemons(): Promise<
    {
      fingerprint: string | null
      protocol: number
      sessions: number
      state: "current" | "draining"
    }[]
  > {
    return (await this.terminalSupervisor.listDaemons()).map(
      ({ fingerprint, protocol, sessions, state }) => ({ fingerprint, protocol, sessions, state }),
    )
  }

  /**
   * Work "stop server and agents" would stop: all managed agent modes,
   * including result fetching, and shells or Python runs running a command.
   * Does not start the PTY daemon when none is running.
   */
  async quitWork(): Promise<QuitWork> {
    await this.ensureAgentRecovery()
    await this.recoverBackgroundAgents()
    const agents =
      (this.structured?.size ?? 0) +
      (await this.liveTerminalAgents()).length +
      (await this.managedProcesses.runningCount())
    const db = getDb()
    const roots = [
      ...db.select({ project: projects.name, path: projects.repoPath }).from(projects).all(),
      ...db
        .select({ project: projects.name, path: worktrees.path })
        .from(worktrees)
        .innerJoin(projects, eq(worktrees.projectId, projects.id))
        .all(),
    ]
    const sessions = await this.terminalSupervisor.listSessionsIfRunning()
    return {
      agents,
      terminals: busyTerminals(sessions, await this.agentSessionIds(), roots),
      notebooks: this.notebookServers.runningCount(),
    }
  }

  /**
   * Stop every agent, fetch, shell, Python run, notebook and the PTY daemon,
   * so no PI Lab work remains. Launches stay paused; the server exits next.
   */
  async stopAllWork(): Promise<void> {
    await this.ensureAgentRecovery()
    await agentLaunchLifecycle.pause()
    this.automationScheduler?.stop()
    try {
      await this.recoverBackgroundAgents()
      await Promise.all([
        this.structured?.stopAll(),
        this.stopTerminalAgents(),
        this.managedProcesses.stopAll(),
        this.notebookServers.stopAll(),
        stopRunningRenders(),
      ])
      await Promise.all([...this.processFinalizers])
    } catch (error) {
      // The server keeps running, so it must keep launching agents and routines.
      agentLaunchLifecycle.resume()
      this.automationScheduler?.start()
      throw error
    }
    // Bounded: a missing or late daemon confirmation warns and the stop goes on.
    await this.terminalSupervisor.shutdownDaemon(3_000, (message) => console.warn(message))
  }

  /** Daemon session ids of PI Lab agents and planning sessions that have not exited. */
  private async agentSessionIds(): Promise<Set<string>> {
    const rows = getDb()
      .select({ sessionId: agentSessions.sessionId })
      .from(agentSessions)
      .where(ne(agentSessions.state, "exited"))
      .all()
    const planning = await listPlanningAgentSessions()
    return new Set([...rows, ...planning].map((row) => row.sessionId))
  }

  /** Only PI Lab agent sessions are affected; ordinary shells and Python runs are separate. */
  private async liveTerminalAgents() {
    const ids = await this.agentSessionIds()
    if (ids.size === 0) return []
    return (await (await this.terminalSupervisor.ensureClient()).list()).filter(
      (session) => ids.has(session.id) && session.alive,
    )
  }

  private async stopTerminalAgents(): Promise<void> {
    // The user stopped everything: no agent is started again at the next start.
    recordUserStop(getDb())
    let sessions = await this.liveTerminalAgents()
    if (sessions.length === 0) {
      await this.reconcilePlanningAgents()
      return
    }
    const client = await this.terminalSupervisor.ensureClient()
    // Kill the whole agent group together, including children that ignore SIGTERM.
    await Promise.all(sessions.map((session) => client.kill(session.id, "SIGKILL")))
    const deadline = Date.now() + 2_000
    do {
      sessions = await this.liveTerminalAgents()
      if (sessions.length === 0) {
        await this.activityMonitor?.reconcile()
        await this.reconcilePlanningAgents()
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    } while (Date.now() < deadline)
    throw new Error("Some agents did not stop")
  }

  private async reconcilePlanningAgents(): Promise<void> {
    if ((await listPlanningAgentSessions()).length === 0) return
    const sessions = await (await this.terminalSupervisor.ensureClient()).list()
    await reconcilePlanningSessions(
      new Set(sessions.filter((session) => session.alive).map((session) => session.id)),
    )
  }

  private trackFinalizer(completion: Promise<void>): void {
    this.processFinalizers.add(completion)
    void completion
      .finally(() => this.processFinalizers.delete(completion))
      .catch((error) => {
        console.error("[pi-lab server] background agent result could not be saved", error)
      })
  }

  /**
   * The system is logging out, restarting or shutting down: from the desktop
   * app's Electron `powerMonitor` "shutdown" (`server.systemShutdown`), or the
   * server's own SIGTERM (launchd at logout, systemd on Linux). A SIGTERM PI Lab
   * sends to restart the server is marked too; the next start in the same boot
   * then records those exits as `killed`.
   */
  systemShutdown(): void {
    this.shutdownWatch.markShutdown()
  }

  /** Close process-owned services when the server exits. */
  async dispose(): Promise<void> {
    this.experimentMonitor.dispose()
    this.shutdownWatch.dispose()
    this.automationScheduler?.stop()
    this.caffeineController?.dispose()
    this.dictation?.dispose()
    this.agentChatSearch.dispose()
    await this.structured
      ?.shutdown()
      .catch((error) => console.warn("[pi-lab] Structured shutdown failed", error))
    this.chat?.dispose()
    this.stopTaskReviews?.()
    this.stopAutoSpecChecks?.()
    this.stopIssueSync?.()
    this.activityMonitor?.dispose()
    this.notifications.dispose()
    this.activityRegistry.dispose()
    this.managedProcesses.dispose()
    this.terminalSupervisor.dispose()
    this.analysisInteractive.dispose()
    this.analysisPreview.dispose()
    analysisMedia.clear()
    this.notebookServers.dispose()
  }

  private startAutomationScheduler(): void {
    if (this.automationScheduler) return
    const testInterval = isTestMode
      ? Number(process.env.PI_LAB_TEST_SCHEDULER_INTERVAL_MS ?? "")
      : Number.NaN
    this.automationScheduler = new AutomationScheduler({
      db: getDb(),
      fire: (args) => fireRoutine(this.createAppContext(), args, false),
      onMissed: (automation, now) => {
        void missedTimes(this.createAppContext(), automation, now).catch((error) =>
          console.warn("[pi-lab] missed time check failed", error),
        )
      },
      onTick: () => {
        const ctx = this.createAppContext()
        startDueSignals(ctx)
        void pollTriggers(ctx, testInterval > 0 ? testInterval : 60000).catch((error) =>
          console.warn("[pi-lab] trigger check failed", error),
        )
      },
      ...(Number.isFinite(testInterval) && testInterval > 0 ? { intervalMs: testInterval } : {}),
    })
    this.automationScheduler.start()
  }

  /** The router context for one request: every service, no Electron. */
  createAppContext(): AppContext {
    if (!this.activityStatus) throw new Error("activity status is not initialized")
    if (!this.activityMonitor) throw new Error("activity monitor is not initialized")
    if (!this.caffeineController) throw new Error("caffeine controller is not initialized")
    const resources = this.config.resourcesDir
    return {
      db: getDb(),
      appChannel: this.config.channel,
      skillsHomeDir: skillsHomeDirOverride ?? homedir(),
      userDataDir: this.config.profileDir,
      latexResourcesDir: join(resources, "latex"),
      latexCacheDir: tectonicCacheDir(
        isTestMode,
        this.config.dataDir,
        process.platform,
        homedir(),
        process.env,
      ),
      dictation: this.dictation ?? undefined,
      bundledSkillsDir: join(resources, "skills"),
      getDaemonClient: () => this.terminalSupervisor.ensureClient(),
      sessionState: async (sessionId) => {
        if (!isStructuredSession(sessionId)) return this.terminalSupervisor.sessionState(sessionId)
        if (this.structured?.has(sessionId)) return "alive"
        // Keep a failed or incomplete recovery safe from deletion and competing resumes.
        if (
          !this.recorder ||
          this.recorder.sqlite
            .prepare("SELECT 1 FROM structured_sessions WHERE session_id=?")
            .get(sessionId)
        )
          return "unknown"
        return "gone"
      },
      drainingSessions: () => this.terminalSupervisor.drainingSessions(),
      daemonInstanceOf: (sessionId) => {
        const socketPath = this.terminalSupervisor.sessionSocket(sessionId)
        return socketPath ? daemonInstance(socketPath) : null
      },
      bootId: this.bootId,
      agentCatalog: this.agentCatalog,
      resolveAgentExecutable: DEFAULT_AGENT_EXECUTABLE_RESOLVER,
      getAgentLaunchEnvironment: async () => {
        await this.ensureAgentRecovery()
        return DEFAULT_AGENT_LAUNCH_ENVIRONMENT()
      },
      refreshAgentLaunchEnvironment: async () => {
        await this.ensureAgentRecovery()
        return REFRESH_AGENT_LAUNCH_ENVIRONMENT()
      },
      runNonInteractiveProcess: this.managedProcesses.run,
      setupProbe: isTestMode ? createTestSetupProbe(testStandInDir) : DEFAULT_SETUP_PROBE,
      credentialCipher: this.secrets,
      sshExec: DEFAULT_SSH_EXEC,
      httpFetch: DEFAULT_HTTP_FETCH,
      openPath: async () => clientOnly("Opening a file with its default app"),
      revealPath: () => clientOnly("Showing a file in Finder"),
      trashPath,
      writeClipboard: () => clientOnly("Copying to the clipboard"),
      thumbnailImageProcessor: nodeThumbnailImageProcessor,
      pyToolsExec: DEFAULT_PY_TOOLS_EXEC,
      discoverPythonEnvironments: DEFAULT_PYTHON_ENVIRONMENT_DISCOVERER,
      resolvePythonRuntime: DEFAULT_PYTHON_RUNTIME_RESOLVER,
      analysisInteractive: this.analysisInteractive,
      analysisPreview: this.analysisPreview,
      notebookServers: this.notebookServers,
      notifications: this.notificationBrokers,
      activityStatus: this.activityStatus,
      activityMonitor: this.activityMonitor,
      chat: this.chat ?? undefined,
      agentChatSearch: this.agentChatSearch,
      structured: this.structured,
      notificationService: this.notifications,
      caffeine: this.caffeineController,
    }
  }
}

/** True when any saved credential uses the server's own format (`pl1:`). */
function hasCurrentFormatCredentials(): boolean {
  const db = getDb()
  return [
    ...db.select({ value: agentCredentials.encryptedValue }).from(agentCredentials).all(),
    ...db.select({ value: serviceCredentials.encryptedValue }).from(serviceCredentials).all(),
  ].some((row) => isCurrentSecretFormat(row.value))
}

/**
 * Test runs never touch the login keychain: a stand-in kept in a JSON file in
 * the test data folder, so "Protect with Keychain" can be switched in E2E runs.
 */
function testKeychain(dataDir: string): KeychainPort {
  const path = join(dataDir, "test-keychain.json")
  const read = (): Record<string, string> =>
    existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, string>) : {}
  return {
    read: (service, account) => read()[`${service}/${account}`] ?? null,
    write: (service, account, secret) =>
      writeFileSync(path, JSON.stringify({ ...read(), [`${service}/${account}`]: secret }), {
        mode: 0o600,
      }),
    remove: (service, account) => {
      const items = read()
      delete items[`${service}/${account}`]
      writeFileSync(path, JSON.stringify(items), { mode: 0o600 })
    },
  }
}

/** The dictation catalog; test mode can re-pin model sizes and digests for e2e downloads. */
function dictationCatalog(): readonly DictationModel[] {
  const pins = isTestMode ? process.env.PI_LAB_TEST_DICTATION_PINS?.trim() : undefined
  return pins ? withTestPins(DICTATION_MODELS, pins) : DICTATION_MODELS
}
