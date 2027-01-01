import type { AgentSessionOrigin } from "@pi-lab/local-db"
import type { EditorSettings, PythonRunDestination } from "@pi-lab/local-db/editor-settings"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { SerializedDockview } from "dockview-react"
import { useCallback, useEffect, useRef, useState } from "react"
import type { BuildResult } from "../../../../../../main/trpc/pdf/pdf"
import { type ProjectZoteroFile, projectZoteroItemId } from "../../../../../../shared/projectZotero"
import type { ChatMatch, SavedChatTarget } from "../../../../../Chat/ChatSearch"
import type { BuildPlace, LaunchChoice } from "../../../../../components/AgentStart"
import type { PdfBuildState } from "../../../../../Editor/components/PdfViewer/PdfViewer"
import {
  type EditorBuffersApi,
  type OpenBuffer,
  useEditorBuffers,
} from "../../../../../Editor/hooks/useEditorBuffers"
import type { RetainedBuffers } from "../../../../../Editor/hooks/useEditorBuffers/useEditorBuffers"
import { resolveLaunchAgentId, useDefaultAgentId } from "../../../../../preferences/preferences"
import type { PiLabTrpcClient } from "../../../../../trpc/client"
import { startOnce, withLaunchId } from "../../../../../trpc/launch"
import { useTRPC } from "../../../../../trpc/react"
import { useServerCapability } from "../../../../../trpc/serverCapabilities"
import { useLatexBuild } from "./useLatexBuild"
import { type NotebookPane, useNotebookTabs } from "./useNotebookTabs"

/** How often a restored agent tab asks again while the server has not restarted its agent. */
const RESTORE_PENDING_POLL_MS = 1_000
/** How often the panel asks which sessions run on an older PTY daemon (and which "Restart them" moved). */
const OLD_SESSIONS_POLL_MS = 5_000

/** Which kind of pane the central panel is currently showing. */
export type ActiveRef =
  | { type: "file"; relPath: string }
  | { type: "session"; id: string }
  | { type: "notebook"; id: string }
  | { type: "history"; id: string }
  | { type: "zotero"; id: string }

/** Temporary tabs. Chat labels and selected matches stay in memory only. */
interface HistoryPane {
  id: string
  chat: SavedChatTarget | null
  focusSearch?: number
  match?: ChatMatch
}

interface ZoteroPane {
  id: string
  filename: string
}

interface SessionWarnings {
  agentId: string
  warning: string | null
  shellKeyWarning: string[] | null
}

/** Enough information to recreate a tab after the PTY daemon was lost on restart. */
export type SessionLaunchConfig =
  | { type: "terminal" }
  | {
      type: "agent"
      agentId: string
      choice?: LaunchChoice
      workspaceMode: "policy" | "main" | "worktree"
    }
  | { type: "python"; relPath: string }
  | { type: "auto-research" }

/**
 * How an agent tab came back after a restart: resumed on its own conversation,
 * started fresh (nothing saved to resume, or no known id), or a restart that
 * failed, with why. Shown on the tab; not saved across app starts.
 */
export type RestoreOutcome =
  | { outcome: "resumed" }
  | { outcome: "fresh" }
  | { outcome: "failed"; reason: string }

/** A running agent/terminal pane (one tab) attached by `sessionId`. */
export interface SessionPane {
  id: string
  kind: "agent" | "terminal"
  sessionId: string
  label: string
  /** A name chosen by the user, ahead of the transcript title. */
  sessionName?: string
  /** For agents: the worktree-policy outcome surfaced as a kind badge. */
  wsKind?: "branch" | "worktree"
  /** Saved launch configuration used only when the recorded PTY is no longer live. */
  launch?: SessionLaunchConfig
  /** Set when this agent tab was restored after its process was gone. */
  restore?: RestoreOutcome
}

export interface BelowEditorRun {
  sessionId: string
  label: string
  /** Python source used to recreate this terminal when its PTY no longer exists. */
  relPath?: string
}

export interface AgentOption {
  id: string
  label: string
  available: boolean
  executable: string
}

/** Restorable project workspace state, retained only while the app is running. */
export interface CentralPanelRestoreState {
  omittedBuffers?: import("../../-workspaceRecovery").OmittedBuffer[]
  buffers: OpenBuffer[]
  activeRelPath: string | null
  sessions: SessionPane[]
  active: ActiveRef | null
  belowEditorRun: BelowEditorRun | null
  /** Split layout, saved with the open tabs. */
  layout?: SerializedDockview | null
}

export interface CentralPanelController {
  editor: EditorBuffersApi
  sessions: SessionPane[]
  /**
   * Sessions on this server whose program runs on an older PTY daemon (their
   * tabs show a mark): `restartable` ones "Restart them" moves, `staying` ones
   * finish there. Empty for a server without `old-sessions`.
   */
  oldSessions: { restartable: string[]; staying: string[] }
  active: ActiveRef | null
  /** The split layout restored for this project, read once when the panel mounts. */
  initialLayout: SerializedDockview | null
  /** Saved files still reopening after startup (large files); their split is kept for them. */
  restoringRelPaths: string[]
  /** Record the current split layout so it is saved with the open tabs. */
  setLayout: (layout: SerializedDockview) => void
  /** Focus an already-open file tab. */
  selectFile: (relPath: string) => void
  /** Focus a session tab. */
  selectSession: (id: string) => void
  /** Open marimo and Jupyter notebooks, each on its own server. */
  notebooks: NotebookPane[]
  /** Open a notebook file in a notebook tab (starting its server) and focus it. */
  openNotebook: (relPath: string) => void
  selectNotebook: (id: string) => void
  /** Close a notebook tab and stop its server. */
  closeNotebook: (id: string) => void
  /** Read-only Library previews keyed by project, collection and attachment. */
  zoteroTabs: ZoteroPane[]
  openZotero: (file: ProjectZoteroFile) => void
  selectZotero: (id: string) => void
  closeZotero: (id: string) => void
  /** The Past sessions list is available from the project view. */
  showPastSessions: boolean
  showChatSearch: boolean
  showChatHandoff: boolean
  handoffOrigin: Exclude<AgentSessionOrigin, "routine">
  openChatSearch: () => void
  historyTabs: HistoryPane[]
  openPastSessions: () => void
  openSavedChat: (chat: SavedChatTarget) => void
  selectHistory: (id: string) => void
  closeHistory: (id: string) => void
  /** Attach or select an existing live session targeted outside this view. */
  attachSession: (session: Omit<SessionPane, "id">, warnings?: SessionWarnings) => void
  /** Open a file (from the Files panel / quick-open) and make it active. */
  openFile: (relPath: string) => void
  closeFile: (relPath: string) => void
  closeSession: (id: string) => void
  renameSession: (id: string, name: string) => void
  switchSessionMode: (sessionId: string) => Promise<void>
  /** Close whichever tab is currently active (Ctrl+W); a no-op when none is. */
  closeActiveTab: () => void
  openAgent: () => void
  openAgentChooser: () => void
  closeAgentChooser: () => void
  projectId: string
  launchChosenAgent: (
    agentId: string,
    workspaceMode: BuildPlace,
    choice: LaunchChoice,
  ) => Promise<void>
  rememberAgent: (agentId: string, mode: LaunchChoice["sessionMode"]) => void
  agentChooserOpen: boolean
  agentOptions: AgentOption[]
  preferredAgentId: string
  openTerminal: () => void
  openInCentre?: (relPath: string) => void
  /** Take a file's tab out of the right side panel once the file is open here. */
  movePanelTab?: (relPath: string) => void
  onFileRenamed?: (source: string, destination: string) => void
  newFileRequested: boolean
  closeNewFile: () => void
  openNewMarkdown: () => void
  runPython: (destination?: PythonRunDestination) => void
  belowEditorRun: BelowEditorRun | null
  closeBelowEditorRun: () => void
  pendingAgent: boolean
  pendingTerminal: boolean
  pendingPython: boolean
  launchError: string | null
  /** A limit reported by the last agent start (e.g. no access to the paper folder), or null. */
  launchWarning: string | null
  /** Shell key variables removed from the agent just started on Subscription (names only). */
  launchShellKey: { agentId: string; agentLabel: string; variables: string[] } | null
  clearLaunchShellKey: () => void
  latexBuildStatus?: { message: string; log: string } | null
  pdfBuildState?: PdfBuildState | null
  /** Build a saved .tex file as Cmd+S does (status, log, and `onBuilt` after a successful build). */
  buildLatex: (relPath: string) => void
  /** Show a build of a root .tex started elsewhere (e.g. by Start draft) as `buildLatex` shows its own. */
  showLatexBuild: (relPath: string, build: Promise<BuildResult>) => void
}

interface UseCentralPanelArgs {
  client: PiLabTrpcClient
  workspaceId: string
  projectId: string
  /** The view this panel belongs to; agents it starts record it as their origin. */
  origin: AgentSessionOrigin
  settings: EditorSettings
  onSaved?: (relPath: string) => void
  /** After a successful LaTeX build: the built PDF (as returned by `pdf.build`) and the saved source. */
  onBuilt?: (pdfRelPath: string, sourceRelPath: string) => void
  /** A session launched immediately before navigating here (for example from Tasks). */
  initialSession?: Omit<SessionPane, "id"> | null
  /** State retained after temporarily navigating away from this project. */
  initialState?: CentralPanelRestoreState
  onStateChange?: (state: CentralPanelRestoreState) => void
  onBuffersChange?: (buffers: OpenBuffer[]) => void
  retainedBuffers?: RetainedBuffers
}

/**
 * Controller for the project view's central panel: a tab set mixing the editor's
 * open files (top-level tabs) with running agent/terminal sessions, plus a single
 * "active" selector so exactly one pane fills the panel. Composes
 * {@link useEditorBuffers} for files; opens agents via `sessions.start` and plain
 * terminals via `workspaces.spawnTerminal` (both attach by the returned
 * `sessionId`). Lives at the project-view level so the right-sidebar Files panel
 * can drive {@link CentralPanelController.openFile} too.
 */
export function useCentralPanel({
  client,
  workspaceId,
  projectId,
  origin,
  settings,
  onSaved,
  onBuilt,
  initialSession,
  initialState,
  onStateChange,
  onBuffersChange,
  retainedBuffers,
}: UseCentralPanelArgs): CentralPanelController {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const [defaultAgentId, setDefaultAgent, defaultAgentError, defaultAgentPending] =
    useDefaultAgentId()
  const updateMode = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
    }),
  )
  const {
    saved,
    track,
    status: latexBuildStatus,
    pdfBuildState,
  } = useLatexBuild(client, workspaceId, onSaved, onBuilt)
  const editor = useEditorBuffers({
    client,
    workspaceId,
    settings,
    onSaved: saved,
    initialBuffers: initialState?.buffers,
    initialActiveRelPath: initialState?.activeRelPath,
    onBuffersChange,
    retainedBuffers,
  })
  // A just-launched task session opens as a new tab after any restored tabs.
  const initialPane = useRef<SessionPane | null>(
    initialSession
      ? {
          ...initialSession,
          id: `pane-${highestPaneNumber(initialState?.sessions ?? []) + 1}`,
        }
      : null,
  )
  const [sessions, setSessions] = useState<SessionPane[]>(() => [
    ...(initialState?.sessions ?? []),
    ...(initialPane.current ? [initialPane.current] : []),
  ])
  const [belowEditorRun, setBelowEditorRun] = useState<BelowEditorRun | null>(
    () => initialState?.belowEditorRun ?? null,
  )
  const [agentChooserOpen, setAgentChooserOpen] = useState(false)
  const [launchWarning, setLaunchWarning] = useState<string | null>(null)
  const [launchShellKey, setLaunchShellKey] = useState<{
    agentId: string
    agentLabel: string
    variables: string[]
  } | null>(null)
  const clearLaunchShellKey = useCallback(() => setLaunchShellKey(null), [])
  const [initialLayout] = useState<SerializedDockview | null>(() => initialState?.layout ?? null)
  const [layout, setLayout] = useState<SerializedDockview | null>(initialLayout)
  const [restoringRelPaths, setRestoringRelPaths] = useState<string[]>(() =>
    (initialState?.omittedBuffers ?? [])
      .filter((buffer) => !buffer.untitled)
      .map((buffer) => buffer.relPath),
  )
  const [restorationError, setRestorationError] = useState<string | null>(null)
  const belowEditorRunRef = useRef<BelowEditorRun | null>(null)
  belowEditorRunRef.current = belowEditorRun
  const [active, setActive] = useState<ActiveRef | null>(
    () =>
      (initialPane.current ? { type: "session", id: initialPane.current.id } : null) ??
      initialState?.active ??
      null,
  )
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions
  const updateSessions = useCallback((update: (previous: SessionPane[]) => SessionPane[]) => {
    const next = update(sessionsRef.current)
    sessionsRef.current = next
    setSessions(next)
  }, [])
  const idCounter = useRef(highestPaneNumber(sessions))

  // biome-ignore lint/correctness/useExhaustiveDependencies: Buffer changes trigger publication; the synchronous accessor supplies the latest revision.
  useEffect(() => {
    onStateChange?.({
      buffers: editor.bufferAccess.read(),
      activeRelPath: editor.activeRelPath,
      sessions,
      // Only editor files and sessions are restored.
      active: active?.type === "file" || active?.type === "session" ? active : null,
      belowEditorRun,
      layout,
    })
  }, [
    active,
    belowEditorRun,
    layout,
    editor.activeRelPath,
    editor.buffers,
    editor.bufferAccess.read,
    onStateChange,
    sessions,
  ])

  const restoringPaths = useRef(false)
  useEffect(() => {
    if (!workspaceId || restoringPaths.current) return
    const paths = (initialState?.omittedBuffers ?? []).filter((buffer) => !buffer.untitled)
    if (paths.length === 0) return
    restoringPaths.current = true
    let live = true
    void (async () => {
      for (const descriptor of paths) {
        if (!live) return
        await editor.openFile(descriptor.relPath)
        setRestoringRelPaths((current) => current.filter((path) => path !== descriptor.relPath))
      }
      if (live && initialState?.activeRelPath) editor.setActiveRelPath(initialState.activeRelPath)
    })()
    return () => {
      live = false
      restoringPaths.current = false
    }
  }, [workspaceId, initialState, editor.openFile, editor.setActiveRelPath])

  const startSession = useMutation(withLaunchId(trpc.sessions.start.mutationOptions()))
  const agentsQuery = useQuery(trpc.agents.list.queryOptions(undefined, { staleTime: 0 }))
  const projectChoiceQuery = useQuery(
    trpc.agents.projectChoice.queryOptions({ projectId }, { staleTime: 0 }),
  )
  const spawnTerminal = useMutation(trpc.workspaces.spawnTerminal.mutationOptions())
  const runPythonFile = useMutation(trpc.python.runFile.mutationOptions())
  const killTerminal = useMutation(trpc.terminal.kill.mutationOptions())

  // Sessions on an older PTY daemon, and the ones "Restart them" (Settings) moved:
  // an open tab of a moved session attaches to the new session in place.
  const oldSessionsSupported = useServerCapability("old-sessions")
  const pastSessionsSupported = useServerCapability("past-sessions")
  const handoffSupported = useServerCapability("chat-handoff")
  const chatSearchSupported = useServerCapability("chat-search")
  const oldSessions = useQuery(
    trpc.terminal.oldSessions.queryOptions(undefined, {
      enabled: oldSessionsSupported,
      refetchInterval: OLD_SESSIONS_POLL_MS,
    }),
  )
  const moved = oldSessions.data?.moved
  useEffect(() => {
    if (!moved || moved.length === 0) return
    const byOld = new Map(moved.map((move) => [move.from, move]))
    if (sessionsRef.current.some((pane) => byOld.has(pane.sessionId))) {
      updateSessions((previous) =>
        previous.map((pane) => {
          const move = byOld.get(pane.sessionId)
          if (!move) return pane
          return {
            ...pane,
            sessionId: move.to,
            ...(move.outcome ? { restore: { outcome: move.outcome } } : {}),
          }
        }),
      )
    }
    const run = belowEditorRunRef.current
    const runMove = run ? byOld.get(run.sessionId) : undefined
    if (run && runMove) {
      const next = { ...run, sessionId: runMove.to }
      belowEditorRunRef.current = next
      setBelowEditorRun(next)
    }
  }, [moved, updateSessions])

  /** Keep the dock tab and replace only the session, as for a resumed agent. */
  const switchSessionMode = useCallback(
    async (sessionId: string) => {
      const result = await client.chat.switchMode.mutate({ sessionId })
      if (!sessionsRef.current.some((pane) => pane.sessionId === sessionId)) {
        // The user closed the tab before the switch completed.
        if (!sessionsRef.current.some((pane) => pane.sessionId === result.sessionId))
          killTerminal.mutate({ sessionId: result.sessionId })
        return
      }
      updateSessions((previous) =>
        previous.map((pane) =>
          pane.sessionId === sessionId
            ? { ...pane, sessionId: result.sessionId, restore: { outcome: "resumed" } }
            : pane,
        ),
      )
    },
    [client, killTerminal, updateSessions],
  )
  const restorationGeneration = useRef(0)
  useEffect(() => {
    const panes = initialState?.sessions ?? []
    const savedBelowEditorRun = initialState?.belowEditorRun ?? null
    if ((panes.length === 0 && !savedBelowEditorRun) || !workspaceId) return

    const generation = restorationGeneration.current + 1
    restorationGeneration.current = generation
    const createdSessionIds = new Set<string>()
    const isCurrent = (): boolean => restorationGeneration.current === generation
    const reportError = (message: string): void => {
      if (isCurrent()) setRestorationError(message)
    }
    const killUnclaimedSessions = (): void => {
      for (const sessionId of createdSessionIds) {
        void client.terminal.kill.mutate({ sessionId }).catch((error: unknown) => {
          console.warn("Could not stop an unclaimed restored terminal", sessionId, error)
        })
      }
      createdSessionIds.clear()
    }

    // Asked once, and only when an agent tab needs it: an older server does not
    // restart agents, and its tabs start fresh as before.
    let restartSupport: Promise<boolean> | null = null
    const serverRestarts = (): Promise<boolean> => {
      restartSupport ??= client.server.hello
        .query()
        .then((hello) => hello.capabilities.includes("agent-resume"))
      return restartSupport
    }
    /** Sessions "Restart them" moved on this server; none from a server without `old-sessions`. */
    const serverMoves = async (): Promise<{ from: string; to: string }[]> => {
      const hello = await client.server.hello.query()
      if (!hello.capabilities.includes("old-sessions")) return []
      return (await client.terminal.oldSessions.query()).moved
    }
    /**
     * Attach an agent tab to what the server did with its agent at start; null
     * when the agent was not running before the restart, so the tab closes and
     * nothing starts. Sessions found here are the server's: a superseded
     * restore never kills them, and the next restore finds them again.
     */
    const restoredAgent = async (pane: SessionPane): Promise<SessionPane | null> => {
      let result = await client.sessions.restored.query({ sessionId: pane.sessionId })
      // Not restarted yet (the server has not reconnected to a daemon that
      // crashed, or a daemon does not answer): ask again while this restore is current.
      while (result.outcome === "pending" && isCurrent()) {
        await new Promise((resolve) => setTimeout(resolve, RESTORE_PENDING_POLL_MS))
        result = await client.sessions.restored.query({ sessionId: pane.sessionId })
      }
      if (result.outcome === "pending") return pane
      if (result.outcome === "none") return null
      if (result.outcome === "running") return { ...pane, sessionId: result.sessionId }
      if (result.outcome === "failed") {
        return { ...pane, restore: { outcome: "failed", reason: result.reason } }
      }
      return {
        ...pane,
        sessionId: result.sessionId,
        ...(result.kind ? { wsKind: result.kind } : {}),
        restore: { outcome: result.outcome },
      }
    }

    void client.terminal.list
      .query()
      .then(async (liveSessions) => {
        const liveIds = new Set(
          liveSessions.filter((session) => session.alive).map((session) => session.id),
        )
        // Sessions "Restart them" moved while this project was closed: attach, do not start again.
        const movedTo = new Map((await serverMoves()).map((move) => [move.from, move.to] as const))
        const restorePane = async (pane: SessionPane): Promise<SessionPane | null> => {
          if (liveIds.has(pane.sessionId)) return pane
          const to = movedTo.get(pane.sessionId)
          if (to !== undefined && liveIds.has(to)) return { ...pane, sessionId: to }
          if (!pane.launch) {
            // A session attached from Tasks has no local launch settings. The server owns the replacement id.
            if (pane.kind === "agent" && (await serverRestarts())) return restoredAgent(pane)
            reportError(
              `Could not restore ${pane.label}: its saved launch configuration is unavailable.`,
            )
            return null
          }
          if (
            (pane.launch.type === "agent" || pane.launch.type === "auto-research") &&
            (await serverRestarts())
          ) {
            return restoredAgent(pane)
          }

          if (pane.launch.type === "terminal") {
            const result = await client.workspaces.spawnTerminal.mutate({
              workspaceId,
              cols: 80,
              rows: 24,
            })
            createdSessionIds.add(result.sessionId)
            return { ...pane, sessionId: result.sessionId }
          }
          if (pane.launch.type === "python") {
            const result = await client.python.runFile.mutate({
              workspaceId,
              relPath: pane.launch.relPath,
              cols: 80,
              rows: 24,
            })
            createdSessionIds.add(result.sessionId)
            return { ...pane, sessionId: result.sessionId }
          }
          if (pane.launch.type === "auto-research") {
            const result = await startOnce((launchId) =>
              client.sessions.startAutoResearch.mutate({ projectId, launchId }),
            )
            createdSessionIds.add(result.sessionId)
            return {
              ...pane,
              sessionId: result.sessionId,
              wsKind: result.kind,
              restore: { outcome: "fresh" },
            }
          }
          const { agentId, workspaceMode, choice } = pane.launch
          const result = await startOnce((launchId) =>
            client.sessions.start.mutate({
              projectId,
              origin,
              agentId,
              workspaceMode,
              launchId,
              ...choice,
              rememberPermission: false,
            }),
          )
          createdSessionIds.add(result.sessionId)
          if (result.warning && isCurrent()) setLaunchWarning(result.warning)
          return {
            ...pane,
            sessionId: result.sessionId,
            wsKind: result.kind,
            restore: { outcome: "fresh" },
          }
        }
        const restored = await Promise.all(
          panes.map((pane) =>
            restorePane(pane).catch((error: unknown) => {
              reportError(
                `Could not restore ${pane.label}: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              )
              return null
            }),
          ),
        )
        const available = restored.filter((pane): pane is SessionPane => pane !== null)
        let nextBelowEditorRun = savedBelowEditorRun
        const runMovedTo = savedBelowEditorRun
          ? movedTo.get(savedBelowEditorRun.sessionId)
          : undefined
        if (savedBelowEditorRun && runMovedTo !== undefined && liveIds.has(runMovedTo)) {
          nextBelowEditorRun = { ...savedBelowEditorRun, sessionId: runMovedTo }
        } else if (savedBelowEditorRun && !liveIds.has(savedBelowEditorRun.sessionId)) {
          if (savedBelowEditorRun.relPath) {
            await client.python.runFile
              .mutate({
                workspaceId,
                relPath: savedBelowEditorRun.relPath,
                cols: 80,
                rows: 24,
              })
              .then((result) => {
                createdSessionIds.add(result.sessionId)
                nextBelowEditorRun = { ...savedBelowEditorRun, sessionId: result.sessionId }
              })
              .catch((error: unknown) => {
                nextBelowEditorRun = null
                reportError(
                  `Could not restore ${savedBelowEditorRun.label}: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                )
              })
          } else {
            nextBelowEditorRun = null
            reportError(
              `Could not restore ${savedBelowEditorRun.label}: its saved launch configuration is unavailable.`,
            )
          }
        }
        if (!isCurrent()) {
          killUnclaimedSessions()
          return
        }
        const originalById = new Map(panes.map((pane) => [pane.id, pane]))
        const restoredById = new Map(available.map((pane) => [pane.id, pane]))
        const next = sessionsRef.current.flatMap((pane) => {
          const original = originalById.get(pane.id)
          if (!original || original.sessionId !== pane.sessionId) return [pane]
          const restored = restoredById.get(pane.id)
          // Keep edits made while the server was resolving the saved session.
          return restored ? [{ ...restored, sessionName: pane.sessionName }] : []
        })
        sessionsRef.current = next
        setSessions(next)
        if (belowEditorRunRef.current === savedBelowEditorRun) {
          belowEditorRunRef.current = nextBelowEditorRun
          setBelowEditorRun(nextBelowEditorRun)
        }
        for (const pane of next) createdSessionIds.delete(pane.sessionId)
        if (belowEditorRunRef.current) createdSessionIds.delete(belowEditorRunRef.current.sessionId)
        killUnclaimedSessions()
        setActive((current) => {
          if (current?.type !== "session") return current
          return next.some((pane) => pane.id === current.id) ? current : null
        })
      })
      .catch((error: unknown) => {
        reportError(
          `Could not restore terminal and agent tabs: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        killUnclaimedSessions()
      })
    return () => {
      if (isCurrent()) restorationGeneration.current += 1
      killUnclaimedSessions()
    }
  }, [client, initialState?.belowEditorRun, initialState?.sessions, origin, projectId, workspaceId])

  const selectFile = useCallback(
    (relPath: string) => {
      editor.setActiveRelPath(relPath)
      setActive({ type: "file", relPath })
    },
    [editor],
  )

  const selectSession = useCallback((id: string) => setActive({ type: "session", id }), [])

  const openFile = useCallback(
    (relPath: string) => {
      void editor.openFile(relPath)
      setActive({ type: "file", relPath })
    },
    [editor],
  )

  const closeFile = useCallback(
    (relPath: string) => {
      editor.closeFile(relPath)
      setActive((cur) => {
        if (cur?.type !== "file" || cur.relPath !== relPath) return cur
        // Mirror the editor's own fallback: focus the last remaining buffer (or
        // the launcher when none are left), not always the launcher.
        const next = editor.bufferAccess
          .read()
          .filter((buffer) => buffer.relPath !== relPath)
          .at(-1)
        return next ? { type: "file", relPath: next.relPath } : null
      })
    },
    [editor],
  )

  const closeSession = useCallback(
    (id: string) => {
      const closing = sessionsRef.current.find((session) => session.id === id)
      // A failed restart left no process to stop.
      if (closing && closing.restore?.outcome !== "failed") {
        killTerminal.mutate({ sessionId: closing.sessionId })
      }
      sessionsRef.current = sessionsRef.current.filter((session) => session.id !== id)
      setSessions(sessionsRef.current)
      setActive((cur) => (cur?.type === "session" && cur.id === id ? null : cur))
    },
    [killTerminal],
  )

  const renameSession = useCallback(
    (id: string, name: string) => {
      updateSessions((panes) =>
        panes.map((pane) => (pane.id === id ? { ...pane, sessionName: name } : pane)),
      )
    },
    [updateSessions],
  )

  const notebookTabs = useNotebookTabs(client, workspaceId)
  const openNotebookTab = notebookTabs.open
  const closeNotebookTab = notebookTabs.close
  const openNotebook = useCallback(
    (relPath: string) => setActive({ type: "notebook", id: openNotebookTab(relPath) }),
    [openNotebookTab],
  )
  const selectNotebook = useCallback((id: string) => setActive({ type: "notebook", id }), [])
  const closeNotebook = useCallback(
    (id: string) => {
      closeNotebookTab(id)
      setActive((cur) => (cur?.type === "notebook" && cur.id === id ? null : cur))
    },
    [closeNotebookTab],
  )

  const [zoteroTabs, setZoteroTabs] = useState<ZoteroPane[]>([])
  const selectZotero = useCallback((id: string) => setActive({ type: "zotero", id }), [])
  const openZotero = useCallback(
    (file: ProjectZoteroFile) => {
      const id = projectZoteroItemId(projectId, file.path)
      const pane = { id, filename: file.filename }
      setZoteroTabs((tabs) =>
        tabs.some((tab) => tab.id === id)
          ? tabs.map((tab) => (tab.id === id ? pane : tab))
          : [...tabs, pane],
      )
      selectZotero(id)
    },
    [projectId, selectZotero],
  )
  const closeZotero = useCallback((id: string) => {
    setZoteroTabs((tabs) => tabs.filter((tab) => tab.id !== id))
    setActive((cur) => (cur?.type === "zotero" && cur.id === id ? null : cur))
  }, [])

  const historyRequest = useRef(0)
  const [historyTabs, setHistoryTabs] = useState<HistoryPane[]>([])
  const selectHistory = useCallback((id: string) => setActive({ type: "history", id }), [])
  const openHistory = useCallback(
    (pane: HistoryPane) => {
      setHistoryTabs((tabs) =>
        tabs.some((tab) => tab.id === pane.id)
          ? tabs.map((tab) => (tab.id === pane.id ? pane : tab))
          : [...tabs, pane],
      )
      selectHistory(pane.id)
    },
    [selectHistory],
  )
  const openPastSessions = useCallback(() => {
    // Choosing the list again while it is already visible won't remount its query.
    void queryClient.invalidateQueries({ queryKey: trpc.chat.pastSessions.queryKey({ projectId }) })
    openHistory({ id: "list", chat: null })
  }, [openHistory, projectId, queryClient, trpc])
  const openChatSearch = useCallback(() => {
    openHistory({ id: "list", chat: null, focusSearch: ++historyRequest.current })
  }, [openHistory])
  const openSavedChat = useCallback(
    ({ chatId, title, itemId, commandSnippet }: SavedChatTarget) =>
      openHistory({
        id: `chat:${chatId}`,
        chat: { chatId, title },
        match: itemId ? { itemId, commandSnippet, request: ++historyRequest.current } : undefined,
      }),
    [openHistory],
  )
  const closeHistory = useCallback((id: string) => {
    setHistoryTabs((tabs) => tabs.filter((tab) => tab.id !== id))
    setActive((cur) => (cur?.type === "history" && cur.id === id ? null : cur))
  }, [])

  // Close the active tab (bound to Ctrl+W in the project view). Routes to the same
  // close path the tab's "x" button uses; no-op when nothing is active.
  const closeActiveTab = useCallback(() => {
    if (!active) return
    if (active.type === "file") closeFile(active.relPath)
    else if (active.type === "notebook") closeNotebook(active.id)
    else if (active.type === "history") closeHistory(active.id)
    else if (active.type === "zotero") closeZotero(active.id)
    else closeSession(active.id)
  }, [active, closeFile, closeHistory, closeNotebook, closeSession, closeZotero])

  // Monotonic pane ids (no Math.random / Date.now needed for uniqueness).
  const nextPaneId = useCallback(() => {
    idCounter.current += 1
    return `pane-${idCounter.current}`
  }, [])

  const attachSession = useCallback(
    (session: Omit<SessionPane, "id">, warnings?: SessionWarnings) => {
      if (warnings) {
        setLaunchWarning(warnings.warning)
        setLaunchShellKey(
          warnings.shellKeyWarning
            ? {
                agentId: warnings.agentId,
                agentLabel: session.label,
                variables: warnings.shellKeyWarning,
              }
            : null,
        )
      }
      const existing = sessionsRef.current.find((pane) => pane.sessionId === session.sessionId)
      if (existing) {
        setActive({ type: "session", id: existing.id })
        return
      }
      const pane = { ...session, id: nextPaneId() }
      sessionsRef.current = [...sessionsRef.current, pane]
      setSessions(sessionsRef.current)
      setActive({ type: "session", id: pane.id })
    },
    [nextPaneId],
  )

  // Sessions the `pilab` command started get a tab. It opens in the background,
  // so the user's typing does not move to it; it is shown only when no tab is open.
  const tabRequestsSupported = useServerCapability("tab-requests")
  const requestedTabs = useRef(new Set<string>())
  useEffect(() => {
    if (!tabRequestsSupported || origin !== "project" || !workspaceId) return
    const subscription = client.sessions.tabRequests.subscribe(
      { projectId },
      {
        onData: (requests) => {
          for (const request of requests) {
            if (requestedTabs.current.has(request.sessionId)) continue
            requestedTabs.current.add(request.sessionId)
            if (sessionsRef.current.some((pane) => pane.sessionId === request.sessionId)) continue
            const id = nextPaneId()
            const workspaceMode = request.wsKind === "worktree" ? "worktree" : "main"
            updateSessions((panes) => [
              ...panes,
              {
                id,
                kind: request.agentId === null ? "terminal" : "agent",
                sessionId: request.sessionId,
                label: request.label,
                ...(request.wsKind === null ? {} : { wsKind: request.wsKind }),
                launch:
                  request.agentId === null
                    ? { type: "terminal" }
                    : { type: "agent", agentId: request.agentId, workspaceMode },
              },
            ])
            setActive((current) => current ?? { type: "session", id })
          }
        },
        onError: (error) =>
          setRestorationError(`Could not show sessions opened with pilab: ${error.message}`),
      },
    )
    return () => subscription.unsubscribe()
  }, [client, nextPaneId, origin, projectId, tabRequestsSupported, updateSessions, workspaceId])

  const launchChosenAgent = useCallback(
    async (agentId: string, workspaceMode: BuildPlace, choice: LaunchChoice) => {
      setAgentChooserOpen(false)
      const option = agentsQuery.data?.find((agent) => agent.id === agentId)
      await startSession.mutateAsync(
        { projectId, origin, agentId, workspaceMode, ...choice },
        {
          onSuccess: (result) => {
            setLaunchWarning(result.warning)
            setLaunchShellKey(
              result.shellKeyWarning
                ? {
                    agentId,
                    agentLabel: option?.label ?? agentId,
                    variables: result.shellKeyWarning,
                  }
                : null,
            )
            const id = nextPaneId()
            updateSessions((prev) => [
              ...prev,
              {
                id,
                kind: "agent",
                sessionId: result.sessionId,
                label: option?.label ?? "Agent",
                wsKind: result.kind,
                launch: { type: "agent", agentId, workspaceMode, choice },
              },
            ])
            setActive({ type: "session", id })
          },
        },
      )
    },
    [agentsQuery.data, origin, projectId, startSession, nextPaneId, updateSessions],
  )

  const openAgentChooser = useCallback(() => setAgentChooserOpen(true), [])
  const closeAgentChooser = useCallback(() => setAgentChooserOpen(false), [])
  const openTerminal = useCallback(() => {
    spawnTerminal.mutate(
      { workspaceId, cols: 80, rows: 24 },
      {
        onSuccess: (result) => {
          const id = nextPaneId()
          updateSessions((prev) => [
            ...prev,
            {
              id,
              kind: "terminal",
              sessionId: result.sessionId,
              label: "Terminal",
              launch: { type: "terminal" },
            },
          ])
          setActive({ type: "session", id })
        },
      },
    )
  }, [workspaceId, spawnTerminal, nextPaneId, updateSessions])

  const [newFileRequested, setNewFileRequested] = useState(false)
  const openNewMarkdown = useCallback(() => setNewFileRequested(true), [])

  const runPython = useCallback(
    (override?: PythonRunDestination) => {
      const relPath = editor.active?.relPath
      if (!relPath || !/\.pyi?$/i.test(relPath)) return
      const destination = override ?? settings.pythonRunDestination ?? "central"
      void editor.saveFile(relPath).then((saved) => {
        if (!saved) return
        runPythonFile.mutate(
          { workspaceId, relPath, cols: 80, rows: 24 },
          {
            onSuccess: (result) => {
              if (destination === "below-editor") {
                const previous = belowEditorRunRef.current
                const next = {
                  sessionId: result.sessionId,
                  label: `Run ${relPath.split("/").at(-1) ?? relPath}`,
                  relPath,
                }
                belowEditorRunRef.current = next
                setBelowEditorRun(next)
                if (previous && previous.sessionId !== result.sessionId) {
                  killTerminal.mutate({ sessionId: previous.sessionId })
                }
                return
              }
              const id = nextPaneId()
              updateSessions((prev) => [
                ...prev,
                {
                  id,
                  kind: "terminal",
                  sessionId: result.sessionId,
                  label: `Run ${relPath.split("/").at(-1) ?? relPath}`,
                  launch: { type: "python", relPath },
                },
              ])
              setActive({ type: "session", id })
            },
          },
        )
      })
    },
    [
      editor,
      killTerminal,
      nextPaneId,
      runPythonFile,
      settings.pythonRunDestination,
      workspaceId,
      updateSessions,
    ],
  )

  const closeBelowEditorRun = useCallback(() => {
    const current = belowEditorRunRef.current
    if (!current) return
    belowEditorRunRef.current = null
    setBelowEditorRun(null)
    killTerminal.mutate({ sessionId: current.sessionId })
  }, [killTerminal])

  return {
    latexBuildStatus,
    pdfBuildState,
    buildLatex: saved,
    showLatexBuild: track,
    editor,
    sessions,
    active,
    initialLayout,
    restoringRelPaths,
    setLayout,
    selectFile,
    selectSession,
    notebooks: notebookTabs.notebooks,
    openNotebook,
    selectNotebook,
    closeNotebook,
    zoteroTabs,
    openZotero,
    selectZotero,
    closeZotero,
    showPastSessions: origin === "project" && pastSessionsSupported,
    handoffOrigin: origin === "routine" ? "project" : origin,
    showChatHandoff: pastSessionsSupported && handoffSupported,
    showChatSearch: origin === "project" && pastSessionsSupported && chatSearchSupported,
    openChatSearch,
    historyTabs,
    openPastSessions,
    openSavedChat,
    selectHistory,
    closeHistory,
    attachSession,
    openFile,
    closeFile,
    closeSession,
    renameSession,
    switchSessionMode,
    closeActiveTab,
    projectId,
    openAgent: openAgentChooser,
    openAgentChooser,
    closeAgentChooser,
    launchChosenAgent,
    rememberAgent: (agentId, mode) => {
      void setDefaultAgent(agentId)
      if (mode) updateMode.mutate({ structuredChat: mode === "chat" })
    },
    agentChooserOpen,
    agentOptions: agentsQuery.data ?? [],
    oldSessions: {
      restartable: oldSessions.data?.restartable ?? [],
      staying: oldSessions.data?.staying ?? [],
    },
    preferredAgentId: projectChoiceQuery.data?.agentId ?? resolveLaunchAgentId(defaultAgentId),
    openTerminal,
    newFileRequested,
    closeNewFile: () => setNewFileRequested(false),
    openNewMarkdown,
    runPython,
    belowEditorRun,
    closeBelowEditorRun,
    pendingAgent:
      defaultAgentPending ||
      updateMode.isPending ||
      startSession.isPending ||
      agentsQuery.isPending ||
      projectChoiceQuery.isPending,
    pendingTerminal: spawnTerminal.isPending,
    pendingPython: runPythonFile.isPending,
    launchWarning,
    launchShellKey,
    clearLaunchShellKey,
    launchError:
      restorationError ??
      defaultAgentError ??
      updateMode.error?.message ??
      startSession.error?.message ??
      agentsQuery.error?.message ??
      projectChoiceQuery.error?.message ??
      spawnTerminal.error?.message ??
      runPythonFile.error?.message ??
      killTerminal.error?.message ??
      null,
  }
}

function highestPaneNumber(sessions: SessionPane[]): number {
  return sessions.reduce((highest, session) => {
    const match = /^pane-(\d+)$/.exec(session.id)
    return match ? Math.max(highest, Number(match[1])) : highest
  }, 0)
}
