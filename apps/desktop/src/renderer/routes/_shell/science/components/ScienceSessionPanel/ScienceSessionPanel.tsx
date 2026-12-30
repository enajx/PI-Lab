import type { AgentSessionOrigin } from "@pi-lab/local-db"
import { DEFAULT_EDITOR_SETTINGS, type EditorSettings } from "@pi-lab/local-db/editor-settings"
import { Button, cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Bot,
  NotebookPen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  TerminalSquare,
  X,
} from "lucide-react"
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { EdgeResizeHandle } from "../../../../../components/EdgeResizeHandle"
import { headerIconButtonClass } from "../../../../../components/HeaderShortcuts/HeaderShortcuts"
import { EditorSettingsMenu } from "../../../../../Editor/components/EditorSettingsMenu"
import type { OpenBuffer } from "../../../../../Editor/hooks/useEditorBuffers"
import type { RetainedBuffers } from "../../../../../Editor/hooks/useEditorBuffers/useEditorBuffers"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import {
  readRestoreProjectTabs,
  SCIENCE_PANEL_MAX_WIDTH,
  SCIENCE_PANEL_MIN_WIDTH,
  useResearchDiaryOpen,
  useSciencePanelTabToggles,
} from "../../../../../preferences/preferences"
import { overlayIsOpen } from "../../../../../shortcuts/keyGuards"
import { useTRPC, useTRPCClient } from "../../../../../trpc/react"
import { registerProjectEditor } from "../../../projects/-workspaceEditorOperations"
import {
  readProjectPinnedPanels,
  readProjectWorkspaceState,
  type SessionPanelView,
  sessionPanelWorkspaceKey,
  workspaceRecovery,
  writeProjectPinnedPanels,
  writeProjectWorkspaceState,
} from "../../../projects/-workspaceState"
import { CentralPanel, useCentralPanel } from "../../../projects/components/CentralPanel"
import {
  useNewSessionShortcut,
  useOpenNewSession,
} from "../../../projects/components/CentralPanel/newSessionShortcut"
import type {
  CentralPanelRestoreState,
  SessionPane,
} from "../../../projects/components/CentralPanel/useCentralPanel"
import {
  DIARY_TAB_ID,
  EXPERIMENT_PREFIX,
  FILES_TAB_ID,
  type RightSidebarLeadingTab,
  type RightSidebarTabVisibility,
  SUMMARY_TAB_ID,
} from "../../../projects/components/RightSidebar"
import { ProjectDocumentsCard } from "./ProjectDocumentsCard"
import { fitPanelRow, type PanelRowFit, type PanelRowInput } from "./panelFit"
import type { FocusSessionRequest } from "./sessionViewSearch"

/**
 * A tab for the panel to open, asked for outside it: a session a top bar button
 * started, or a notebook (Open notebook in the Analysis preview). The panel opens it
 * only while showing `projectId`.
 */
export type ScienceSessionRequest =
  | { projectId: string; pane: Omit<SessionPane, "id"> }
  | { projectId: string; notebookRelPath: string }
  | { projectId: string; fileRelPath: string }
  /** Open a new pane: the agent chooser, the remembered agent, a terminal or a new Markdown file. */
  | { projectId: string; create: "agentChooser" | "agent" | "terminal" | "markdown" }

/**
 * Turn an agent to focus into a session request for the panel, once per session:
 * `setRequest` gets it when `focus` names a new session of `projectId`.
 */
export function useFocusSessionRequest(
  projectId: string | undefined,
  focus: FocusSessionRequest | null,
  setRequest: (request: ScienceSessionRequest) => void,
): void {
  const sessionId = focus?.sessionId
  const agentId = focus?.agentId
  const agentLabel = focus?.agentLabel
  useEffect(() => {
    if (!projectId || !sessionId || !agentId || !agentLabel) return
    setRequest({
      projectId,
      pane: {
        kind: "agent",
        sessionId,
        label: agentLabel,
        launch: { type: "agent", agentId, workspaceMode: "policy" },
      },
    })
  }, [agentId, agentLabel, projectId, sessionId, setRequest])
}

/** Id of the Sessions tab, first in the Analysis right panel. */
export const SESSIONS_TAB_ID = "sessions"

/** The tabs Analysis shows until the user changes them in the pin menu. */
const ANALYSIS_DEFAULT_TABS: readonly string[] = [
  SESSIONS_TAB_ID,
  FILES_TAB_ID,
  "experiments",
  DIARY_TAB_ID,
]

/** Analysis starts with Sessions, Files, Experiments and Diary. Tasks starts with Project Summary. */
function tabShownByDefault(view: SessionPanelView, id: string): boolean {
  return view === "analysis" ? ANALYSIS_DEFAULT_TABS.includes(id) : id === SUMMARY_TAB_ID
}

/**
 * Whether a view's right panel is collapsed, and the tab it shows (a right sidebar
 * tab id; in Analysis also {@link SESSIONS_TAB_ID}). Both are the view's own.
 */
export interface SciencePanelState {
  collapsed: boolean
  setCollapsed: (next: boolean) => void
  /** The tab shown (a right sidebar tab id). */
  documentsTab: string
  setDocumentsTab: (id: string) => void
  /** Open the panel on the Diary tab. */
  showDiary: () => void
  /** The top bar diary button: {@link showDiary}, or while the Diary tab shows, hide the panel. */
  toggleDiary: () => void
  /** The tabs the view shows, chosen in the pin menu and saved per view, or null to show them all (LaTeX Editor). */
  tabVisibility: RightSidebarTabVisibility | null
}

/** Project pins are shared, but Analysis decides which pins are shown here. */
export function analysisFilePins(projectId: string | null, panel: SciencePanelState) {
  const show = (path: string) => {
    panel.setDocumentsTab(`pinned:${path}`)
    panel.setCollapsed(false)
  }
  return {
    pin(path: string): void {
      if (!projectId) return
      const pins = readProjectPinnedPanels(projectId)
      if (!pins.includes(path)) writeProjectPinnedPanels(projectId, [...pins, path])
      show(path)
    },
    open(path: string): boolean {
      if (
        !projectId ||
        !panel.tabVisibility?.shown(`pinned:${path}`) ||
        !readProjectPinnedPanels(projectId).includes(path)
      )
        return false
      show(path)
      return true
    },
    moved(from: string, to: string): void {
      if (!projectId) return
      const pins = readProjectPinnedPanels(projectId)
      if (!pins.includes(from)) return
      writeProjectPinnedPanels(
        projectId,
        Array.from(new Set(pins.map((path) => (path === from ? to : path)))),
      )
      if (panel.documentsTab === `pinned:${from}`) panel.setDocumentsTab(`pinned:${to}`)
      else if (panel.tabVisibility?.shown(`pinned:${from}`))
        panel.tabVisibility.setShown(`pinned:${to}`, true)
    },
  }
}

/** The sessionStorage key of a view's last right panel tab. */
function panelTabKey(view: SessionPanelView): string {
  return `pi-lab.sciencePanel.tab.${view}`
}

/**
 * The right panel state of Analysis or Tasks (see {@link SciencePanelState}). In
 * Analysis it starts collapsed. In Tasks it starts as the user last left it
 * (`useResearchDiaryOpen`), collapsed the first time; the top bar diary button
 * also saves that choice. The panel opens on `defaultTab` the first time (Sessions in Analysis, the
 * Project Summary in Tasks), then on the view's last tab, kept for the app session (sessionStorage).
 * The tabs shown are the view's default ({@link tabShownByDefault}) with the changes
 * made in the pin menu, saved per view. Asking for a hidden tab (the diary button, a
 * session that opens) shows it again.
 */
export function useSciencePanel(view: SessionPanelView, defaultTab: string): SciencePanelState {
  const [startOpen, setStartOpen] = useResearchDiaryOpen()
  // Analysis opens with the panel collapsed, so the data gets the room.
  const [collapsed, setCollapsed] = useState(view === "analysis" || !startOpen)
  const [toggles, setToggles] = useSciencePanelTabToggles(view)
  const shown = useCallback(
    (id: string) => tabShownByDefault(view, id) !== toggles.includes(id),
    [toggles, view],
  )
  const setShown = useCallback(
    (id: string, next: boolean) => {
      if (shown(id) === next) return
      setToggles(toggles.includes(id) ? toggles.filter((x) => x !== id) : [...toggles, id])
    },
    [setToggles, shown, toggles],
  )
  const [documentsTab, setTab] = useState(() => {
    const stored = window.sessionStorage.getItem(panelTabKey(view))
    return stored !== null && !(view === "tasks" && stored === SESSIONS_TAB_ID) && shown(stored)
      ? stored
      : defaultTab
  })
  const setDocumentsTab = useCallback(
    (id: string) => {
      // A detail tab is temporary and its id belongs to one project only.
      if (!id.startsWith(EXPERIMENT_PREFIX)) {
        setShown(id, true)
        window.sessionStorage.setItem(panelTabKey(view), id)
      }
      setTab(id)
    },
    [setShown, view],
  )
  const showDiary = useCallback(() => {
    setCollapsed(false)
    setStartOpen(true)
    setDocumentsTab(DIARY_TAB_ID)
  }, [setDocumentsTab, setStartOpen])
  const toggleDiary = useCallback(() => {
    if (!collapsed && documentsTab === DIARY_TAB_ID) {
      setCollapsed(true)
      setStartOpen(false)
    } else showDiary()
  }, [collapsed, documentsTab, setStartOpen, showDiary])
  const tabVisibility = useMemo(() => ({ shown, setShown }), [setShown, shown])
  return {
    collapsed,
    setCollapsed,
    documentsTab,
    setDocumentsTab,
    showDiary,
    toggleDiary,
    tabVisibility,
  }
}

/** A row's measured width in px (`Infinity` until measured or while not laid out), via a ref callback. */
export function useMeasuredWidth(): [(node: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY)
  const observer = useRef<ResizeObserver | null>(null)
  const ref = useCallback((node: HTMLElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!node) return
    const measure = () => {
      const next = node.getBoundingClientRect().width
      setWidth(next > 0 ? next : Number.POSITIVE_INFINITY)
    }
    measure()
    observer.current = new ResizeObserver(measure)
    observer.current.observe(node)
  }, [])
  useEffect(() => () => observer.current?.disconnect(), [])
  return [ref, width]
}

/** The right panel's saved width, being dragged live, and its setters. */
export interface SciencePanelWidth {
  /** The saved width (live while dragging); the drawn width can be smaller. */
  saved: number
  /** The width the panel is drawn at now. */
  drawn: number
  setWidth: (next: number) => void
  persistWidth: (next: number) => void
}

/** A view's row of cards with the right panel, fitted to the row's width (see {@link fitPanelRow}). */
export interface SciencePanelRow {
  /** Ref for the row element that is measured. */
  rowRef: (node: HTMLElement | null) => void
  fit: PanelRowFit
  /** The panel state to draw with: collapsed also while there is no room for it. */
  panel: SciencePanelState
  width: SciencePanelWidth
}

/**
 * Fit a view's row (an optional side column, the main card and the right panel,
 * whose saved width and drawn minimum are given) in its width with no horizontal scrolling; see {@link fitPanelRow}. While
 * there is no room the panel is drawn collapsed, but `panel.collapsed` (the
 * user's choice) is kept. Opening it then (its expand button, the top bar diary
 * button, a session that opens) squeezes the others to their minimums, until the
 * row has room again or the user collapses it.
 */
export function useSciencePanelRow(
  panel: SciencePanelState,
  savedPanelWidth: [number, (next: number) => void],
  panelMin: number,
  side: PanelRowInput["side"],
  main: PanelRowInput["main"],
): SciencePanelRow {
  const [rowRef, available] = useMeasuredWidth()
  const [savedWidth, persistWidth] = savedPanelWidth
  const [width, setWidth] = useState(savedWidth)
  useEffect(() => setWidth(savedWidth), [savedWidth])
  const [squeezeOpen, setSqueezeOpen] = useState(false)
  const input: PanelRowInput = {
    available,
    side,
    main,
    panel: { wanted: width, min: panelMin },
    userCollapsed: panel.collapsed,
    squeezeOpen: false,
  }
  const natural = fitPanelRow(input)
  const fit = squeezeOpen ? fitPanelRow({ ...input, squeezeOpen: true }) : natural
  // Room again (or collapsed by the user): the next shortage collapses the panel again.
  useEffect(() => {
    if (squeezeOpen && natural.open) setSqueezeOpen(false)
  }, [natural.open, squeezeOpen])
  const {
    setCollapsed: setUserCollapsed,
    toggleDiary: userToggleDiary,
    showDiary: userShowDiary,
  } = panel
  const setCollapsed = useCallback(
    (next: boolean) => {
      setSqueezeOpen(!next)
      setUserCollapsed(next)
    },
    [setUserCollapsed],
  )
  const showDiary = useCallback(() => {
    setSqueezeOpen(true)
    userShowDiary()
  }, [userShowDiary])
  const forced = fit.forcedCollapsed
  const toggleDiary = useCallback(() => {
    if (forced) showDiary()
    else userToggleDiary()
  }, [forced, showDiary, userToggleDiary])
  return {
    rowRef,
    fit,
    panel: { ...panel, collapsed: !fit.open, setCollapsed, showDiary, toggleDiary },
    width: { saved: width, drawn: fit.panel, setWidth, persistWidth },
  }
}

/**
 * The button that shows a collapsed right panel again. A collapsed panel draws
 * nothing, so like the project view's right sidebar the button sits at the right
 * end of the toolbar of the card next to it.
 */
export function PanelExpandButton({
  testId,
  label,
  help,
  onClick,
}: {
  testId: string
  label: string
  help: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      title={label}
      aria-label={label}
      data-feature-help={help}
      onClick={onClick}
      className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <PanelRightOpen className="size-4" aria-hidden />
    </button>
  )
}

/**
 * The Analysis and Tasks right panel while collapsed: a thin bar card of its own
 * holding the expand button, or null while the panel is open.
 */
export function SciencePanelCollapsedBar({
  testId,
  panel,
}: {
  testId: string
  panel: SciencePanelState
}) {
  const t = useTranslate()
  if (!panel.collapsed) return null
  return (
    <div
      data-testid={testId}
      className="ux-panel flex w-9 shrink-0 flex-col items-center rounded-lg border border-panel-border py-1"
    >
      <PanelExpandButton
        testId="science-sessions-expand"
        label={t("Show sessions")}
        help={t(
          "Open the panel with this project's agent and terminal sessions and its documents.",
        )}
        onClick={() => panel.setCollapsed(false)}
      />
    </div>
  )
}

/**
 * The top bar Research diary button of a view with a right panel: icon-only,
 * pressed while the documents show the Diary tab. It opens the panel on the Diary
 * tab, or while that shows, hides it. `disabled` (no project chosen) asks to pick one.
 */
export function SciencePanelDiaryButton({
  testId,
  panel,
  disabled,
}: {
  testId: string
  panel: SciencePanelState
  disabled: boolean
}) {
  const t = useTranslate()
  const shown = !disabled && !panel.collapsed && panel.documentsTab === DIARY_TAB_ID
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={t("Research journal")}
      aria-pressed={shown}
      title={disabled ? t("Pick a project") : t("Research journal")}
      data-feature-label={t("Research journal")}
      data-feature-help={t("Open the right panel on the chosen project's research journal")}
      disabled={disabled}
      onClick={panel.toggleDiary}
      className={cn(headerIconButtonClass, shown && "text-foreground")}
    >
      <NotebookPen className="size-3.5 shrink-0" aria-hidden />
    </button>
  )
}

interface ScienceSessionPanelProps {
  view: SessionPanelView
  /** The selected project, or null for Tasks "All projects". */
  project: { id: string; name: string } | null
  /** Collapsed state and tab, fitted to the row ({@link useSciencePanelRow}). */
  panel: SciencePanelState
  /** The panel's saved and drawn width ({@link useSciencePanelRow}). */
  width: SciencePanelWidth
  /** A started session to open as a tab, or null. */
  openSession: ScienceSessionRequest | null
  /** Called once `openSession` is open, so the caller can clear it. */
  onSessionOpened: () => void
  /**
   * The open task as a closable tab. With no project, its content is the entire panel.
   */
  taskTab: RightSidebarLeadingTab | null
  onOpenFile?: (relPath: string) => void
  /** Open an agent or a terminal elsewhere (Tasks), or null to open it in the Sessions tab. */
  onNewPane: ((kind: "agent" | "terminal") => void) | null
}

/**
 * The right panel of Tasks and Analysis: one rounded card, the project view's right
 * sidebar with document tabs (Files, Research, TODOs, Diary and pinned panels). Tasks
 * also shows its open task. The Analysis Sessions tab holds the agent and terminal sessions
 * (the same central panel as the LaTeX Editor, with its "+", agent and terminal
 * buttons), which start in the selected project's main folder. They stay mounted,
 * hidden, while another tab shows or the panel is collapsed, so notebooks and
 * terminals do not reload. The sidebar's collapse button collapses the panel (the
 * view then draws {@link SciencePanelCollapsedBar}). The panel resizes from the gap
 * on its left; the width is one saved value for Analysis and Tasks. A session that
 * opens (a top bar button, ⌘T, a notebook, a file from the Files tab) shows the
 * Sessions tab and opens the panel. ⌘T (Settings → Shortcuts) opens a session here,
 * collapsed or not. Its tabs are kept per project and view, like the LaTeX Editor's.
 * With no project chosen in Analysis, ⌘T and the session buttons ask to pick one.
 */
export function ScienceSessionPanel({
  view,
  project,
  panel,
  width,
  openSession,
  onSessionOpened,
  taskTab,
  onOpenFile,
  onNewPane,
}: ScienceSessionPanelProps) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const editorSettingsQuery = useQuery(trpc.settings.get.queryOptions())
  const editorSettings: EditorSettings = editorSettingsQuery.data?.editor ?? DEFAULT_EDITOR_SETTINGS
  const updateEditorSettings = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
      },
    }),
  )
  const { collapsed, setCollapsed, setDocumentsTab } = panel
  const expand = useCallback(() => setCollapsed(false), [setCollapsed])
  const showSessionTab = view === "analysis"
  const sessionsShown = !collapsed && panel.documentsTab === SESSIONS_TAB_ID
  // What the Files tab or the + menu opens, until the Sessions tab has opened it.
  const [ownRequest, setOwnRequest] = useState<ScienceSessionRequest | null>(null)
  const request = openSession ?? ownRequest
  const requestOpened = useCallback(() => {
    if (openSession) onSessionOpened()
    else setOwnRequest(null)
  }, [onSessionOpened, openSession])

  // Collapsed, nothing is drawn but the tree stays mounted (hidden), so the sessions
  // keep running.
  return (
    <aside
      data-testid="science-sessions"
      data-collapsed={collapsed}
      hidden={collapsed}
      className={collapsed ? "hidden" : "relative flex min-h-0 shrink-0 flex-col"}
      style={collapsed ? undefined : { width: width.drawn }}
    >
      {updateEditorSettings.error && (
        <WindowNotice
          key={updateEditorSettings.submittedAt}
          role="alert"
          testId="science-settings-error"
          message={updateEditorSettings.error.message}
        />
      )}
      {collapsed ? null : (
        <EdgeResizeHandle
          side="left"
          width={width.drawn}
          onResize={width.setWidth}
          onResizeEnd={width.persistWidth}
          onCollapse={() => setCollapsed(true)}
          min={SCIENCE_PANEL_MIN_WIDTH}
          max={SCIENCE_PANEL_MAX_WIDTH}
          testId="science-sessions-edge-drag"
        />
      )}
      {project ? (
        <ProjectDocumentsCard
          key={project.id}
          projectId={project.id}
          hidden={collapsed}
          showSummary={view === "tasks"}
          showExperiments={view === "analysis"}
          // Collapsed, only the Sessions content stays mounted: the other tabs unmount,
          // so the diary saves its unsaved edits on leaving, as it does on a tab switch.
          activeId={collapsed && showSessionTab ? SESSIONS_TAB_ID : panel.documentsTab}
          onActiveIdChange={setDocumentsTab}
          onCollapse={() => setCollapsed(true)}
          onOpenFile={
            onOpenFile ??
            ((relPath) => {
              if (showSessionTab && analysisFilePins(project.id, panel).open(relPath)) return
              setOwnRequest({ projectId: project.id, fileRelPath: relPath })
            })
          }
          onNewPane={
            onNewPane ??
            ((kind) =>
              setOwnRequest({
                projectId: project.id,
                create: kind === "agent" ? "agentChooser" : "terminal",
              }))
          }
          tabVisibility={panel.tabVisibility}
          // In Analysis the header's settings are the session editor settings, and the
          // Sessions card has no toolbar row (the preview header has its pane buttons).
          settingsMenu={
            view === "analysis" ? (
              <EditorSettingsMenu
                settings={editorSettings}
                onChange={(patch) => updateEditorSettings.mutate(patch)}
              />
            ) : null
          }
          leadingTabs={[
            ...(showSessionTab
              ? [
                  {
                    id: SESSIONS_TAB_ID,
                    label: t("Sessions"),
                    description: t("This project's agent and terminal sessions."),
                    content: (
                      <ProjectSessions
                        view={view}
                        project={project}
                        hidden={!sessionsShown}
                        panel={panel}
                        openSession={request?.projectId === project.id ? request : null}
                        onSessionOpened={requestOpened}
                      />
                    ),
                    onClose: null,
                  },
                ]
              : []),
            ...(taskTab ? [taskTab] : []),
          ]}
        />
      ) : (
        <>
          {showSessionTab ? (
            <NoProjectSessions
              collapsed={collapsed || taskTab !== null}
              onCollapse={() => setCollapsed(true)}
              onExpand={expand}
            />
          ) : null}
          {taskTab && !collapsed ? (
            <div
              data-testid={`panel-${taskTab.id}`}
              className="ux-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border"
            >
              {taskTab.content}
            </div>
          ) : null}
        </>
      )}
    </aside>
  )
}

interface SessionsBodyProps {
  /** Whether the sessions are not shown (another tab, or the panel collapsed). */
  hidden: boolean
  panel: SciencePanelState
}

interface OpenSessionProps {
  openSession: ScienceSessionRequest | null
  onSessionOpened: () => void
}

/** Resolve the project's main-checkout workspace, then show its sessions. */
function ProjectSessions({
  view,
  project,
  hidden,
  panel,
  openSession,
  onSessionOpened,
}: SessionsBodyProps &
  OpenSessionProps & { view: SessionPanelView; project: { id: string; name: string } }) {
  const trpc = useTRPC()
  const ensureMain = useMutation(trpc.workspaces.ensureMain.mutationOptions())
  const t = useTranslate()
  const { mutate: loadWorkspace } = ensureMain
  useEffect(() => loadWorkspace({ projectId: project.id }), [loadWorkspace, project.id])
  const workspaceId = ensureMain.data?.id
  if (hidden && ensureMain.error) return null
  if (ensureMain.error) {
    return (
      <WindowNotice
        role="alert"
        testId="science-sessions-error"
        persistent
        action={
          <Button size="sm" onClick={() => loadWorkspace({ projectId: project.id })}>
            {t("Retry")}
          </Button>
        }
        message={ensureMain.error.message}
      />
    )
  }
  if (!workspaceId) return null
  return (
    <SessionsBody
      view={view}
      project={project}
      workspaceId={workspaceId}
      hidden={hidden}
      panel={panel}
      openSession={openSession}
      onSessionOpened={onSessionOpened}
    />
  )
}

/** The central panel for one project's workspace, with its tabs kept per view. */
function SessionsBody({
  view,
  project,
  workspaceId,
  hidden,
  panel,
  openSession,
  onSessionOpened,
}: SessionsBodyProps &
  OpenSessionProps & {
    view: SessionPanelView
    project: { id: string; name: string }
    workspaceId: string
  }) {
  const trpc = useTRPC()
  const client = useTRPCClient()
  const queryClient = useQueryClient()
  const settingsQuery = useQuery(trpc.settings.get.queryOptions())
  const settings: EditorSettings = settingsQuery.data?.editor ?? DEFAULT_EDITOR_SETTINGS
  const updateEditor = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
      },
    }),
  )
  const [filesPanelOpen, setFilesPanelOpen] = useState(false)

  // Tabs are kept with the same recovery store as the LaTeX Editor, under their own key,
  // and only for this workspace.
  const stateKey = sessionPanelWorkspaceKey(view, project.id)
  const restoredState = useRef(restorableState(stateKey, workspaceId)).current
  const onStateChange = useCallback(
    (state: CentralPanelRestoreState) => writeProjectWorkspaceState(stateKey, state, workspaceId),
    [stateKey, workspaceId],
  )
  const onBuffersChange = useCallback(
    (buffers: OpenBuffer[]) => workspaceRecovery().updateBuffers(stateKey, () => buffers),
    [stateKey],
  )
  useEffect(() => () => workspaceRecovery().flush(stateKey), [stateKey])
  const retainedBuffers = useMemo<RetainedBuffers>(
    () => ({
      read: () => workspaceRecovery().read(stateKey, true)?.buffers ?? [],
      update: (update) => workspaceRecovery().updateBuffers(stateKey, update),
    }),
    [stateKey],
  )
  const { setCollapsed, setDocumentsTab } = panel
  const onShowSessions = useCallback(() => {
    setCollapsed(false)
    setDocumentsTab(SESSIONS_TAB_ID)
  }, [setCollapsed, setDocumentsTab])
  const pins = analysisFilePins(project.id, panel)
  const centre = useCentralPanel({
    client,
    workspaceId,
    projectId: project.id,
    origin: originFor(view),
    settings,
    initialState: restoredState,
    onStateChange,
    onBuffersChange,
    retainedBuffers,
  })
  const controller = {
    ...centre,
    openInCentre: centre.openFile,
    openFile: (path: string) => {
      if (!pins.open(path)) centre.openFile(path)
    },
    onFileRenamed: pins.moved,
  }
  // Lets the quit dialog save this panel's unsaved files through the mounted editor.
  const editorRef = useRef(controller)
  editorRef.current = controller
  useEffect(() => registerProjectEditor(stateKey, () => editorRef.current), [stateKey])

  // Open the panel when it has restored tabs (on its current tab), and show the
  // Sessions tab when a session opens, the agent chooser opens or a launch fails, so
  // nothing happens out of sight.
  const sessionCount = controller.sessions.length
  const seenSessions = useRef(sessionCount)
  useEffect(() => {
    if (sessionCount > seenSessions.current) onShowSessions()
    seenSessions.current = sessionCount
  }, [onShowSessions, sessionCount])
  const restoredTabs = (restoredState?.buffers.length ?? 0) > 0 || seenSessions.current > 0
  useEffect(() => {
    if (restoredTabs) setCollapsed(false)
  }, [setCollapsed, restoredTabs])
  useEffect(() => {
    if (controller.agentChooserOpen || controller.launchError) onShowSessions()
  }, [controller.agentChooserOpen, controller.launchError, onShowSessions])

  // A session a top bar button started, a notebook or a file to open, opens here as a
  // tab and shows the Sessions tab.
  const attachSession = controller.attachSession
  const openNotebook = controller.openNotebook
  const openFile = centre.openFile
  const { openAgentChooser, openAgent, openTerminal, openNewMarkdown } = controller
  useEffect(() => {
    if (!openSession) return
    if ("pane" in openSession) attachSession(openSession.pane)
    else if ("notebookRelPath" in openSession) openNotebook(openSession.notebookRelPath)
    else if ("fileRelPath" in openSession) openFile(openSession.fileRelPath)
    else if (openSession.create === "agentChooser") openAgentChooser()
    else if (openSession.create === "agent") openAgent()
    else if (openSession.create === "terminal") openTerminal()
    else openNewMarkdown()
    onShowSessions()
    onSessionOpened()
  }, [
    attachSession,
    onShowSessions,
    onSessionOpened,
    openFile,
    openNotebook,
    openSession,
    openAgentChooser,
    openAgent,
    openTerminal,
    openNewMarkdown,
  ])

  // While hidden the central panel's shortcuts are off, so ⌘T is handled here.
  const openNewSession = useOpenNewSession(controller)
  const t = useTranslate()
  useNewSessionShortcut(() => {
    if (!hidden || overlayIsOpen()) return false
    return openNewSession()
  })

  // The central panel stays mounted while hidden (another tab, or the panel
  // collapsed), so notebook pages keep their unsaved edits, their servers run and
  // terminals do not reload.
  return (
    <div
      hidden={hidden}
      className={hidden ? "hidden" : "relative flex min-h-0 min-w-0 flex-1 flex-col"}
    >
      {updateEditor.error && (
        <WindowNotice
          key={updateEditor.submittedAt}
          role="alert"
          testId="science-session-editor-error"
          message={updateEditor.error.message}
        />
      )}
      <CentralPanel
        launcherTitle={t("Start agents")}
        controller={controller}
        onPinFile={pins.pin}
        client={client}
        workspaceId={workspaceId}
        openFileFinder={false}
        onFileFinderOpened={() => undefined}
        projectName={project.name}
        settings={settings}
        onUpdateEditorSettings={(patch) => updateEditor.mutate(patch)}
        rightSidebarCollapsed={false}
        onExpandRightSidebar={() => undefined}
        filesPanelOpen={filesPanelOpen}
        onFilesPanelOpenChange={setFilesPanelOpen}
        hidden={hidden}
        frameless
        hideToolbar={view === "analysis"}
      />
    </div>
  )
}

/** Agents started here record the view they came from. */
function originFor(view: SessionPanelView): AgentSessionOrigin {
  return view
}

/** The saved panel state, only when it belongs to this workspace. */
function restorableState(
  stateKey: string,
  workspaceId: string,
): CentralPanelRestoreState | undefined {
  const state = readProjectWorkspaceState(stateKey, readRestoreProjectTabs())
  return state?.workspaceId === workspaceId ? state : undefined
}

/**
 * No project chosen: a Sessions card with the session buttons and the panel's
 * collapse button; ⌘T and the buttons show a notice to pick one.
 */
function NoProjectSessions({
  collapsed,
  onCollapse,
  onExpand,
}: {
  collapsed: boolean
  onCollapse: () => void
  onExpand: () => void
}) {
  const t = useTranslate()
  const [notice, setNotice] = useState(false)
  const ask = (): void => {
    onExpand()
    setNotice(true)
  }
  useNewSessionShortcut(() => {
    if (overlayIsOpen()) return false
    ask()
    return true
  })
  if (collapsed) return null
  return (
    <div className="ux-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border">
      <div className="flex shrink-0 items-center gap-0.5 border-border border-b bg-muted/30 pr-1 pl-3">
        <div className="flex min-w-0 flex-1 items-center">
          <span
            data-testid="science-sessions-header"
            className="truncate text-muted-foreground text-xs"
          >
            {t("Sessions")}
          </span>
        </div>
        <NoticeButton testId="science-sessions-add" label={t("Add pane")} onClick={ask}>
          <Plus className="size-4" aria-hidden />
        </NoticeButton>
        <NoticeButton testId="science-sessions-new-agent" label={t("New agent")} onClick={ask}>
          <Bot className="size-4" aria-hidden />
        </NoticeButton>
        <NoticeButton
          testId="science-sessions-new-terminal"
          label={t("New terminal")}
          onClick={ask}
        >
          <TerminalSquare className="size-4" aria-hidden />
        </NoticeButton>
        <ToolbarSeparator />
        <button
          type="button"
          data-testid="science-sessions-collapse"
          title={t("Hide sessions")}
          aria-label={t("Hide sessions")}
          data-feature-help={t("Collapse this panel to give the main view more room.")}
          onClick={onCollapse}
          className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <PanelRightClose className="size-4" aria-hidden />
        </button>
      </div>
      {notice ? (
        <div
          role="status"
          className="m-3 flex items-center justify-between gap-2 rounded border border-border px-3 py-2 text-xs"
        >
          <span data-testid="science-sessions-notice">{t("Pick a project to open a session")}</span>
          <button
            type="button"
            data-testid="science-sessions-dismiss-notice"
            aria-label={t("Dismiss")}
            onClick={() => setNotice(false)}
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      ) : (
        <p className="p-3 text-muted-foreground text-xs">
          {t("Sessions start in the selected project's folder.")}
        </p>
      )}
    </div>
  )
}

/** A session button that, with no project chosen, only shows the pick-a-project notice. */
function NoticeButton({
  testId,
  label,
  onClick,
  children,
}: {
  testId: string
  label: string
  onClick: () => void
  children: ReactNode
}) {
  const t = useTranslate()
  return (
    <button
      type="button"
      data-testid={testId}
      title={label}
      aria-label={label}
      data-feature-help={t("Pick a project first to open a session.")}
      onClick={onClick}
      className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      {children}
    </button>
  )
}

/** A short upright line between toolbar button groups, like the central panel's own. */
function ToolbarSeparator() {
  return <div aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
}
