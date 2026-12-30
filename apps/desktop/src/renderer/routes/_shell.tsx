import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Outlet, useNavigate, useRouterState } from "@tanstack/react-router"
import { FolderGit2 } from "lucide-react"
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { AttentionProvider } from "../Attention/useAttentionItems"
import { ChatCleanupNotices } from "../Chat/ChatCleanup"
import { ChatSearchProvider } from "../Chat/ChatSearch"
import { WindowFooterSlot } from "../components/WindowFooterSlot"
import { DictationController } from "../dictation/DictationController"
import { useTranslate } from "../i18n/language"
import { localServerOff } from "../machines/localServer"
import { isProjectPath } from "../machines/projectRoute"
import { NotificationBridge } from "../notifications/NotificationBridge"
import { WindowNotice } from "../notifications/WindowNotice"
import {
  editorVimChoicePending,
  readEditorVimChoice,
  settleEditorVimChoice,
  useDefaultAgentId,
  useEditorVimCache,
  useInitializeExperimentPaths,
  useShowStatusBar,
  useSidebarCollapsed,
  useUxTheme,
} from "../preferences/preferences"
import { quickEditorRevision, subscribeQuickEditor } from "../QuickEditor/quickEditorState"
import { QuickFind, type QuickFindItem } from "../QuickFind"
import { readSetupGateMode, shouldRedirectToSetup } from "../setup/firstRunRoute"
import { SetupCompletionContext } from "../setup/setupCompletion"
import { eventMatchesShortcut } from "../shortcuts/shortcuts"
import { useDisplayPath } from "../trpc/displayPath"
import { useTRPC, useTRPCClient } from "../trpc/react"
import { AgentShortcuts } from "./_shell/-agentShortcuts"
import { useGlobalShortcuts } from "./_shell/-globalShortcuts"
import { ProjectActivityProvider } from "./_shell/-ProjectActivity"
import { AddProjectControllerProvider } from "./_shell/components/AddProjectController"
import { NewFileControllerProvider } from "./_shell/components/NewFileController"
import { Sidebar } from "./_shell/components/Sidebar"
import { StatusBar } from "./_shell/components/StatusBar/StatusBar"
import { UxThemeMenu, useLayoutProps } from "./_shell/components/StatusBar/UxThemeMenu"
import { WorkspaceRecoveryController } from "./_shell/components/WorkspaceRecoveryController"
import { QuickAddTodo } from "./_shell/science/components/ScienceTasks/QuickAddTodo"
import { useTitleBarTrafficLights } from "./_shell/titleBar"
import "./_shell/uxThemes.css"
import { isTasksWindow } from "./_shell/utils/tasksWindow"

/** Load setting-choice dependencies only when the command palette is opened. */
const CommandPalette = lazy(() =>
  import("../CommandPalette").then((module) => ({ default: module.CommandPalette })),
)

/**
 * Pathless layout route — the default app surface: a ROW of
 * [sidebar | main]. The gray sidebar owns the window's top-left — its own header clears the
 * macOS traffic lights and holds the collapse toggle — and each page renders its header as the
 * top row of the main column (single header level, not a full-width bar). The content column is
 * a bounded flex child owning its own vertical scroll. `<Outlet />`.
 *
 * Two global palettes are mounted here:
 *  - **⇧⌘P command palette** (commands + projects) — opens from any surface; ⌘P opens it too
 *    outside a project view (inside one, ⌘P opens the project palette).
 *  - **⌘F quick-find** is context-aware: inside a project it finds files; each science tab finds
 *    its own content (Library collections, Skills, Cluster machines, Analysis files); everywhere
 *    else (dashboard, Workflows) this shell finds a project to jump to.
 *
 * Settings is full-screen: on `/settings` the sidebar is hidden so the panel fills the window.
 * The window status bar is the bottom row, below both.
 */
export const Route = createFileRoute("/_shell")({
  component: () => (
    <AttentionProvider>
      <ShellLayout />
    </AttentionProvider>
  ),
})

function ShellLayout() {
  const [uxTheme] = useUxTheme()
  const layout = useLayoutProps(uxTheme)
  const [, , defaultAgentError] = useDefaultAgentId()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [findProjectsOpen, setFindProjectsOpen] = useState(false)
  const navigate = useNavigate()
  const { location } = useRouterState()
  useGlobalShortcuts(location.pathname, location.search, () => setPaletteOpen(true))
  const trpc = useTRPC()
  const client = useTRPCClient()
  const settings = useQuery(trpc.settings.get.queryOptions())
  const experimentPathError = useInitializeExperimentPaths(settings.data?.editor)
  const [cachedVim] = useEditorVimCache()
  const [vimSyncError, setVimSyncError] = useState<string | null>(null)
  const [vimSyncRetry, setVimSyncRetry] = useState(0)
  const vimSyncInFlight = useRef(false)
  // Retry is an explicit trigger after a failed settings write.
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry button re-runs this sync effect
  useEffect(() => {
    const saved = settings.data?.editor.vim
    if (saved === undefined || vimSyncInFlight.current) return
    if (!editorVimChoicePending()) {
      if (saved !== cachedVim) settleEditorVimChoice(saved)
      return
    }
    if (saved === cachedVim) {
      settleEditorVimChoice(saved)
      setVimSyncError(null)
      return
    }
    vimSyncInFlight.current = true
    let writeSucceeded = false
    void client.settings.updateEditor
      .mutate({ vim: cachedVim })
      .then(async () => {
        const result = await settings.refetch()
        if (result.isError) throw result.error
        if (readEditorVimChoice() === cachedVim) {
          settleEditorVimChoice(cachedVim)
        }
        writeSucceeded = true
        setVimSyncError(null)
      })
      .catch((cause: unknown) => setVimSyncError(`Could not save Vim mode: ${String(cause)}`))
      .finally(() => {
        vimSyncInFlight.current = false
        if (writeSucceeded && editorVimChoicePending()) setVimSyncRetry((value) => value + 1)
      })
  }, [cachedVim, client, settings.data?.editor.vim, settings.refetch, vimSyncRetry])
  const setupGateMode = readSetupGateMode(window.location.search)
  const isSetup = location.pathname === "/setup"
  const [setupFinished, setSetupFinished] = useState(false)
  const t = useTranslate()
  const redirectToSetup =
    settings.data !== undefined &&
    shouldRedirectToSetup(settings.data.agents.setupCompleted, location.pathname, setupGateMode)
  const awaitingSetupDecision =
    setupGateMode === "honor" && !isSetup && settings.data === undefined && settings.isPending
  const isSettings = location.pathname.startsWith("/settings")
  useSyncExternalStore(subscribeQuickEditor, quickEditorRevision, quickEditorRevision)
  const isFullScreen = isSettings || isSetup || redirectToSetup || awaitingSetupDecision

  useEffect(() => {
    if (redirectToSetup) void navigate({ to: "/setup", replace: true })
  }, [navigate, redirectToSetup])

  // Keep the macOS traffic lights in sync with the layout: they ride the title-bar
  // strip above the main panel only when the sidebar is shown AND collapsed, and sit
  // on the sidebar header otherwise (expanded, or a full-screen route).
  const [collapsed] = useSidebarCollapsed()
  const [showStatusBar, setShowStatusBar] = useShowStatusBar()
  const [footerClosed, setFooterClosed] = useState(false)
  // Turning the footer on again also ends the notice, so it cannot appear later.
  useEffect(() => {
    if (showStatusBar) setFooterClosed(false)
  }, [showStatusBar])
  const [sessionSlot, setSessionSlot] = useState<HTMLElement | null>(null)
  useTitleBarTrafficLights({ sidebarShown: !isFullScreen, collapsed })

  // ⌘F (the `quick-open` shortcut) is context-aware. The project view (files) and every science
  // tab (Library collections, Skills, Cluster machines, Analysis files) own ⌘F for their own
  // content, so the shell only handles it on the remaining surfaces (dashboard, Workflows, …) —
  // where it finds a project to jump to. Reading the path from a ref keeps the listener stable.
  const pathRef = useRef(location.pathname)
  pathRef.current = location.pathname
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!eventMatchesShortcut(event, "quick-open")) return
      const path = pathRef.current
      if (isProjectPath(path) || path.startsWith("/science/")) return
      event.preventDefault()
      setFindProjectsOpen(true)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const content = (
    <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
      {defaultAgentError && !localServerOff() ? (
        <WindowNotice message={defaultAgentError} role="alert" testId="default-agent-error" />
      ) : null}
      {experimentPathError && <WindowNotice message={experimentPathError} role="alert" />}
      {vimSyncError ? (
        <WindowNotice
          key={vimSyncRetry}
          message={vimSyncError}
          role="alert"
          testId="vim-sync-error"
          action={
            <button
              type="button"
              onClick={() => {
                setVimSyncError(null)
                setVimSyncRetry((value) => value + 1)
              }}
            >
              Retry
            </button>
          }
        />
      ) : null}
      {setupFinished && !isSetup ? (
        <WindowNotice
          role="status"
          testId="setup-finished-notice"
          message={t("You can run the setup wizard again at any time from Settings.")}
        />
      ) : null}
      {footerClosed && !showStatusBar ? (
        <WindowNotice
          role="status"
          testId="footer-hidden-notice"
          message={t("Footer hidden. Go to Settings > Appearance to turn it on again.")}
          onDismiss={() => setFooterClosed(false)}
        />
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <SetupCompletionContext.Provider value={setSetupFinished}>
          <WindowFooterSlot.Provider value={sessionSlot}>
            <Outlet />
          </WindowFooterSlot.Provider>
        </SetupCompletionContext.Provider>
      </div>
    </main>
  )

  return (
    <ChatSearchProvider>
      <ProjectActivityProvider>
        <AddProjectControllerProvider>
          <NewFileControllerProvider>
            <WorkspaceRecoveryController />
            {/* Notification clicks open their target in the main window only. */}
            {isTasksWindow() ? null : <NotificationBridge />}
            <AgentShortcuts pathname={location.pathname} search={location.search} />
            <DictationController>
              {redirectToSetup || awaitingSetupDecision ? (
                <div
                  data-testid="setup-gate-loading"
                  className="flex h-screen w-screen bg-background text-foreground"
                />
              ) : (
                <div
                  {...layout}
                  className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground"
                >
                  <div className="flex min-h-0 flex-1 overflow-hidden">
                    {isFullScreen ? null : <Sidebar />}
                    {content}
                  </div>
                  {showStatusBar && !isSetup && !redirectToSetup ? (
                    <StatusBar
                      onOpenPalette={() => setPaletteOpen(true)}
                      onHide={() => {
                        setShowStatusBar(false)
                        setFooterClosed(true)
                      }}
                      sessionSlot={setSessionSlot}
                    />
                  ) : (
                    <UxThemeMenu hiddenTrigger />
                  )}
                  {!isSetup && !isTasksWindow() && <ChatCleanupNotices />}
                </div>
              )}
            </DictationController>
            {settings.data === undefined && settings.isPending ? <ServerStartingNotice /> : null}
            {paletteOpen ? (
              <Suspense fallback={null}>
                <CommandPalette onClose={() => setPaletteOpen(false)} />
              </Suspense>
            ) : null}
            {findProjectsOpen ? <ProjectsFind onClose={() => setFindProjectsOpen(false)} /> : null}
            <QuickAddTodo />
          </NewFileControllerProvider>
        </AddProjectControllerProvider>
      </ProjectActivityProvider>
    </ChatSearchProvider>
  )
}

/** How long the first settings load may take before the window says the server is starting. */
const SERVER_STARTING_NOTICE_MS = 3_000

/**
 * Shown while the first settings load waits for the PI Lab server, once that
 * takes longer than {@link SERVER_STARTING_NOTICE_MS} (a slow server start).
 */
function ServerStartingNotice() {
  const t = useTranslate()
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), SERVER_STARTING_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [])
  if (!visible) return null
  return (
    <WindowNotice
      message={t("Starting the PI Lab server…")}
      role="status"
      testId="server-starting"
    />
  )
}

/** ⌘F outside a project/Library: fuzzy-find an opened project and jump to it. */
function ProjectsFind({ onClose }: { onClose: () => void }) {
  const t = useTranslate()
  const toDisplayPath = useDisplayPath()
  const navigate = useNavigate()
  const trpc = useTRPC()
  const projects = useQuery(trpc.projects.list.queryOptions()).data ?? []
  const items: QuickFindItem[] = projects.map((project) => ({
    id: project.id,
    label: project.name,
    hint: toDisplayPath(project.repoPath),
    icon: FolderGit2,
  }))
  return (
    <QuickFind
      ariaLabel={t("Find a project")}
      placeholder={t("Find a project…")}
      items={items}
      emptyText={t(projects.length === 0 ? "No projects yet" : "No matching projects")}
      onSelect={(item) =>
        void navigate({ to: "/projects/$projectId", params: { projectId: item.id } })
      }
      onClose={onClose}
    />
  )
}
