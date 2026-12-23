import type { PiLabDatabase } from "@pi-lab/local-db"
import type { DaemonApi, SessionInfo } from "@pi-lab/pty-daemon"
import { BUILTIN_AGENTS, type TerminalAgent } from "@pi-lab/shared"
import type { AgentChatSearch } from "../../server/agentChatSearch"
import type { ServerControlPort } from "../../server/controlRouter"
import type { ActivityMonitorPort } from "../activity"
import type { ActivityStatusFeed } from "../activity/statusFeed"
import {
  type AgentExecutableResolver,
  type AgentLaunchEnvironmentResolver,
  liveAgentExecutableResolver,
  liveAgentLaunchEnvironment,
  refreshLiveAgentLaunchEnvironment,
} from "../agents/executable"
import {
  type NonInteractiveProcessRunner,
  runNonInteractiveProcess,
} from "../automations/nonInteractiveRunner"
import type { CaffeineControllerPort } from "../caffeine"
import type { ChatService } from "../chat/chatService"
import type { StructuredChats } from "../chat/structured/service"
import { livePyToolsExec, type PyToolsExec } from "../diagnostics"
import type { DictationService } from "../dictation/service"
import type { PiLabChannel } from "../identity/channel"
import { liveSshExec, type SshExec } from "../lib/ssh-config"
import type { NotebookServerPort } from "../notebooks/notebookServers"
import type { NotificationBrokers, NotificationSink } from "../notifications"
import {
  livePythonEnvironmentDiscoverer,
  livePythonRuntimeResolver,
  type PythonEnvironmentDiscoverer,
  type PythonRuntimeResolver,
} from "../python"
import type { CredentialCipher } from "../setup/credentials"
import { liveSetupProbe, type SetupProbe } from "../setup/probe"
import type { ThumbnailImageProcessor } from "./projects/thumbnailImage"
import type { AnalysisInteractivePort } from "./science/analysis/interactive"
import type { AnalysisPreviewPort } from "./science/analysis/previewWorker"
import type { ConnectionFlow } from "./terminal/outputFlow"

/**
 * Dependencies for the main-process router are injected so callers can run
 * against temporary stores and fake external services in tests.
 * `getDaemonClient` stays lazy because many requests never need a terminal.
 */
export interface AppContext {
  db: PiLabDatabase
  /** Packaged channel; source runs use Alpha. */
  appChannel?: PiLabChannel
  /** User home whose conventional global agent-skill roots are indexed read-only. */
  skillsHomeDir: string
  /** PI Lab's data folder (`app.getPath("userData")`), for app-wide files such as the experiments structure. */
  userDataDir: string
  /** Read-only skills shipped with PI Lab; absent in isolated callers. */
  bundledSkillsDir?: string
  /** Read-only directory containing platform-specific bundled LaTeX tools. */
  latexResourcesDir?: string
  /** Writable Tectonic package cache, outside the data folder (see tectonicCacheDir). */
  latexCacheDir?: string
  /** User home for discovering a shared TinyTeX installation. */
  latexUserHome?: string
  /** Local dictation (models, whisper.cpp engine, history); absent in isolated callers. */
  dictation?: DictationService
  getDaemonClient: () => Promise<DaemonApi>
  /**
   * Whether a PTY daemon this server knows still runs the session: `alive`,
   * `gone` (no daemon has it and the daemon that started it is gone), or
   * `unknown` (a daemon could not be asked). Nothing is started unless `gone`.
   */
  sessionState: (sessionId: string) => Promise<"alive" | "gone" | "unknown">
  /**
   * Sessions whose program still runs on a draining PTY daemon (one of an
   * older or other build, see `TerminalSupervisor.drainingSessions`).
   */
  drainingSessions: () => Promise<SessionInfo[]>
  /** The daemon running a session (see `terminal/daemonInstance.ts`); null when not known. */
  daemonInstanceOf: (sessionId: string) => string | null
  /** The machine's boot id (see `agents/bootId.ts`), recorded with each agent session. */
  bootId: string | null
  agentCatalog: readonly TerminalAgent[]
  resolveAgentExecutable: AgentExecutableResolver
  getAgentLaunchEnvironment: AgentLaunchEnvironmentResolver
  /** Reads the login shell again (the cached one is replaced) and returns it. */
  refreshAgentLaunchEnvironment: AgentLaunchEnvironmentResolver
  runNonInteractiveProcess: NonInteractiveProcessRunner
  setupProbe?: SetupProbe
  /** Encrypts API credentials before they enter local SQLite. Never renderer-visible. */
  credentialCipher: CredentialCipher
  sshExec: SshExec
  httpFetch: HttpFetch
  openPath: OpenPath
  /** Electron shell.showItemInFolder, injected for deterministic router tests. */
  revealPath: (path: string) => void | Promise<void>
  /** Electron shell.trashItem: move a file or folder to the OS Trash. */
  trashPath: (path: string) => Promise<void>
  /** Electron clipboard.writeText, injected so router tests never touch the real clipboard. */
  writeClipboard: (text: string) => void
  pyToolsExec: PyToolsExec
  discoverPythonEnvironments: PythonEnvironmentDiscoverer
  resolvePythonRuntime: PythonRuntimeResolver
  analysisInteractive: AnalysisInteractivePort
  /** Runs Analysis file previews (a worker thread in the app). */
  analysisPreview: AnalysisPreviewPort
  /** marimo and Jupyter servers shown in notebook tabs, stopped on tab close and app quit. */
  notebookServers: NotebookServerPort
  notifications: NotificationBrokers
  activityStatus: Pick<ActivityStatusFeed, "subscribe" | "projectsChanged">
  activityMonitor: ActivityMonitorPort
  /** Chat views of terminal agent sessions; absent in router tests that do not need them. */
  chat?: ChatService
  agentChatSearch?: AgentChatSearch
  structured?: StructuredChats
  notificationService: NotificationSink
  caffeine: CaffeineControllerPort
  thumbnailImageProcessor: ThumbnailImageProcessor
  /** Server process services; absent in router tests that do not need them. */
  server?: ServerControlPort
  /**
   * The client connection this call came over: present for WebSocket clients,
   * absent for in-process callers. Terminal output stops when its send queue
   * passes a limit (see `terminal.output`).
   */
  connection?: ClientConnection
}

/** One client's WebSocket, as the routers see it. */
export interface ClientConnection {
  /** The device whose token opened this WebSocket (see server/devices.ts). */
  deviceId: string
  /** Bytes queued to send to this client and not yet written to the network. */
  queuedBytes: () => number
  /** The server stopped terminal output to this client because its queue was over the limit. */
  sentBehind: () => void
  /** Terminal output flow control for this connection (one per WebSocket). */
  outputFlow: ConnectionFlow
}

/**
 * The slice of the platform `fetch` the Library router relies on. Narrowed to
 * the global `fetch` signature so a test fake is a plain function returning a
 * `Response` (or a minimal stand-in) — no `node-fetch`, no DOM lib coupling.
 */
export type HttpFetch = typeof fetch

/**
 * Open a file with the OS default application. Mirrors Electron's `shell.openPath`
 * contract: resolves to an empty string on success, or a non-empty error message on
 * failure. Kept electron-free here (the type only) so the context stays importable in
 * tests; the live binding lives in the main entry where Electron is in scope.
 */
export type OpenPath = (path: string) => Promise<string>

/** Default agent catalog when the app doesn't override it (the built-ins). */
export const DEFAULT_AGENT_CATALOG: readonly TerminalAgent[] = BUILTIN_AGENTS
export const DEFAULT_AGENT_EXECUTABLE_RESOLVER = liveAgentExecutableResolver
export const DEFAULT_AGENT_LAUNCH_ENVIRONMENT = liveAgentLaunchEnvironment
export const REFRESH_AGENT_LAUNCH_ENVIRONMENT = refreshLiveAgentLaunchEnvironment
export const DEFAULT_WORKFLOW_PROCESS_RUNNER: NonInteractiveProcessRunner = runNonInteractiveProcess
export const DEFAULT_SETUP_PROBE: SetupProbe = liveSetupProbe

/** Default reachability probe — the real `ssh` CLI. */
export const DEFAULT_SSH_EXEC: SshExec = liveSshExec

/**
 * Default outbound HTTP — the platform `fetch`, bound so `this` stays correct.
 * The Library router calls Zotero through this; tests inject a fake instead.
 */
export const DEFAULT_HTTP_FETCH: HttpFetch = (...args) => fetch(...args)

/**
 * Default Python-tools exec — the live `uvx`-backed runner. The diagnostics router calls `ty`/`pyrefly`/`ruff` through
 * this; tests inject a deterministic fake instead.
 */
export const DEFAULT_PY_TOOLS_EXEC: PyToolsExec = livePyToolsExec
export const DEFAULT_PYTHON_ENVIRONMENT_DISCOVERER: PythonEnvironmentDiscoverer =
  livePythonEnvironmentDiscoverer
export const DEFAULT_PYTHON_RUNTIME_RESOLVER: PythonRuntimeResolver = livePythonRuntimeResolver

/**
 * Deterministic, credential-free agent used only in test mode.
 * It runs the bundled Node/Electron binary to print a known marker and exit, so
 * the projects E2E can click "Open agent" and assert real PTY output without a
 * paid agent or network. Its id is what the project view selects in test mode.
 */
export const TEST_AGENT_ID = "test-echo"

export const TEST_AGENT: TerminalAgent = {
  id: TEST_AGENT_ID,
  label: "Test Echo",
  command: process.execPath,
  detect: "node",
  env: { ELECTRON_RUN_AS_NODE: "1" },
  defaultArgs: ["-e", "process.stdout.write('AGENT-UI-OK\\n')"],
}

/** A test-only agent that keeps producing output, for live-activity UI E2E coverage. */
export const TEST_ACTIVITY_AGENT_ID = "test-activity"

export const TEST_ACTIVITY_AGENT: TerminalAgent = {
  id: TEST_ACTIVITY_AGENT_ID,
  label: "Test Activity",
  command: process.execPath,
  detect: "node",
  env: { ELECTRON_RUN_AS_NODE: "1" },
  defaultArgs: ["-e", "setInterval(()=>process.stdout.write('AGENT-ACTIVE\\n'),100)"],
}

/** A test-only planning CLI that writes a proposal through the real PTY boundary. */
export const TEST_PLAN_AGENT: TerminalAgent = {
  id: "test-plan",
  label: "Test Plan",
  command: process.execPath,
  detect: "node",
  env: { ELECTRON_RUN_AS_NODE: "1" },
  defaultArgs: [
    "-e",
    "require('fs').writeFileSync('PROPOSED_RESEARCH.md', '# Planned project\\n')",
  ],
  oneShotArgs: [
    "-e",
    "require('fs').writeFileSync('PROPOSED_RESEARCH.md', '# Planned project\\n')",
  ],
}

/**
 * A test-only agent that prints a permission prompt and stays alive, so the
 * activity monitor marks it as waiting for input (for the waiting-agent
 * shortcut E2E).
 */
export const TEST_WAITING_AGENT_ID = "test-waiting"

export const TEST_WAITING_AGENT: TerminalAgent = {
  id: TEST_WAITING_AGENT_ID,
  label: "Test Waiting",
  command: process.execPath,
  detect: "node",
  env: { ELECTRON_RUN_AS_NODE: "1" },
  defaultArgs: [
    "-e",
    "process.stdout.write('Do you want to proceed? (yes/no)\\n');setInterval(()=>{},1000)",
  ],
}

/**
 * A test-only merge agent for the LaTeX Editor "Ask agent to merge" E2E: in its
 * working folder it replaces every Git conflict block in `.tex` files with both
 * sides, mine first, so the review shows a real, deterministic merge.
 */
export const TEST_MERGE_AGENT: TerminalAgent = {
  id: "test-merge",
  label: "Test Merge",
  command: process.execPath,
  detect: "node",
  env: { ELECTRON_RUN_AS_NODE: "1" },
  defaultArgs: ["-e", "process.stdout.write('MERGE-AGENT\\n')"],
  oneShotArgs: [
    "-e",
    String.raw`const fs=require('fs');for(const f of fs.readdirSync('.',{recursive:true})){if(!String(f).endsWith('.tex'))continue;const t=fs.readFileSync(f,'utf8');const m=t.replace(/^<{7} .*\n([\s\S]*?)^={7}\n([\s\S]*?)^>{7} .*\n/gm,'$1$2');if(m!==t)fs.writeFileSync(f,m)}process.stdout.write('merged\n')`,
  ],
}

/**
 * A test-only routine agent: its one-shot run writes `ROUTINE_RAN.txt` in its
 * working folder, so a test can see that a routine ran while no client was on.
 */
export const TEST_ROUTINE_AGENT: TerminalAgent = {
  id: "test-routine",
  label: "Test Routine",
  command: process.execPath,
  detect: "node",
  env: { ELECTRON_RUN_AS_NODE: "1" },
  defaultArgs: ["-e", "process.stdout.write('ROUTINE-AGENT\\n')"],
  oneShotArgs: [
    "-e",
    "require('fs').writeFileSync('ROUTINE_RAN.txt', 'routine ran\\n'+process.argv[1]);process.stdout.write('done\\n')",
  ],
}

/** A test-only agent that prints, stays alive for a few seconds, then exits. */
export const TEST_EXIT_LATER_AGENT: TerminalAgent = {
  id: "test-exit-later",
  label: "Test Exit Later",
  command: process.execPath,
  detect: "node",
  env: { ELECTRON_RUN_AS_NODE: "1" },
  defaultArgs: ["-e", "process.stdout.write('EXIT-LATER\\n');setTimeout(()=>process.exit(3),6000)"],
}

/**
 * Build the launchable agent catalog for an app instance. In test mode the
 * deterministic {@link TEST_AGENT} is appended so the E2E has an assertable agent
 * to launch; in normal use it's just the built-ins.
 */
export function buildAgentCatalog(
  testMode: boolean,
  testInstallCommand: string | null,
): readonly TerminalAgent[] {
  if (!testMode) return BUILTIN_AGENTS
  // A test's install command replaces the real installers (`PI_LAB_TEST_INSTALL_COMMAND`).
  const builtins = testInstallCommand
    ? BUILTIN_AGENTS.map((agent) => ({ ...agent, installCommands: [testInstallCommand] }))
    : BUILTIN_AGENTS
  return [
    ...builtins,
    TEST_AGENT,
    TEST_ACTIVITY_AGENT,
    TEST_WAITING_AGENT,
    TEST_PLAN_AGENT,
    TEST_MERGE_AGENT,
    TEST_ROUTINE_AGENT,
    TEST_EXIT_LATER_AGENT,
  ]
}
