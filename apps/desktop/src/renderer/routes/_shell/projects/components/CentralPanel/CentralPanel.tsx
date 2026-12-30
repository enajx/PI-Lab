import type { EditorSettings } from "@pi-lab/local-db/editor-settings"
import { isMarimoNotebookSource } from "@pi-lab/shared/analysis/file-kind"
import { cn } from "@pi-lab/ui"
import { useQueryClient } from "@tanstack/react-query"
import type { AddPanelPositionOptions } from "dockview-react"
import {
  Bot,
  FileText,
  History,
  NotebookPen,
  PanelLeft,
  PanelLeftOpen,
  PanelRight,
  Play,
  TerminalSquare,
  X,
} from "lucide-react"
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import type { PastSession, StartSessionResult } from "../../../../../../shared/clientApi"
import { AgentSessionView } from "../../../../../Chat/AgentSessionView"
import { ContinueWithDialog } from "../../../../../Chat/ContinueWithDialog"
import { PastSessions, SavedChatView } from "../../../../../Chat/PastSessions"
import { ShowInTasksButton } from "../../../../../Chat/ShowInTasksButton"
import { AddPaneMenu } from "../../../../../components/AddPaneMenu"
import { AgentStart } from "../../../../../components/AgentStart"
import { EdgeResizeHandle } from "../../../../../components/EdgeResizeHandle"
import { HtmlPreview, isHtmlPath } from "../../../../../components/HtmlPreview"
import { ShellKeyStartNotice } from "../../../../../components/ShellKeyWarning/ShellKeyWarning"
import { WindowFooterSlot } from "../../../../../components/WindowFooterSlot"
import { keepTabInside, useWindowFocus } from "../../../../../components/windowFocus"
import { CodeMirrorBuffer } from "../../../../../Editor/components/CodeMirrorBuffer"
import { EditorSettingsMenu } from "../../../../../Editor/components/EditorSettingsMenu"
import { EditorStatusBar } from "../../../../../Editor/components/EditorStatusBar"
import type {
  PdfLocation,
  SourceLocation,
} from "../../../../../Editor/components/PdfViewer/PdfViewer"
import { QuickOpen } from "../../../../../Editor/components/QuickOpen"
import type { EditorBuffersApi } from "../../../../../Editor/hooks/useEditorBuffers"
import { isPythonPath } from "../../../../../Editor/utils/pythonDiagnostics"
import { rejectedReadMessage } from "../../../../../Editor/utils/rejectedRead"
import { useWatchScroll, WatchButton } from "../../../../../Editor/WatchButton"
import { useTranslate } from "../../../../../i18n/language"
import { useMachineScope } from "../../../../../machines/machines"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import {
  FILES_PANEL_MAX_WIDTH,
  FILES_PANEL_MIN_WIDTH,
  useFilesPanelWidth,
} from "../../../../../preferences/preferences"
import { registerCloseTabHandler } from "../../../../../shortcuts/closeTab"
import { overlayIsOpen } from "../../../../../shortcuts/keyGuards"
import { eventMatchesShortcut } from "../../../../../shortcuts/shortcuts"
import { Terminal } from "../../../../../Terminal"
import type { PiLabTrpcClient } from "../../../../../trpc/client"
import { startOnce } from "../../../../../trpc/launch"
import { useServerCapability } from "../../../../../trpc/serverCapabilities"
import { FileTab } from "../../../science/components/ScienceLibrary/components/LibraryViewer/LibraryViewer"
import { moveEditorFile } from "../../-workspaceEditorOperations"
import { FileNameForm } from "../FileNameForm"
import { KindBadge } from "../KindBadge"
import { FilesPanel } from "../RightSidebar/components/FilesPanel"
import { type DockItem, fileItemId, SplitDock, type SplitDockHandle } from "../SplitDock/SplitDock"
import { AgentChoices, MissingAgentHelp } from "./AgentChoices"
import { CloseFilePrompt, useCloseFilePrompt } from "./CloseFilePrompt"
import { CloseSessionPrompt, useCloseSessionPrompt } from "./CloseSessionPrompt"
import { CollapsibleSection } from "./CollapsibleSection"
import { NotebookSurface } from "./NotebookSurface"
import { useNewSessionShortcut, useOpenNewSession } from "./newSessionShortcut"
import { pdfBesideSource } from "./pdfBesideSource"
import { OldVersionMark, RestoreBadge, ResumeFailed } from "./RestoreOutcome"
import { sessionTitleKey, useSessionRequest } from "./SessionRow"
import { type SessionTabActions, useTabMenu } from "./TabMenu"
import type { CentralPanelController, SessionPane } from "./useCentralPanel"

/** A new Run tab per run, so each run is placed below the split of the file that ran. */
function runItemId(sessionId: string): string {
  return `run:${sessionId}`
}
const IS_MAC = /Mac/.test(navigator.platform)

const PdfViewer = lazy(() =>
  import("../../../../../Editor/components/PdfViewer/PdfViewer").then((module) => ({
    default: module.PdfViewer,
  })),
)

/** The LaTeX Editor's use of the left column: a collapsible Files section with extra content below it. */
export interface CentralPanelLeftColumn {
  /** Shown below the Files section (the paper outline). */
  bottom: ReactNode
  /** Whether the Files section is expanded (state kept by the caller). */
  filesOpen: boolean
  onFilesOpenChange: (open: boolean) => void
}

interface CentralPanelProps {
  controller: CentralPanelController
  /** Heading of the empty-state launcher, e.g. "Start agents" in Analysis. */
  launcherTitle: string
  /** App-wide tRPC client for the terminal panes' observable subscriptions. */
  client: PiLabTrpcClient
  /** Main-checkout workspace — drives quick-open search + file reads. */
  workspaceId: string
  openFileFinder: boolean
  onFileFinderOpened: () => void
  /** Project name used by the contextual fuzzy-search scope label. */
  projectName?: string
  settings: EditorSettings
  gitAvailable?: boolean
  onUpdateEditorSettings: (patch: Partial<EditorSettings>) => void
  /** When the right sidebar is collapsed, the panel toolbar shows a button to
   * bring it back (the sidebar isn't mounted to host its own expand affordance). */
  rightSidebarCollapsed: boolean
  onExpandRightSidebar: () => void
  /** Whether this project shows the left Files column (per-project state owned by the route). */
  filesPanelOpen: boolean
  onFilesPanelOpenChange: (open: boolean) => void
  /**
   * Pin a `.md` file as a right-sidebar panel. Threaded down to the left Files
   * panel's tree so its right-click "Pin as panel" entry works in this layout too
   * (the right-sidebar Files tab is hidden while the left panel is on).
   */
  onPinFile?: (relPath: string) => void
  onSetMainFile?: (relPath: string) => void
  /** Open a data file in the Analysis view, from the file tree's menu. */
  onOpenInAnalysis?: (relPath: string) => void
  onSaveUntitled?: (relPath: string) => void
  /** LaTeX Editor layout: open PDFs to the right of the LaTeX source. */
  pdfBesideSource?: boolean
  /** Open a source file at a position (the LaTeX Editor outline); a new nonce repeats the jump. */
  sourceRequest?: (SourceLocation & { nonce: number }) | null
  /** LaTeX Editor layout of the left column; the project view leaves it out. */
  leftColumn?: CentralPanelLeftColumn
  /**
   * The LaTeX Editor's status bar items (Sync status, output folder, paper folder); the project view leaves
   * it out. With it, the status bar shows even when no tab is focused.
   */
  paperFolderItem?: ReactNode
  /**
   * The panel is kept mounted but not shown (the Analysis and Tasks Sessions tab
   * while another tab shows or the panel is collapsed, so notebook pages and
   * terminals stay loaded). Its keyboard shortcuts are off.
   */
  hidden?: boolean
  /** Shown at the start of the toolbar's free middle space (the Sessions panel's title). */
  toolbarTitle?: ReactNode
  /** Shown at the end of the toolbar (the Sessions panel's collapse button). */
  toolbarEnd?: ReactNode
  /**
   * Drawn inside another card (the Sessions tab of the Analysis and Tasks right
   * panel): no rounded border of its own.
   */
  frameless?: boolean
  /** Leave out the shared toolbar row (Analysis's Sessions card, whose view header has these actions). */
  hideToolbar?: boolean
}

/**
 * The project view's central panel. A single bounded slot that holds whatever the user opens — a running
 * agent, a plain terminal, or a file in the built-in editor — with a tab strip
 * (agents, terminals, and open files as peer tabs) and a "+" launcher. Exactly
 * one pane fills the panel; the file tree lives in the right sidebar (or, when
 * the left Files panel is toggled on, in a column down the left of this panel)
 * and opens files here via the controller.
 */
export function CentralPanel({
  controller,
  launcherTitle,
  client,
  workspaceId,
  openFileFinder,
  onFileFinderOpened,
  projectName,
  settings,
  gitAvailable,
  onUpdateEditorSettings,
  rightSidebarCollapsed,
  onExpandRightSidebar,
  filesPanelOpen: showFilesPanel,
  onFilesPanelOpenChange: setShowFilesPanel,
  onPinFile,
  onSetMainFile,
  onOpenInAnalysis,
  onSaveUntitled,
  pdfBesideSource: placePdfBesideSource,
  sourceRequest,
  leftColumn,
  paperFolderItem,
  hidden,
  toolbarTitle,
  toolbarEnd,
  frameless,
  hideToolbar,
}: CentralPanelProps) {
  const t = useTranslate()
  const onAnotherMachine = useMachineScope() !== null
  const { editor, sessions, active } = controller
  const [handoff, setHandoff] = useState<PastSession | null>(null)
  const continueWith = controller.showChatHandoff ? setHandoff : undefined
  const attach = (
    { agentId, agentLabel }: Pick<PastSession, "agentId" | "agentLabel">,
    result: StartSessionResult,
  ) =>
    controller.attachSession(
      {
        kind: "agent",
        sessionId: result.sessionId,
        label: agentLabel,
        wsKind: result.kind,
        launch: {
          type: "agent",
          agentId,
          workspaceMode: result.kind === "worktree" ? "worktree" : "main",
        },
      },
      { agentId, warning: result.warning, shellKeyWarning: result.shellKeyWarning },
    )

  const forkSupported = useServerCapability("chat-fork")
  const [sessionChats, setSessionChats] = useState<Record<string, PastSession>>({})
  const [forkError, setForkError] = useState<string | null>(null)
  const [forkPending, setForkPending] = useState(false)
  const forkInFlight = useRef(false)
  const cache = useQueryClient()
  const onSessionChat = useCallback(
    (sessionId: string, chat: PastSession | null) => {
      cache.setQueryData(sessionTitleKey(sessionId), chat?.title ?? null)
      setSessionChats((previous) => {
        const old = previous[sessionId]
        if (chat && old?.chatId === chat.chatId && old.title === chat.title) return previous
        if (!chat && !old) return previous
        const next = { ...previous }
        if (chat) next[sessionId] = chat
        else delete next[sessionId]
        return next
      })
    },
    [cache],
  )
  useEffect(() => {
    setSessionChats((previous) => {
      const ids = new Set(sessions.map((session) => session.sessionId))
      const entries = Object.entries(previous).filter(([id]) => ids.has(id))
      return entries.length === Object.keys(previous).length
        ? previous
        : Object.fromEntries(entries)
    })
  }, [sessions])
  const sessionLabel = (pane: SessionPane): string =>
    pane.sessionName ?? sessionChats[pane.sessionId]?.title ?? pane.label
  const forkSession = (pane: SessionPane, chat: PastSession): void => {
    if (forkInFlight.current) return
    forkInFlight.current = true
    setForkPending(true)
    setForkError(null)
    void startOnce((launchId) =>
      client.chat.forkSession.mutate({ chatId: chat.chatId, sessionId: pane.sessionId, launchId }),
    )
      .then((result) => attach(chat, result))
      .catch((error: unknown) =>
        setForkError(error instanceof Error ? error.message : String(error)),
      )
      .finally(() => {
        forkInFlight.current = false
        setForkPending(false)
      })
  }

  const forkAction = (pane: SessionPane): (() => void) | undefined => {
    const chat = sessionChats[pane.sessionId]
    if (!forkSupported || forkPending || !chat || pane.restore?.outcome === "failed") return
    return () => forkSession(pane, chat)
  }

  const [quickOpen, setQuickOpen] = useState(false)
  const [filesWidth, setFilesWidth] = useFilesPanelWidth()
  const runDestination = settings.pythonRunDestination ?? "central"

  // The project view keeps an early ⌘F request while the workspace loads.
  useLayoutEffect(() => {
    if (!openFileFinder) return
    setQuickOpen(true)
    onFileFinderOpened()
  }, [openFileFinder, onFileFinderOpened])

  // The Run tab is not a controller tab, so the panel tracks when it has focus. Any
  // controller focus change (another tab selected or opened) moves focus off it.
  const [runFocused, setRunFocused] = useState(false)
  const [layoutRestoreError, setLayoutRestoreError] = useState<string | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reset whenever the controller's focus changes.
  useEffect(() => setRunFocused(false), [active])
  const belowEditorRun = controller.belowEditorRun
  const runFocusedNow = runFocused && belowEditorRun !== null

  // Tab × closes a file tab, asking first when it has unsaved changes.
  const [renameSource, setRenameSource] = useState<string | null>(null)
  const fileNameForm = (
    <FileNameForm
      projectId={controller.projectId}
      workspaceId={workspaceId}
      source={renameSource}
      editorTabs={{ tabs: editor.tabs, closeFile: controller.closeFile }}
      onCancel={() => {
        setRenameSource(null)
        controller.closeNewFile()
      }}
      onComplete={(path) => {
        if (renameSource) {
          moveEditorFile(controller, renameSource, path)
          controller.onFileRenamed?.(renameSource, path)
        } else {
          const open = controller.openInCentre ?? controller.openFile
          open(path)
        }
        controller.closeNewFile()
        setRenameSource(null)
      }}
    />
  )

  const closeFilePrompt = useCloseFilePrompt({ controller, onSaveUntitled })
  const editorError = editor.error ?? closeFilePrompt.prompt?.error
  const closeSessionPrompt = useCloseSessionPrompt()
  // Closing a notebook tab stops its server and loses edits not saved in the page.
  const requestCloseNotebook = (id: string): void => {
    const notebook = controller.notebooks.find((pane) => pane.id === id)
    if (!notebook) return
    closeSessionPrompt.requestClose({
      kind: "notebook",
      label: basename(notebook.relPath),
      close: () => controller.closeNotebook(id),
    })
  }

  const requestCloseSession = (session: SessionPane): void => {
    closeSessionPrompt.requestClose({
      kind: session.kind,
      label: sessionLabel(session),
      close: () => controller.closeSession(session.id),
    })
  }

  useSessionRequest(controller, requestCloseSession, forkSession)

  // Ctrl+W and macOS Cmd+W (from the native menu) close the active tab: a dirty
  // file, an agent, a terminal or the Run tab asks first. Returns false when no
  // tab is active, so Cmd+W does nothing; it never hides the app.
  const closeActiveTabRef = useRef<() => boolean>(() => false)
  closeActiveTabRef.current = () => {
    if (hidden) return false
    // A close prompt is already asking: the shortcut does nothing more.
    if (closeFilePrompt.prompt || closeSessionPrompt.prompt) return true
    if (runFocusedNow && belowEditorRun) {
      closeSessionPrompt.requestClose({
        kind: "terminal",
        label: belowEditorRun.label,
        close: controller.closeBelowEditorRun,
      })
      return true
    }
    if (active?.type === "file") {
      closeFilePrompt.requestClose(active.relPath)
      return true
    }
    if (active?.type === "zotero") {
      controller.closeZotero(active.id)
      return true
    }
    if (active?.type === "history") {
      controller.closeHistory(active.id)
      return true
    }
    if (active?.type === "notebook") {
      requestCloseNotebook(active.id)
      return true
    }
    const session =
      active?.type === "session" ? sessions.find((pane) => pane.id === active.id) : undefined
    if (!session) return false
    requestCloseSession(session)
    return true
  }
  // A hidden panel leaves Cmd+W to the view that is shown.
  useEffect(
    () => (hidden ? undefined : registerCloseTabHandler(() => closeActiveTabRef.current())),
    [hidden],
  )
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "w"
      ) {
        event.preventDefault()
        closeActiveTabRef.current()
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [])

  // ⌘1–⌘9 (Ctrl elsewhere) focus the Nth tab of the focused split.
  const selectTabBlockedRef = useRef(false)
  selectTabBlockedRef.current = hidden || quickOpen || controller.agentChooserOpen
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (!mod || event.shiftKey || event.altKey || !/^[1-9]$/.test(event.key)) return
      if (selectTabBlockedRef.current) return
      if (!dock.current?.selectTab(Number(event.key))) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [])

  // Split shortcuts (⌘D right, ⇧⌘D down) split a focused terminal: a new terminal opens in
  // a new split. They run in the capture phase so the terminal never sees the key; on any
  // other tab the key is left alone (⌘D stays "select next match" in the editor).
  const dock = useRef<SplitDockHandle>(null)
  /** Split the focused terminal; returns false (doing nothing) when no terminal has focus. */
  const splitFocusedRef = useRef<(direction: "right" | "below") => boolean>(() => false)
  // The finder or agent chooser is open: the shortcut would split behind it.
  const splitBlocked = hidden || quickOpen || controller.agentChooserOpen
  splitFocusedRef.current = (direction) => {
    if (splitBlocked || runFocusedNow || active?.type !== "session") return false
    const session = sessions.find((pane) => pane.id === active.id)
    if (session?.kind !== "terminal" || !dock.current?.splitFocused(direction)) return false
    controller.openTerminal()
    return true
  }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Ctrl+D must still reach terminals as end-of-input: on macOS Ctrl never counts as
      // Mod here, and elsewhere (where Mod is Ctrl) a terminal keeps Ctrl keys.
      if (IS_MAC && event.ctrlKey && !event.metaKey) return
      const target = event.target instanceof Element ? event.target : null
      if (!IS_MAC && event.ctrlKey && target?.closest(".xterm")) return
      // Text fields (Settings shortcut recorder, finder input) keep their keys; xterm's
      // hidden input textarea does not count as one.
      if (target?.closest("input, textarea, select") && !target.closest(".xterm")) return
      const direction = eventMatchesShortcut(event, "split-right")
        ? "right"
        : eventMatchesShortcut(event, "split-down")
          ? "below"
          : null
      if (!direction || !splitFocusedRef.current(direction)) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [])

  // The new-session shortcut (⌘T) does what the matching toolbar button does, unless the
  // finder, the agent chooser or another dialog, menu or popover is open.
  const openNewSession = useOpenNewSession(controller)
  useNewSessionShortcut(() => {
    if (hidden || quickOpen || controller.agentChooserOpen || overlayIsOpen()) return false
    return openNewSession()
  })

  const [pdfLocation, setPdfLocation] = useState<PdfLocation | null>(null)
  const [sourceLocation, setSourceLocation] = useState<SourceLocation | null>(null)
  const navigateSource = (location: SourceLocation): void => {
    setSourceLocation(location)
    void editor.openFile(location.relPath).then(() => controller.selectFile(location.relPath))
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: a jump runs once per request nonce, not when the editor API changes identity.
  useEffect(() => {
    if (!sourceRequest) return
    const { nonce: _nonce, ...location } = sourceRequest
    setSourceLocation(location)
    void editor.openFile(location.relPath).then(() => controller.selectFile(location.relPath))
  }, [sourceRequest?.nonce])
  const navigatePdf = (location: PdfLocation): void => {
    setPdfLocation(location)
    controller.openFile(location.relPath)
  }
  // Per-file view state shown in the single panel status bar, whichever split has focus.
  const [markdownModes, setMarkdownModes] = useState<Record<string, "render" | "source">>({})
  const [pdfMessages, setPdfMessages] = useState<Record<string, string>>({})
  const cursors = useRef<Record<string, { line: number; column: number }>>({})
  const [syncError, setSyncError] = useState<string | null>(null)
  const markdownModeFor = (relPath: string): "render" | "source" | undefined =>
    isMarkdownPath(relPath) || isHtmlPath(relPath)
      ? (markdownModes[relPath] ?? "render")
      : undefined
  /** Both the status bar button and the source double-click navigate from a source position. */
  const showInPdf = (relPath: string, line: number, column: number): void => {
    setSyncError(null)
    void client.pdf.forwardSync
      .mutate({ workspaceId, relPath, line, column })
      .then(navigatePdf)
      .catch((cause: unknown) => setSyncError(String(cause)))
  }
  const hasFileActive = active?.type === "file" && editor.active !== null
  const hasPythonActive =
    hasFileActive && editor.active !== null && isPythonPath(editor.active.relPath)

  const restartable = new Set(controller.oldSessions.restartable)
  const staying = new Set(controller.oldSessions.staying)
  const oldMark = (sessionId: string): ReactNode =>
    restartable.has(sessionId) ? (
      <OldVersionMark count={restartable.size} staying={false} />
    ) : staying.has(sessionId) ? (
      <OldVersionMark count={staying.size} staying />
    ) : null
  const [agentFooter, setAgentFooter] = useState<HTMLDivElement | null>(null)
  // The window's footer shows the focused session's usage, so sessions need no bar here.
  const windowFooter = useContext(WindowFooterSlot)
  const dockItems: DockItem[] = [
    ...sessions.map(
      (session): DockItem => ({
        id: `session:${session.id}`,
        tab: ({ visible, activate }) => (
          <CentralTab
            kind={session.kind}
            label={sessionLabel(session)}
            badge={
              (session.kind === "agent" && (session.wsKind || session.restore)) ||
              oldMark(session.sessionId) ? (
                <span className="flex items-center gap-1">
                  {session.kind === "agent" && session.wsKind ? (
                    <KindBadge kind={session.wsKind} />
                  ) : null}
                  {session.kind === "agent" && session.restore ? (
                    <RestoreBadge restore={session.restore} />
                  ) : null}
                  {oldMark(session.sessionId)}
                </span>
              ) : undefined
            }
            active={visible}
            onSelect={activate}
            onClose={() => controller.closeSession(session.id)}
            sessionActions={{
              rename: (name) => controller.renameSession(session.id, name),
              close: () => requestCloseSession(session),
              fork: forkAction(session),
            }}
          />
        ),
        content: ({ visible }) => (
          <div
            data-testid="central-session"
            data-session-kind={session.kind}
            className="flex min-h-0 flex-1 flex-col"
          >
            {session.restore?.outcome === "failed" ? (
              <ResumeFailed reason={session.restore.reason} />
            ) : session.kind === "agent" ? (
              <AgentSessionView
                key={session.sessionId}
                projectId={controller.projectId}
                client={client}
                sessionId={session.sessionId}
                visible={visible}
                takesPaneSize
                footerSlot={
                  focusedSession === session && !hidden ? (windowFooter ?? agentFooter) : null
                }
                onChat={onSessionChat}
                onOpen={controller.openSavedChat}
                onSwitchMode={
                  session.launch?.type === "agent" &&
                  !["codex", "claude-code", "gemini", "pi", "omp"].includes(session.launch.agentId)
                    ? undefined
                    : () => controller.switchSessionMode(session.sessionId)
                }
                actions={<ShowInTasksButton sessionId={session.sessionId} />}
              />
            ) : (
              <Terminal
                key={session.sessionId}
                client={client}
                inputKind={session.kind}
                sessionId={session.sessionId}
                visible={visible}
                takesPaneSize={visible}
              />
            )}
          </div>
        ),
      }),
    ),
    ...controller.notebooks.map(
      (notebook): DockItem => ({
        id: `notebook:${notebook.id}`,
        tab: ({ visible, activate }) => (
          <CentralTab
            kind="notebook"
            label={basename(notebook.relPath)}
            active={visible}
            onSelect={activate}
            onClose={() => requestCloseNotebook(notebook.id)}
            onPin={onPinFile ? () => onPinFile(notebook.relPath) : undefined}
          />
        ),
        content: ({ visible }) =>
          !visible && notebook.status === "error" ? null : (
            <NotebookSurface pane={notebook} workspaceId={workspaceId} />
          ),
      }),
    ),
    ...controller.zoteroTabs.map(
      ({ id, filename }): DockItem => ({
        id: `zotero:${id}`,
        tab: ({ visible, activate }) => (
          <CentralTab
            kind="file"
            label={filename}
            active={visible}
            onSelect={activate}
            onClose={() => controller.closeZotero(id)}
          />
        ),
        content: () => <FileTab itemId={id} kind="zotero" />,
      }),
    ),
    ...controller.historyTabs.map(
      ({ id, chat, focusSearch, match }): DockItem => ({
        id: `history:${id}`,
        tab: ({ visible, activate }) => (
          <CentralTab
            kind="history"
            label={chat?.title ?? t("Past sessions")}
            active={visible}
            onSelect={activate}
            onClose={() => controller.closeHistory(id)}
          />
        ),
        content: ({ visible }) =>
          chat ? (
            <SavedChatView
              chatId={chat.chatId}
              match={match}
              visible={visible && !hidden}
              onContinue={attach}
              onContinueWith={continueWith}
              onOpen={controller.openSavedChat}
              onDelete={() => {
                controller.closeHistory(id)
                controller.openPastSessions()
              }}
            />
          ) : (
            <PastSessions
              projectId={controller.projectId}
              visible={visible && !hidden}
              onOpen={controller.openSavedChat}
              onContinueWith={continueWith}
              showSearch={controller.showChatSearch}
              focusSearch={focusSearch}
            />
          ),
      }),
    ),
    ...editor.tabs.map(
      (tab): DockItem => ({
        id: fileItemId(tab.relPath),
        tab: ({ visible, activate }) => (
          <CentralTab
            kind="file"
            label={basename(tab.relPath)}
            renameInput={renameSource === tab.relPath ? fileNameForm : null}
            onRename={
              visible && !editor.buffers.find((buffer) => buffer.relPath === tab.relPath)?.untitled
                ? () => setRenameSource(tab.relPath)
                : undefined
            }
            dirty={tab.dirty}
            notSaved={tab.notSaved}
            active={visible}
            onSelect={activate}
            onClose={() => closeFilePrompt.requestClose(tab.relPath)}
            onPin={onPinFile ? () => onPinFile(tab.relPath) : undefined}
          />
        ),
        content: ({ visible }) =>
          editor.buffers.find((buffer) => buffer.relPath === tab.relPath)?.kind === "pdf" ? (
            <Suspense
              fallback={<p className="p-4 text-muted-foreground text-xs">Loading PDF viewer…</p>}
            >
              <PdfViewer
                source={{
                  stat: () => client.files.stat.query({ workspaceId, relPath: tab.relPath }),
                  read: () => client.pdf.read.query({ workspaceId, relPath: tab.relPath }),
                  reverseSync: (point) =>
                    client.pdf.reverseSync.mutate({ workspaceId, relPath: tab.relPath, ...point }),
                }}
                sourceKey={workspaceId}
                relPath={tab.relPath}
                location={pdfLocation}
                onSource={navigateSource}
                build={controller.pdfBuildState ?? null}
                onMessage={(message) =>
                  setPdfMessages((current) =>
                    current[tab.relPath] === message
                      ? current
                      : { ...current, [tab.relPath]: message },
                  )
                }
              />
            </Suspense>
          ) : (
            <FileSurface
              relPath={tab.relPath}
              shown={visible}
              hasFocus={
                !runFocusedNow && active?.type === "file" && editor.activeRelPath === tab.relPath
              }
              editor={editor}
              settings={settings}
              onRunPython={() => controller.runPython(runDestination)}
              onOpenNotebook={() => controller.openNotebook(tab.relPath)}
              client={client}
              projectId={controller.projectId}
              workspaceId={workspaceId}
              onSaveUntitled={onSaveUntitled}
              sourceLocation={sourceLocation}
              markdownMode={markdownModeFor(tab.relPath)}
              onCursorChange={(line, column) => {
                cursors.current[tab.relPath] = { line, column }
              }}
              onShowInPdf={
                isTexPath(tab.relPath)
                  ? (line, column) => showInPdf(tab.relPath, line, column)
                  : undefined
              }
            />
          ),
      }),
    ),
    ...(belowEditorRun
      ? [
          {
            id: runItemId(belowEditorRun.sessionId),
            tab: ({ visible, activate }) => (
              <CentralTab
                kind="terminal"
                label={belowEditorRun.label}
                badge={oldMark(belowEditorRun.sessionId) ?? undefined}
                active={visible}
                onSelect={activate}
                onClose={controller.closeBelowEditorRun}
              />
            ),
            content: ({ visible }) => (
              <div data-testid="editor-run-terminal" className="flex min-h-0 flex-1 flex-col">
                <Terminal
                  key={belowEditorRun.sessionId}
                  client={client}
                  inputKind="terminal"
                  sessionId={belowEditorRun.sessionId}
                  visible={visible}
                  takesPaneSize={visible}
                />
              </div>
            ),
          } satisfies DockItem,
        ]
      : []),
  ]
  const focusedFile = !runFocusedNow && active?.type === "file" ? editor.active : null
  const focusedSession =
    !runFocusedNow && active?.type === "session"
      ? sessions.find((session) => session.id === active.id)
      : undefined
  const focusedLabel = focusedFile
    ? focusedFile.relPath
    : windowFooter
      ? null
      : runFocusedNow
        ? (belowEditorRun?.label ?? null)
        : (focusedSession?.label ?? null)
  const statusBar =
    focusedLabel === null && !paperFolderItem ? null : (
      <EditorStatusBar
        label={focusedLabel ?? ""}
        paperFolderItem={paperFolderItem}
        watchButton={
          focusedFile && !focusedFile.untitled && focusedFile.kind !== "pdf" ? (
            <WatchButton
              active={!!focusedFile.watching}
              onChange={(next) => editor.setWatching(focusedFile.relPath, next)}
              testId="editor-watch"
            />
          ) : null
        }
        agentFooter={
          focusedSession?.kind === "agent" && !windowFooter ? (
            <div ref={setAgentFooter} className="contents" />
          ) : null
        }
        pdfMessage={focusedFile?.kind === "pdf" ? pdfMessages[focusedFile.relPath] : null}
        onShowInPdf={
          // The LaTeX Editor footer has no Show in PDF item (double-click still works).
          !paperFolderItem && focusedFile && isTexPath(focusedFile.relPath)
            ? () => {
                const cursor = cursors.current[focusedFile.relPath] ?? { line: 1, column: 1 }
                showInPdf(focusedFile.relPath, cursor.line, cursor.column)
              }
            : undefined
        }
        syncError={focusedFile && isTexPath(focusedFile.relPath) ? syncError : null}
        latexBuildStatus={
          focusedFile && (focusedFile.kind === "pdf" || isTexPath(focusedFile.relPath))
            ? (controller.latexBuildStatus ?? null)
            : null
        }
        isPython={focusedFile ? isPythonPath(focusedFile.relPath) : false}
        counts={editor.statusCounts}
        missing={editor.statusMissing}
        checking={editor.activeDiagnostics.checking}
        hasRun={editor.activeDiagnostics.hasRun}
        outdated={editor.activeDiagnostics.outdated}
        onRefreshDiagnostics={() => void editor.refreshDiagnostics()}
        diagnosticsEnabled={settings.diagnosticsEnabled}
        onToggleDiagnostics={() =>
          onUpdateEditorSettings({ diagnosticsEnabled: !settings.diagnosticsEnabled })
        }
        pythonRuntime={editor.pythonRuntime}
        listPythonEnvironments={editor.listPythonEnvironments}
        selectPythonEnvironment={editor.selectPythonEnvironment}
        choosePythonEnvironment={editor.choosePythonEnvironment}
        markdownMode={focusedFile ? markdownModeFor(focusedFile.relPath) : undefined}
        renderFormat={focusedFile && isHtmlPath(focusedFile.relPath) ? "html" : "markdown"}
        onMarkdownModeChange={
          focusedFile
            ? (mode) => setMarkdownModes((current) => ({ ...current, [focusedFile.relPath]: mode }))
            : undefined
        }
      />
    )
  const activeDockId =
    runFocusedNow && belowEditorRun
      ? runItemId(belowEditorRun.sessionId)
      : active?.type === "file"
        ? fileItemId(active.relPath)
        : active
          ? `${active.type}:${active.id}`
          : null
  const activateDockItem = (id: string): void => {
    setRunFocused(id.startsWith("run:"))
    if (id.startsWith("file:")) controller.selectFile(id.slice("file:".length))
    else if (id.startsWith("session:")) controller.selectSession(id.slice("session:".length))
    else if (id.startsWith("zotero:")) controller.selectZotero(id.slice("zotero:".length))
    else if (id.startsWith("history:")) controller.selectHistory(id.slice("history:".length))
    else if (id.startsWith("notebook:")) controller.selectNotebook(id.slice("notebook:".length))
  }
  // Run output opens below the split showing the file that ran.
  const dockPlacement = (id: string): AddPanelPositionOptions | undefined => {
    if (placePdfBesideSource) {
      const placement = pdfBesideSource(
        id,
        editor.tabs.map((tab) => tab.relPath),
      )
      if (placement) return placement
    }
    const ranFrom = belowEditorRun?.relPath
    if (
      !belowEditorRun ||
      id !== runItemId(belowEditorRun.sessionId) ||
      !ranFrom ||
      !editor.tabs.some((tab) => tab.relPath === ranFrom)
    ) {
      return undefined
    }
    return { referencePanel: fileItemId(ranFrom), direction: "below" }
  }

  const filesPanel = (
    <FilesPanel
      workspaceId={workspaceId}
      onOpenFile={controller.openFile}
      activeRelPath={editor.active?.relPath}
      onPinFile={onPinFile}
      onSetMainFile={onSetMainFile}
      onOpenInAnalysis={onOpenInAnalysis}
      editorTabs={{
        tabs: editor.tabs,
        closeFile: controller.closeFile,
        openInCentre: controller.openInCentre,
      }}
    />
  )

  const filesEdgeHandle = (
    <EdgeResizeHandle
      side="right"
      width={filesWidth}
      onResize={setFilesWidth}
      onCollapse={() => setShowFilesPanel(false)}
      min={FILES_PANEL_MIN_WIDTH}
      max={FILES_PANEL_MAX_WIDTH}
      testId="central-files-edge-drag"
    />
  )
  const filesToggle = (
    <button
      type="button"
      data-testid="central-files-toggle"
      aria-pressed={showFilesPanel}
      aria-label={showFilesPanel ? t("Hide files panel") : t("Show files panel")}
      title={showFilesPanel ? t("Hide files panel") : t("Show files panel")}
      data-feature-help={t(
        "Show the project file tree beside the editor instead of in the right sidebar",
      )}
      onClick={() => setShowFilesPanel(!showFilesPanel)}
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded transition-colors hover:bg-accent hover:text-foreground",
        showFilesPanel ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {showFilesPanel ? (
        <PanelLeftOpen className="size-4" aria-hidden />
      ) : (
        <PanelLeft className="size-4" aria-hidden />
      )}
    </button>
  )
  // The LaTeX Editor's left column is its own rounded card beside the panel's card,
  // resized from the 12px gap between them.
  const leftColumnCard =
    leftColumn && showFilesPanel ? (
      <div className="relative flex min-h-0 shrink-0" style={{ width: filesWidth }}>
        <div
          data-testid="central-files-panel"
          className="ux-panel flex min-h-0 w-full flex-col overflow-y-auto rounded-lg border border-panel-border"
        >
          {leftColumn.filesOpen ? (
            // Open: the tree's own "Files" header carries the collapse chevron
            // and, at its end, the button that hides the column.
            <FilesPanel
              workspaceId={workspaceId}
              onOpenFile={controller.openFile}
              activeRelPath={editor.active?.relPath}
              onPinFile={onPinFile}
              onSetMainFile={onSetMainFile}
              onOpenInAnalysis={onOpenInAnalysis}
              editorTabs={{ tabs: editor.tabs, closeFile: controller.closeFile }}
              onCollapse={() => leftColumn.onFilesOpenChange(false)}
              headerEnd={filesToggle}
            />
          ) : (
            <div className="flex shrink-0 items-center pr-1">
              <CollapsibleSection
                title={t("Files")}
                open={false}
                onOpenChange={leftColumn.onFilesOpenChange}
                testId="central-files-section"
                className="min-w-0 flex-1"
              >
                {null}
              </CollapsibleSection>
              {filesToggle}
            </div>
          )}
          {leftColumn.bottom}
        </div>
        {filesEdgeHandle}
      </div>
    ) : null

  const openFile = (relPath: string) => {
    setQuickOpen(false)
    controller.openFile(relPath)
  }

  // The tabs and the toolbar's controls share one bar. Analysis's Sessions card has no toolbar.
  const sharedBar = !hideToolbar
  const toolbarRef = useRef<HTMLDivElement>(null)
  const panel = (
    <section
      data-testid="central-panel"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
        !frameless && "ux-panel rounded-lg border border-panel-border",
        sharedBar && "ux-dock",
      )}
      onBlurCapture={editor.onBlurCapture}
    >
      <div
        ref={toolbarRef}
        hidden={hideToolbar}
        className={cn(
          "ux-toolbar @container/controls relative flex shrink-0 items-stretch border-border border-b bg-muted/30",
          hideToolbar && "hidden",
        )}
      >
        {/* Files-panel toggle, upper left. The LaTeX Editor's open column has it in its own top
            bar; this stays, empty, because the tabs start after it. */}
        <div
          className={cn(
            "flex shrink-0 items-center",
            !leftColumnCard && "border-border border-r px-1",
          )}
        >
          {leftColumnCard ? null : filesToggle}
        </div>

        <div className="flex min-w-0 flex-1 items-center px-2 @max-[320px]:invisible @max-[320px]:px-0">
          {toolbarTitle}
        </div>

        {/* Pane creation, file run, and editor settings — intentionally grouped. */}
        <div className="flex shrink-0 items-center gap-0.5 px-1 @max-[260px]:gap-0 @max-[260px]:px-0 @max-[260px]:[&>button]:w-5">
          <AddPaneMenu
            panel="central"
            onAgent={controller.openAgentChooser}
            onTerminal={controller.openTerminal}
            onFile={controller.openNewMarkdown}
          />
          <button
            type="button"
            data-testid="central-new-agent"
            title={t("New agent")}
            aria-label={t("New agent")}
            data-feature-help={t("Start a coding agent in this project workspace.")}
            disabled={controller.pendingAgent}
            onClick={controller.openAgent}
            className={cn(
              "flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground @max-[320px]:hidden",
              controller.pendingAgent && "cursor-not-allowed opacity-50",
            )}
          >
            <Bot className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            data-testid="central-new-terminal"
            title={t("New terminal")}
            aria-label={t("New terminal")}
            data-feature-help={t("Open an interactive shell in this project workspace")}
            disabled={controller.pendingTerminal}
            onClick={controller.openTerminal}
            className={cn(
              "flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
              controller.pendingTerminal && "cursor-not-allowed opacity-50",
            )}
          >
            <TerminalSquare className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            data-testid="central-new-markdown"
            title={t("New markdown")}
            aria-label={t("New markdown")}
            data-feature-help={t("Create an untitled Markdown file in the built-in editor")}
            onClick={controller.openNewMarkdown}
            className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <FileText className="size-4" aria-hidden />
          </button>
          {controller.showPastSessions && (
            <button
              type="button"
              data-testid="central-add-past-sessions"
              title={t("Past sessions")}
              aria-label={t("Past sessions")}
              onClick={controller.openPastSessions}
              className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <History className="size-4" aria-hidden />
            </button>
          )}
          {hasPythonActive ? (
            <>
              <ToolbarDivider testId="central-run-divider" />
              <button
                type="button"
                data-testid="central-run-python"
                title={t("Run Python (Mod+Enter)")}
                aria-label={t("Run Python")}
                data-feature-help={t(
                  "Save, format, and run the focused Python file using the destination selected in Editor settings",
                )}
                disabled={controller.pendingPython}
                onClick={() => controller.runPython(runDestination)}
                className={cn(
                  "flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                  controller.pendingPython && "cursor-not-allowed opacity-50",
                )}
              >
                <Play className="size-4" aria-hidden />
              </button>
            </>
          ) : null}
          <ToolbarDivider testId="central-settings-divider" />
          <EditorSettingsMenu settings={settings} onChange={onUpdateEditorSettings} />
          {rightSidebarCollapsed ? (
            <button
              type="button"
              data-testid="right-sidebar-expand"
              aria-label={t("Expand panel")}
              title={t("Expand panel")}
              data-feature-help={t("Restore the project details sidebar")}
              onClick={onExpandRightSidebar}
              className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <PanelRight className="size-4" aria-hidden />
            </button>
          ) : null}
          {toolbarEnd}
        </div>
      </div>

      {forkError ? (
        <WindowNotice
          role="alert"
          testId="fork-error"
          message={forkError}
          onDismiss={() => setForkError(null)}
        />
      ) : null}
      {controller.launchError ? (
        <WindowNotice role="alert" testId="central-error" message={controller.launchError} />
      ) : null}

      {controller.launchWarning ? (
        <WindowNotice
          role="status"
          testId="central-launch-warning"
          message={controller.launchWarning}
        />
      ) : null}
      {layoutRestoreError ? (
        <WindowNotice
          role="alert"
          testId="central-layout-error"
          message={layoutRestoreError}
          onDismiss={() => setLayoutRestoreError(null)}
        />
      ) : null}
      {editorError ? (
        <WindowNotice role="alert" testId="editor-error" message={editorError} />
      ) : null}

      {editor.rejectedRead ? (
        <WindowNotice
          testId="editor-rejected-read"
          role="alert"
          message={rejectedReadMessage(editor.rejectedRead)}
          action={
            onAnotherMachine ? null : (
              <button
                type="button"
                className="underline"
                onClick={() => void editor.revealRejectedRead()}
              >
                {t("Reveal in Finder")}
              </button>
            )
          }
        />
      ) : null}

      <div className="flex min-h-0 flex-1">
        {/* Optional left Files column: the workspace tree beside the editor area
            instead of in the right sidebar. It has its own bounded scroll region. */}
        {showFilesPanel && !leftColumn ? (
          <div className="relative flex min-h-0 shrink-0" style={{ width: filesWidth }}>
            <div
              data-testid="central-files-panel"
              className="flex min-h-0 w-full flex-col overflow-y-auto border-border border-r"
            >
              {filesPanel}
            </div>
            {filesEdgeHandle}
          </div>
        ) : null}

        <div
          className={cn(
            "relative flex min-h-0 min-w-0 flex-1 flex-col",
            sharedBar && "ux-tab-area",
          )}
        >
          <SplitDock
            toolbar={sharedBar ? toolbarRef : undefined}
            handle={dock}
            initialLayout={controller.initialLayout}
            onLayoutChange={controller.setLayout}
            onRestoreFailed={(message) =>
              setLayoutRestoreError(`Could not restore the saved split layout: ${message}`)
            }
            items={dockItems}
            activeId={activeDockId}
            onActivate={activateDockItem}
            onOpenDroppedFile={controller.openInCentre ?? controller.openFile}
            onPanelTabDropped={controller.movePanelTab ?? null}
            restoringIds={controller.restoringRelPaths.map(fileItemId)}
            placementFor={dockPlacement}
            empty={
              <Launcher
                title={launcherTitle}
                onOpenAgent={controller.openAgentChooser}
                onOpenTerminal={controller.openTerminal}
                onOpenFile={() => setQuickOpen(true)}
                pendingAgent={controller.pendingAgent}
                pendingTerminal={controller.pendingTerminal}
              />
            }
          />
          {statusBar}
        </div>
      </div>

      {/* Keep the dock next to the toolbar so its tabs cannot overlap this notice. */}
      {controller.launchShellKey ? (
        <ShellKeyStartNotice
          testId="central-shell-key-notice"
          className="mx-4 my-2"
          agentId={controller.launchShellKey.agentId}
          agentLabel={controller.launchShellKey.agentLabel}
          variables={controller.launchShellKey.variables}
          onDone={controller.clearLaunchShellKey}
        />
      ) : null}

      {closeFilePrompt.prompt ? (
        <CloseFilePrompt
          prompt={closeFilePrompt.prompt}
          onChoose={(choice) => void closeFilePrompt.choose(choice)}
        />
      ) : null}
      {closeSessionPrompt.prompt ? (
        <CloseSessionPrompt
          prompt={closeSessionPrompt.prompt}
          onChoose={closeSessionPrompt.choose}
        />
      ) : null}
      {quickOpen ? (
        <QuickOpen
          workspaceId={workspaceId}
          projectName={projectName}
          onOpenFile={openFile}
          onClose={() => setQuickOpen(false)}
        />
      ) : null}
      {handoff && (
        <ContinueWithDialog
          source={handoff}
          origin={controller.handoffOrigin}
          agents={controller.agentOptions}
          gitAvailable={gitAvailable !== false}
          onClose={() => setHandoff(null)}
          onStarted={(agentId, result) => {
            setHandoff(null)
            const agentLabel =
              controller.agentOptions.find((agent) => agent.id === agentId)?.label ?? agentId
            attach({ agentId, agentLabel }, result)
          }}
        />
      )}
      {controller.newFileRequested ? fileNameForm : null}
      {controller.agentChooserOpen ? (
        <NewAgentDialog
          projectId={controller.projectId}
          key={controller.preferredAgentId}
          agents={controller.agentOptions}
          initialAgentId={controller.preferredAgentId}
          pending={controller.pendingAgent}
          gitAvailable={gitAvailable !== false}
          onRemember={controller.rememberAgent}
          onStart={controller.launchChosenAgent}
          onClose={controller.closeAgentChooser}
        />
      ) : null}
    </section>
  )
  if (!leftColumn) return panel
  return (
    <div className="flex min-h-0 min-w-0 flex-1 gap-3">
      {leftColumnCard}
      {panel}
    </div>
  )
}

function ToolbarDivider({ testId }: { testId: string }) {
  return (
    <div
      aria-hidden="true"
      data-testid={testId}
      className="mx-1 h-4 w-px bg-border @max-[260px]:hidden"
    />
  )
}

function NewAgentDialog({
  projectId,
  agents,
  initialAgentId,
  onRemember,
  pending,
  gitAvailable,
  onStart,
  onClose,
}: {
  projectId: string
  agents: CentralPanelController["agentOptions"]
  initialAgentId: string
  pending: boolean
  gitAvailable: boolean
  onRemember: CentralPanelController["rememberAgent"]
  onStart: CentralPanelController["launchChosenAgent"]
  onClose: () => void
}) {
  const t = useTranslate()
  const panel = useRef<HTMLFormElement>(null)
  useWindowFocus(panel, "input:checked")
  const firstAvailable = agents.find((agent) => agent.available)?.id ?? ""
  const initial = agents.some((agent) => agent.id === initialAgentId && agent.available)
    ? initialAgentId
    : firstAvailable
  const [remember, setRemember] = useState(false)
  const [selected, setSelected] = useState(initial)
  const [away, setAway] = useState(false)
  const [missing, setMissing] = useState<(typeof agents)[number] | null>(null)
  const selectedAvailable = agents.some((agent) => agent.id === selected && agent.available)

  useEffect(() => {
    if (missing) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [missing, onClose])

  return (
    <form
      ref={panel}
      tabIndex={-1}
      onKeyDown={keepTabInside}
      onSubmit={(event) => event.preventDefault()}
      data-testid="new-agent-dialog"
      data-compact
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-agent-title"
      className="absolute inset-0 z-50 flex items-center justify-center bg-background/75 p-4 outline-none backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="max-h-full overflow-y-auto w-full max-w-[27.7rem] rounded-lg border border-border bg-background shadow-xl">
        <div className="flex items-start justify-between border-border border-b px-3.5 py-[0.55rem]">
          <h2 id="new-agent-title" className="font-semibold text-xs">
            {t("New session")}
          </h2>
          <button type="button" aria-label={t("Close new session")} onClick={onClose}>
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
        <AgentChoices
          agents={agents}
          selected={selected}
          away={away}
          onSelect={setSelected}
          onMissing={setMissing}
        />
        {missing && <MissingAgentHelp agent={missing} onClose={() => setMissing(null)} />}
        <div className="px-3.5 pb-2.5">
          <AgentStart
            onStarted={remember ? (mode) => onRemember(selected, mode) : undefined}
            onMachineChange={setAway}
            projectId={projectId}
            agentId={selected}
            autonomous={false}
            dialog
            gitAvailable={gitAvailable}
            onStart={(place, choice) => onStart(selected, place, choice)}
          >
            {(start, disabled, remote) => (
              <div className="mt-3 flex items-center gap-1.5 border-border border-t pt-2.5 text-xs">
                <label
                  className="me-auto flex min-w-0 cursor-pointer items-center gap-1 text-[11px] text-muted-foreground"
                  title={t("Save the default agent and session mode in Settings")}
                >
                  <input
                    type="checkbox"
                    className="size-3"
                    checked={remember}
                    onChange={(event) => setRemember(event.target.checked)}
                  />
                  {t("Remember choice")}
                </label>
                <button
                  type="button"
                  onClick={onClose}
                  className="shrink-0 rounded px-2.5 py-1.5 hover:bg-accent"
                >
                  {t("Cancel")}
                </button>
                <button
                  type="submit"
                  disabled={disabled || (!remote && !selectedAvailable) || pending}
                  onClick={start}
                  className="shrink-0 rounded bg-primary px-2.5 py-1.5 text-primary-foreground disabled:opacity-50"
                >
                  {t("Start agent")}
                </button>
              </div>
            )}
          </AgentStart>
        </div>
      </div>
    </form>
  )
}

/** The editor body for the active file: banners + buffer + status bar. */
function FileSurface({
  relPath,
  editor,
  settings,
  onRunPython,
  onOpenNotebook,
  client,
  projectId,
  workspaceId,
  onSaveUntitled,
  sourceLocation,
  markdownMode,
  onCursorChange,
  onShowInPdf,
  hasFocus,
  shown,
}: {
  /** The file this surface shows; each split's file tab has its own surface. */
  relPath: string
  /** This file's tab is the focused tab, so its editor may take the keyboard. */
  hasFocus: boolean
  /** This file's tab is the one shown in its split. */
  shown: boolean
  editor: EditorBuffersApi
  settings: EditorSettings
  onRunPython: () => void
  /** Open this file in a notebook tab (shown for Jupyter and marimo notebooks). */
  onOpenNotebook: () => void
  client: PiLabTrpcClient
  projectId: string
  workspaceId: string
  onSaveUntitled?: (relPath: string) => void
  sourceLocation: SourceLocation | null
  /** Set for Markdown and HTML files; the panel status bar switches it. */
  markdownMode: "render" | "source" | undefined
  onCursorChange: (line: number, column: number) => void
  /** Set for LaTeX sources: double-clicking text shows that position in the PDF. */
  onShowInPdf: ((line: number, column: number) => void) | undefined
}) {
  const t = useTranslate()
  const active = editor.buffers.find((buffer) => buffer.relPath === relPath) ?? null
  const watchScroll = useWatchScroll(!!active?.watching)
  // Diagnostics follow the focused file, so only the focused split shows them.
  const focused = editor.activeRelPath === relPath
  if (active?.kind === "pdf") return null
  const page = active !== null && markdownMode === "render" && isHtmlPath(relPath)
  return (
    <>
      {active?.watching && active.waitingForFile ? (
        <div role="status" className="shrink-0 px-4 py-1 text-muted-foreground text-xs">
          {t("Waiting for file to reappear.")}
        </div>
      ) : null}
      {active?.externalChange ? (
        <div
          data-testid="editor-external-warning"
          className="flex shrink-0 items-center gap-2 border-border border-b bg-amber-500/10 px-4 py-2 text-amber-600 text-xs dark:text-amber-400"
        >
          <span className="select-text">
            {active.relPath}
            {t(" changed on disk while you were editing. Autosave is paused.")}
          </span>
          <button
            type="button"
            className="shrink-0 underline"
            onClick={() => {
              void editor.overwriteFile(active.relPath)
            }}
          >
            {t("Overwrite disk")}
          </button>
          <button
            type="button"
            className="shrink-0 underline"
            onClick={() => {
              void editor.reloadFile(active.relPath)
            }}
          >
            {t("Reload from disk")}
          </button>
        </div>
      ) : null}

      {active && isNotebookSource(active.relPath, active.content) ? (
        <div
          data-testid="editor-notebook-bar"
          className="flex shrink-0 items-center gap-2 border-border border-b px-4 py-1.5 text-muted-foreground text-xs"
        >
          <span className="min-w-0 flex-1 truncate">
            {/\.ipynb$/i.test(active.relPath) ? t("Jupyter notebook") : t("marimo notebook")}
          </span>
          <button
            type="button"
            data-testid="editor-open-notebook"
            onClick={onOpenNotebook}
            className="shrink-0 rounded-md border border-border px-2 py-1 text-foreground"
          >
            {t("Open notebook")}
          </button>
        </div>
      ) : null}

      {page ? (
        <HtmlPreview
          projectId={projectId}
          workspaceId={workspaceId}
          relPath={relPath}
          shown={shown}
          unsaved={editor.tabs.some((tab) => tab.relPath === relPath && tab.dirty)}
        />
      ) : null}
      {/* The code stays mounted behind the page, so it keeps its undo history. */}
      <div className={page ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
        {active ? (
          <CodeMirrorBuffer
            watchScroll={watchScroll}
            autoFocus={hasFocus && !page}
            shown={shown && !page}
            key={`${active.relPath}#${active.epoch}`}
            relPath={active.relPath}
            initialDoc={active.content}
            onCursorChange={onCursorChange}
            onDoubleClickPosition={onShowInPdf}
            sourceLocation={sourceLocation?.relPath === active.relPath ? sourceLocation : null}
            onChange={(doc) => editor.onEdit(active.relPath, doc)}
            onSave={() => {
              if (/^untitled(?:-\d+)?\.md$/i.test(active.relPath)) {
                onSaveUntitled?.(active.relPath)
                return
              }
              void editor.saveFile(active.relPath)
            }}
            onRun={isPythonPath(active.relPath) ? onRunPython : undefined}
            vim={settings.vim}
            theme={settings.editorTheme}
            customThemes={settings.customEditorThemes ?? []}
            diagnostics={focused ? editor.diagnosticsSource : undefined}
            markdownMode={markdownMode}
            searchProjectFiles={
              markdownMode
                ? async (query) => {
                    const result = await client.files.search.query({
                      workspaceId,
                      query,
                      limit: 50,
                    })
                    return result.hits.map(({ relPath }) => ({
                      relPath,
                      name: relPath.split("/").at(-1) ?? relPath,
                      kind: "file" as const,
                    }))
                  }
                : undefined
            }
          />
        ) : null}
      </div>
    </>
  )
}

/** A Jupyter notebook, or a Python file that is a marimo notebook. */
function isNotebookSource(relPath: string, content: string): boolean {
  if (/\.ipynb$/i.test(relPath)) return true
  return isPythonPath(relPath) && isMarimoNotebookSource(content)
}

function isTexPath(relPath: string): boolean {
  return /\.tex$/i.test(relPath)
}

function isMarkdownPath(relPath: string): boolean {
  return /\.(?:md|markdown|mdx)$/i.test(relPath)
}

export interface CentralTabProps {
  renameInput?: ReactNode
  onRename?: () => void
  kind: SessionPane["kind"] | "file" | "notebook" | "history"
  label: string
  active: boolean
  dirty?: boolean
  /** The last save of this file failed or got no reply; its text is only in the editor. */
  notSaved?: boolean
  /** Optional trailing badge (the worktree-policy kind badge for agent tabs). */
  badge?: ReactNode
  onSelect: () => void
  onClose: () => void
  sessionActions?: SessionTabActions
  onPin?: () => void
}

/** One central-panel tab: kind icon, label, a dirty dot for files, close button. */
export function CentralTab({
  renameInput,
  onRename,
  kind,
  label,
  active,
  dirty,
  notSaved,
  badge,
  onSelect,
  onClose,
  sessionActions,
  onPin,
}: CentralTabProps) {
  const t = useTranslate()
  const menu = useTabMenu(label, sessionActions, onPin)
  const Icon =
    kind === "agent"
      ? Bot
      : kind === "terminal"
        ? TerminalSquare
        : kind === "notebook"
          ? NotebookPen
          : kind === "history"
            ? History
            : FileText
  const description =
    kind === "agent"
      ? t("Switch to this coding agent session.")
      : kind === "terminal"
        ? t("Switch to this interactive shell terminal.")
        : kind === "notebook"
          ? t("Switch to this live notebook.")
          : kind === "history"
            ? t("Past sessions")
            : t("Switch to this open file in the built-in editor.")
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: The tab button also opens this menu by keyboard.
    <div
      data-testid="central-tab"
      onContextMenu={menu.open}
      data-tab-kind={kind}
      data-active={active}
      data-dirty={dirty ?? false}
      className={cn(
        "ux-editor-tab flex h-full items-center gap-1.5 border-border border-r pr-1 pl-2.5 text-xs",
        active
          ? "bg-background text-selected-foreground"
          : "text-muted-foreground hover:bg-accent/40",
      )}
    >
      {renameInput ?? menu.renameInput ?? (
        <button
          type="button"
          data-testid="central-tab-select"
          ref={menu.triggerRef}
          aria-haspopup={sessionActions || onPin ? "menu" : undefined}
          onKeyDown={menu.onTriggerKeyDown}
          aria-label={label}
          data-feature-label={label}
          data-feature-help={description}
          onClick={(event) => {
            if (
              onRename &&
              event.target instanceof HTMLElement &&
              event.target.hasAttribute("data-file-label")
            )
              onRename()
            else onSelect()
          }}
          className="flex items-center gap-1.5 py-1"
          title={label}
        >
          <Icon className="size-3.5 shrink-0 opacity-70" aria-hidden />
          <span
            data-file-label=""
            title={onRename ? t("Rename file") : undefined}
            className="max-w-40 truncate"
          >
            {label}
          </span>
          {dirty ? (
            <span
              data-testid="central-tab-dirty"
              className="size-1.5 shrink-0 rounded-full bg-foreground/60"
            />
          ) : null}
          {notSaved ? (
            <span data-testid="central-tab-not-saved" className="shrink-0 text-destructive">
              {t("Not saved")}
            </span>
          ) : null}
        </button>
      )}
      {badge ? <span className="shrink-0">{badge}</span> : null}
      <button
        type="button"
        data-testid="central-tab-close"
        aria-label={`${t("Close ")}${label}`}
        data-feature-help={t(
          kind === "file"
            ? "Close this editor file tab"
            : kind === "agent"
              ? "Close this agent session tab"
              : kind === "notebook"
                ? "Close this notebook tab and stop its server"
                : kind === "history"
                  ? "Close tab"
                  : "Close this terminal session tab",
        )}
        onClick={onClose}
        className="flex size-4 items-center justify-center rounded text-muted-foreground/60 hover:bg-accent hover:text-foreground"
      >
        <X className="size-3" aria-hidden />
      </button>
      {menu.popup}
    </div>
  )
}

interface LauncherActions {
  title: string
  onOpenAgent: () => void
  onOpenTerminal: () => void
  onOpenFile: () => void
  pendingAgent: boolean
  pendingTerminal: boolean
}

/** The empty-state launcher shown when nothing is open in the panel. */
function Launcher({
  title,
  onOpenAgent,
  onOpenTerminal,
  onOpenFile,
  pendingAgent,
  pendingTerminal,
}: LauncherActions) {
  return (
    <div
      data-testid="central-launcher"
      className="flex min-h-0 flex-1 flex-col items-center text-muted-foreground"
    >
      {/* Spacers 1:2 place the launcher about a third of the way down the panel. */}
      <div aria-hidden className="flex-1" />
      <div data-testid="central-launcher-content" className="flex flex-col items-center gap-4">
        <p data-testid="central-launcher-title" className="text-sm">
          {title}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <LauncherButton
            testId="launcher-agent"
            icon={<Bot className="size-4" aria-hidden />}
            label="New agent"
            description="Start a coding agent in this project workspace."
            disabled={pendingAgent}
            onClick={onOpenAgent}
          />
          <LauncherButton
            testId="launcher-terminal"
            icon={<TerminalSquare className="size-4" aria-hidden />}
            label="New terminal"
            description="Open an interactive shell in this project workspace."
            disabled={pendingTerminal}
            onClick={onOpenTerminal}
          />
          <LauncherButton
            testId="launcher-file"
            icon={<FileText className="size-4" aria-hidden />}
            label="New file"
            description="Find and open a project file in the built-in editor."
            onClick={onOpenFile}
          />
        </div>
      </div>
      <div aria-hidden className="flex-[2]" />
    </div>
  )
}

function LauncherButton({
  testId,
  icon,
  label,
  description,
  disabled,
  onClick,
}: {
  testId: string
  icon: ReactNode
  label: string
  description: string
  disabled?: boolean
  onClick: () => void
}) {
  const t = useTranslate()
  return (
    <button
      type="button"
      data-testid={testId}
      data-feature-label={t(label)}
      data-feature-help={t(description)}
      disabled={disabled}
      onClick={onClick}
      className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-foreground text-sm transition-colors hover:bg-accent disabled:opacity-50"
    >
      <span className="text-muted-foreground">{icon}</span>
      {t(label)}
    </button>
  )
}

function basename(relPath: string): string {
  return relPath.split("/").pop() ?? relPath
}
