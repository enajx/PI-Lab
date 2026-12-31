import { cn } from "@pi-lab/ui"
import { NotebookPen, PanelRightOpen } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { EdgeResizeHandle } from "../../../../../components/EdgeResizeHandle"
import { headerIconButtonClass } from "../../../../../components/HeaderShortcuts/HeaderShortcuts"
import { useTranslate } from "../../../../../i18n/language"
import {
  SCIENCE_PANEL_MAX_WIDTH,
  SCIENCE_PANEL_MIN_WIDTH,
  useResearchDiaryOpen,
  useSciencePanelTabToggles,
} from "../../../../../preferences/preferences"
import {
  DIARY_TAB_ID,
  EXPERIMENT_PREFIX,
  type RightSidebarLeadingTab,
  type RightSidebarTabVisibility,
  SUMMARY_TAB_ID,
} from "../../../projects/components/RightSidebar"
import { ProjectDocumentsCard } from "./ProjectDocumentsCard"
import { fitPanelRow, type PanelRowFit, type PanelRowInput } from "./panelFit"

/** Tasks shows Project Summary until the user shows more tabs in the pin menu. */
function tabShownByDefault(id: string): boolean {
  return id === SUMMARY_TAB_ID
}

/**
 * Whether a view's right panel is collapsed, and the tab it shows (a right sidebar
 * tab id). Both are the view's own.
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
  /** The tabs the view shows, chosen in the pin menu and saved, or null to show them all (LaTeX Editor). */
  tabVisibility: RightSidebarTabVisibility | null
}

/** The sessionStorage key of the last right panel tab in Tasks. */
const PANEL_TAB_KEY = "pi-lab.sciencePanel.tab.tasks"

/**
 * The right panel state of Tasks (see {@link SciencePanelState}). It starts as the user
 * last left it (`useResearchDiaryOpen`), collapsed the first time; the top bar diary
 * button also saves that choice. The panel opens on the Project Summary the first time,
 * then on its last tab, kept for the app session (sessionStorage).
 * The tabs shown are the default ({@link tabShownByDefault}) with the changes
 * made in the pin menu, which are saved. Asking for a hidden tab (the diary button)
 * shows it again.
 */
export function useSciencePanel(): SciencePanelState {
  const [startOpen, setStartOpen] = useResearchDiaryOpen()
  const [collapsed, setCollapsed] = useState(!startOpen)
  const [toggles, setToggles] = useSciencePanelTabToggles()
  const shown = useCallback(
    (id: string) => tabShownByDefault(id) !== toggles.includes(id),
    [toggles],
  )
  const setShown = useCallback(
    (id: string, next: boolean) => {
      if (shown(id) === next) return
      setToggles(toggles.includes(id) ? toggles.filter((x) => x !== id) : [...toggles, id])
    },
    [setToggles, shown, toggles],
  )
  const [documentsTab, setTab] = useState(() => {
    const stored = window.sessionStorage.getItem(PANEL_TAB_KEY)
    return stored !== null && shown(stored) ? stored : SUMMARY_TAB_ID
  })
  const setDocumentsTab = useCallback(
    (id: string) => {
      // A detail tab is temporary and its id belongs to one project only.
      if (!id.startsWith(EXPERIMENT_PREFIX)) {
        setShown(id, true)
        window.sessionStorage.setItem(PANEL_TAB_KEY, id)
      }
      setTab(id)
    },
    [setShown],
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
 * Fit a view's row (the main card and the right panel, whose saved width and drawn
 * minimum are given) in its width with no horizontal scrolling; see {@link fitPanelRow}.
 * While there is no room the panel is drawn collapsed, but `panel.collapsed` (the
 * user's choice) is kept. Opening it then (its expand button, the top bar diary
 * button) squeezes the main card, until the row has room again or the user collapses it.
 */
export function useSciencePanelRow(
  panel: SciencePanelState,
  savedPanelWidth: [number, (next: number) => void],
  panelMin: number,
  main: PanelRowInput["main"],
): SciencePanelRow {
  const [rowRef, available] = useMeasuredWidth()
  const [savedWidth, persistWidth] = savedPanelWidth
  const [width, setWidth] = useState(savedWidth)
  useEffect(() => setWidth(savedWidth), [savedWidth])
  const [squeezeOpen, setSqueezeOpen] = useState(false)
  const input: PanelRowInput = {
    available,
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
 * The Tasks right panel while collapsed: a thin bar card of its own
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
  /** The selected project, or null for Tasks "All projects". */
  project: { id: string; name: string } | null
  /** Collapsed state and tab, fitted to the row ({@link useSciencePanelRow}). */
  panel: SciencePanelState
  /** The panel's saved and drawn width ({@link useSciencePanelRow}). */
  width: SciencePanelWidth
  /**
   * The open task as a closable tab. With no project, its content is the entire panel.
   */
  taskTab: RightSidebarLeadingTab | null
  /** Open a file of the Files tab in the Project view. */
  onOpenFile: (relPath: string) => void
  /** Open an agent or a terminal in the Project view. */
  onNewPane: (kind: "agent" | "terminal") => void
}

/**
 * The right panel of Tasks: one rounded card, the project view's right sidebar with
 * document tabs (Summary, Files, Research, TODOs, Diary and pinned panels) and the open
 * task. The sidebar's collapse button collapses the panel (the view then draws
 * {@link SciencePanelCollapsedBar}). The panel resizes from the gap on its left.
 */
export function ScienceSessionPanel({
  project,
  panel,
  width,
  taskTab,
  onOpenFile,
  onNewPane,
}: ScienceSessionPanelProps) {
  const { collapsed, setCollapsed, setDocumentsTab } = panel

  // Collapsed, nothing is drawn but the tree stays mounted (hidden).
  return (
    <aside
      data-testid="science-sessions"
      data-collapsed={collapsed}
      hidden={collapsed}
      className={collapsed ? "hidden" : "relative flex min-h-0 shrink-0 flex-col"}
      style={collapsed ? undefined : { width: width.drawn }}
    >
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
          showSummary
          activeId={panel.documentsTab}
          onActiveIdChange={setDocumentsTab}
          onCollapse={() => setCollapsed(true)}
          onOpenFile={onOpenFile}
          onNewPane={onNewPane}
          tabVisibility={panel.tabVisibility}
          leadingTabs={taskTab ? [taskTab] : []}
        />
      ) : taskTab && !collapsed ? (
        <div
          data-testid={`panel-${taskTab.id}`}
          className="ux-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border"
        >
          {taskTab.content}
        </div>
      ) : null}
    </aside>
  )
}
