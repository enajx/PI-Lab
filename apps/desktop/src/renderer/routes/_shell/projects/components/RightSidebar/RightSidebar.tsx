import { cn } from "@pi-lab/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { PanelRightClose, Pin, X } from "lucide-react"
import {
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react"
import { ThreadsPanel } from "../../../../../Chat/ThreadsPanel"
import { AddPaneMenu } from "../../../../../components/AddPaneMenu"
import {
  ExperimentDetail,
  ExperimentsList,
} from "../../../../../components/Experiments/Experiments"
import { HtmlPreview, isHtmlPath } from "../../../../../components/HtmlPreview"
import { ResearchDiaryPanel } from "../../../../../components/ResearchDiary/ResearchDiaryPanel"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import type { FileTreeEditorTabs } from "../../../../../Editor/components/FileTree"
import { FILE_DRAG_TYPE, PANEL_TAB_DRAG_TYPE } from "../../../../../Editor/fileDrag"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import {
  useRightSidebarTabOrder,
  useShowCodeChanges,
  useShowSkillsPanel,
  useUxTheme,
} from "../../../../../preferences/preferences"
import { useTRPC } from "../../../../../trpc/react"
import { useServerCapability } from "../../../../../trpc/serverCapabilities"
import { ProjectZoteroPanel } from "../../../components/ProjectZotero"
import { FileNameForm } from "../FileNameForm"
import { ArtefactsPanel } from "./components/ArtefactsPanel"
import { ChangesPanel } from "./components/ChangesPanel"
import { DocPanel } from "./components/DocPanel"
import { FilesPanel } from "./components/FilesPanel"
import { PinMenu, type PinMenuTab } from "./components/PinMenu"
import { ProjectSummaryPanel } from "./components/ProjectSummaryPanel"
import { ResearchPanel, useMainDocument } from "./components/ResearchPanel"
import { RoutinesPanel } from "./components/RoutinesPanel"
import { SkillsPanel } from "./components/SkillsPanel"
import { TodosPanel } from "./components/TodosPanel"

interface PanelRenderContext {
  gitAvailable?: boolean
  projectId: string
  workspaceId: string
  onOpenFile: (relPath: string) => void
  activeRelPath: string | null
  /** Pin a file as a right-sidebar panel (from the Files tree's right-click menu). */
  onPinFile: (relPath: string) => void
  /** Show a web page in its own tab here, or in the central panel if it is open there. */
  onOpenPage: (relPath: string) => void
  onOpenExperiment: (id: string) => void
  onSetMainFile: (relPath: string) => void
  /** Open a data file in the Analysis view (from the Files tree's right-click menu). */
  onOpenInAnalysis: (relPath: string) => void
  /** Open editor tabs, closed or moved when the Files tree deletes or renames their files. */
  editorTabs?: FileTreeEditorTabs
}

/** Tab-id prefix marking a user-pinned file panel (the rest is its relPath). */
const PINNED_PREFIX = "pinned:"

/** The relPath of a pinned tab, or `null` for a built-in tab. */
function pinnedRelPath(tabId: string): string | null {
  return tabId.startsWith(PINNED_PREFIX) ? tabId.slice(PINNED_PREFIX.length) : null
}

function basename(relPath: string): string {
  return relPath.split("/").pop() ?? relPath
}

/** Id of the optional Research journal tab. */
export const DIARY_TAB_ID = "diary"

/** A tab in the right sidebar: a label + the panel it reveals. */
interface PanelTab {
  id: string
  label: string
  description: string
  render: (context: PanelRenderContext) => ReactNode
}

/** Id of the project status and summary tab. */
export const SUMMARY_TAB_ID = "summary"

const SUMMARY_TAB: PanelTab = {
  id: SUMMARY_TAB_ID,
  label: "Summary",
  description: "Read the project summary and current status.",
  render: ({ projectId, workspaceId }) => (
    <ProjectSummaryPanel projectId={projectId} workspaceId={workspaceId} />
  ),
}

/** Project panels available to views that opt in. */
const PROJECT_TABS: readonly PanelTab[] = [
  {
    id: "threads",
    label: "Threads",
    description: "View subagents and chat with project agents.",
    render: ({ projectId }) => (
      <ThreadsPanel key={projectId} projectId={projectId} sessionId={null} />
    ),
  },
  SUMMARY_TAB,
  {
    id: "artefacts",
    label: "Artefacts",
    description: "Open recent figures and reports.",
    render: ({ workspaceId, onOpenFile, onOpenPage }) => (
      <ArtefactsPanel workspaceId={workspaceId} onOpenFile={onOpenFile} onOpenPage={onOpenPage} />
    ),
  },
  {
    id: "routines",
    label: "Routines",
    description: "View enabled routines and routines that have run in this project.",
    render: ({ projectId }) => <RoutinesPanel projectId={projectId} />,
  },
]
export const EXPERIMENT_PREFIX = "experiment:"
const EXPERIMENTS_TAB: PanelTab = {
  id: "experiments",
  label: "Experiments",
  description: "View experiment runs and live metrics.",
  render: ({ projectId, onOpenExperiment }) => (
    <ExperimentsList projectId={projectId} onOpen={onOpenExperiment} />
  ),
}

const ZOTERO_TAB: PanelTab = {
  id: "zotero",
  label: "Zotero",
  description: "Browse the project’s Zotero collections.",
  render: ({ projectId }) => <ProjectZoteroPanel key={projectId} projectId={projectId} />,
}

const BASE_TABS: readonly PanelTab[] = [
  {
    id: "research",
    label: "Research",
    description:
      "Read the project's selected main Markdown file, where durable context and findings are kept.",
    render: ({ workspaceId }) => <ResearchPanel workspaceId={workspaceId} />,
  },
  {
    id: "todos",
    label: "TODOs",
    description: "View the project's selected task Markdown file.",
    render: ({ projectId, workspaceId, onOpenFile, editorTabs }) => (
      <TodosPanel
        projectId={projectId}
        workspaceId={workspaceId}
        onOpenFile={editorTabs?.openInCentre ?? onOpenFile}
      />
    ),
  },
  {
    id: DIARY_TAB_ID,
    label: "Research journal",
    description: "Read and edit the project's research journal.",
    render: ({ projectId }) => (
      <ResearchDiaryPanel key={projectId} projectId={projectId} headerActions={null} />
    ),
  },
]

/** Id of the right-sidebar Files tab, used by the file tree. */
export const FILES_TAB_ID = "files"

const FILES_TAB: PanelTab = {
  id: FILES_TAB_ID,
  label: "Files",
  description: "Browse workspace files and open them in the built-in editor.",
  render: ({
    workspaceId,
    onOpenFile,
    activeRelPath,
    onPinFile,
    onSetMainFile,
    onOpenInAnalysis,
    editorTabs,
  }) => (
    <FilesPanel
      workspaceId={workspaceId}
      onOpenFile={onOpenFile}
      activeRelPath={activeRelPath}
      onPinFile={onPinFile}
      onSetMainFile={onSetMainFile}
      onOpenInAnalysis={onOpenInAnalysis}
      editorTabs={editorTabs}
    />
  ),
}

/** Build a right-sidebar tab that renders one pinned file through the shared DocPanel. */
function pinnedTab(relPath: string): PanelTab {
  const name = basename(relPath)
  return {
    id: `${PINNED_PREFIX}${relPath}`,
    label: name,
    description: `Pinned file panel showing ${relPath}.`,
    render: ({ projectId, workspaceId }) => (
      <PinnedDocPanel projectId={projectId} workspaceId={workspaceId} relPath={relPath} />
    ),
  }
}

function PinnedDocPanel({
  projectId,
  workspaceId,
  relPath,
}: {
  projectId: string
  workspaceId: string
  relPath: string
}) {
  const t = useTranslate()
  const html = isHtmlPath(relPath)
  return (
    <DocPanel
      workspaceId={workspaceId}
      relPath={relPath}
      testId={`panel-pinned:${relPath}`}
      plainText={!html && !/\.(?:md|markdown|mdx)$/i.test(relPath)}
      page={
        html
          ? ({ unsaved }) => (
              <HtmlPreview
                projectId={projectId}
                workspaceId={workspaceId}
                relPath={relPath}
                shown
                unsaved={unsaved}
              />
            )
          : undefined
      }
      emptyTitle={`${basename(relPath)} ${t("is empty")}`}
      emptyHint={
        <>
          {t("This pinned file (")}
          <code className="font-mono">{relPath}</code>
          {t(") has no content yet.")}
        </>
      }
    />
  )
}

const CODE_CHANGES_TAB: PanelTab = {
  id: "changes",
  label: "Code diffs",
  description: "Review staged, unstaged, and untracked Git changes in this workspace.",
  render: ({ workspaceId, gitAvailable }) => (
    <ChangesPanel workspaceId={workspaceId} gitAvailable={gitAvailable} />
  ),
}

const SKILLS_TAB: PanelTab = {
  id: "skills",
  label: "Skills",
  description: "Browse this project's local skills followed by your global skills.",
  render: ({ projectId }) => <SkillsPanel projectId={projectId} />,
}

/**
 * Order `tabs` by the global saved tab order: ids present in `order` come first (in
 * that order), then any tab not in it, in its natural order, so tabs added later
 * (Skills, Code diffs, pinned panels) still appear.
 */
function orderTabs(tabs: PanelTab[], order: string[]): PanelTab[] {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const known = order.flatMap((id) => {
    const tab = byId.get(id)
    if (!tab) return []
    byId.delete(id)
    return [tab]
  })
  return [...known, ...tabs.filter((tab) => byId.has(tab.id))]
}

/**
 * The new global tab order after moving `moved` before (or after, when `after`) the
 * visible tab `target`. The visible tabs keep their shown order relative to each
 * other; saved built-in ids that are hidden right now keep their slots, and saved
 * pinned ids not shown in this project are dropped so the list does not grow.
 */
function movedTabOrder(
  order: string[],
  visibleIds: string[],
  moved: string,
  target: string,
  after: boolean,
): string[] {
  const visible = new Set(visibleIds)
  const kept = order.filter((id) => visible.has(id) || pinnedRelPath(id) === null)
  const keptSet = new Set(kept)
  const next = [...kept, ...visibleIds.filter((id) => !keptSet.has(id))]
  const from = next.indexOf(moved)
  if (from === -1 || moved === target) return order
  next.splice(from, 1)
  const to = next.indexOf(target)
  if (to === -1) return order
  next.splice(after ? to + 1 : to, 0, moved)
  return next
}

/**
 * The right-sidebar tab set, in display order, for the current view options,
 * pinned panels and the global saved tab order. The single source of truth shared
 * by the sidebar itself and the project command palette's "switch panel" list (via
 * {@link useRightSidebarPanels}), so the two never drift out of sync. Files moves to
 * the left central column when the left Files panel is on; Skills / Code diffs are
 * opt-in; pinned panels come last unless the saved order places them.
 */
function buildPanelTabs(options: {
  projectPanels: boolean
  experimentsAvailable: boolean
  zoteroAvailable: boolean
  hasMainDocument: boolean
  summaryAvailable: boolean
  showFilesPanel: boolean
  showSkills: boolean
  showCodeChanges: boolean
  pinnedPanels: string[]
  order: string[]
}): PanelTab[] {
  return orderTabs(
    [
      ...(options.projectPanels ? PROJECT_TABS : options.summaryAvailable ? [SUMMARY_TAB] : []),
      ...(options.experimentsAvailable ? [EXPERIMENTS_TAB] : []),
      ...(options.projectPanels && options.zoteroAvailable ? [ZOTERO_TAB] : []),
      ...BASE_TABS.filter((tab) => tab.id !== "research" || options.hasMainDocument),
      ...(options.showFilesPanel ? [] : [FILES_TAB]),
      ...(options.showSkills ? [SKILLS_TAB] : []),
      ...(options.showCodeChanges ? [CODE_CHANGES_TAB] : []),
      ...options.pinnedPanels.map(pinnedTab),
    ],
    options.order,
  )
}

/**
 * A tab a view adds before the built-in tabs (Sessions in Analysis and Tasks, and
 * the open task in Tasks). It is not reordered or saved in the tab order, and its
 * content stays mounted (hidden) while another tab shows, so its sessions keep
 * running. `label` and `description` are already translated. A tab with `onClose`
 * has a close button, is always shown and is left out of the pin menu.
 */
export interface RightSidebarLeadingTab {
  id: string
  label: string
  description: string
  content: ReactNode
  /** Close the tab, or null for a tab that cannot be closed. */
  onClose: (() => void) | null
}

/**
 * Which tabs a view shows, chosen from the pin menu (Analysis and Tasks). A hidden
 * tab is left out of the tab strip but stays listed, unchecked, in the pin menu.
 */
export interface RightSidebarTabVisibility {
  shown: (id: string) => boolean
  setShown: (id: string, shown: boolean) => void
}

/** A right-sidebar panel's identity, for the project palette's "switch panel" list. */
export interface RightSidebarPanel {
  id: string
  label: string
}

/**
 * The right-sidebar panels currently shown, in tab order — the same list the
 * {@link RightSidebar} renders, reduced to `{ id, label }`. Reads the same view-option
 * preferences the sidebar does, so switching a panel from the project command palette
 * always targets a tab that actually exists.
 */
export function useRightSidebarPanels(
  workspaceId: string,
  pinnedPanels: string[],
  filesPanelOpen: boolean,
): RightSidebarPanel[] {
  const t = useTranslate()
  const [showSkills] = useShowSkillsPanel()
  const [order] = useRightSidebarTabOrder()
  return buildPanelTabs({
    projectPanels: true,
    experimentsAvailable: true,
    zoteroAvailable: useServerCapability("project-zotero-viewer"),
    hasMainDocument: Boolean(useMainDocument(workspaceId).data),
    summaryAvailable: true,
    showFilesPanel: filesPanelOpen,
    showSkills,
    showCodeChanges: true,
    pinnedPanels,
    order,
  }).map((tab) => ({ id: tab.id, label: pinnedRelPath(tab.id) ? tab.label : t(tab.label) }))
}

/**
 * Stacked, bounded-flex sidebar: a tab strip on top (plus a collapse button and a
 * pin menu; tabs reorder by native drag-and-drop or
 * Alt+Left/Right on a focused tab, saved as one global order), the active panel below in a `min-h-0 flex-1`
 * region so each panel's own `overflow-y-auto` body scrolls without a nested Radix ScrollArea. The collapse button calls `onCollapse` (no button when it is null); the project route
 * owns the collapse state (session state, defaulting to EXPANDED on each project open —
 * not persisted), dropping the right column and showing an expand affordance when collapsed.
 */
export function RightSidebar({
  projectId,
  workspaceId,
  onOpenFile,
  activeRelPath = null,
  activeId: controlledActiveId,
  initialActiveId,
  onActiveIdChange,
  onCollapse,
  pinnedPanels = [],
  onPinFile,
  onUnpinFile,
  onNewPane,
  gitAvailable,
  editorTabs,
  settingsMenu,
  filesPanelOpen,
  leadingTabs,
  tabVisibility,
  projectPanels,
  showSummary,
  showExperiments,
}: {
  projectPanels?: boolean
  /** Offer the Project Summary tab independently of the other Project panels. */
  showSummary?: boolean
  showExperiments?: boolean
  projectId: string
  workspaceId: string
  onOpenFile: (relPath: string) => void
  activeRelPath?: string | null
  /** Controlled selected-tab id: when provided, the route drives selection (e.g. the
   * project command palette's "switch panel"). `null`/an unknown id falls back to the
   * first tab. Mutually exclusive with the uncontrolled `initialActiveId` seed. */
  activeId?: string | null
  initialActiveId?: string
  onActiveIdChange?: (id: string) => void
  /** The collapse button's action, or null for no collapse button (a view whose panel
   * has its collapse button elsewhere). */
  onCollapse: (() => void) | null
  /** Working-dir-relative file paths pinned as persistent panels (owned by the route). */
  pinnedPanels?: string[]
  /** Pin a file as a panel. */
  onPinFile?: (relPath: string) => void
  /** Remove a pinned panel. */
  onUnpinFile?: (relPath: string) => void
  /** Open the agent chooser or a terminal where the view shows sessions. */
  onNewPane: (kind: "agent" | "terminal") => void
  /** Whether this project's folder has Git features available. */
  gitAvailable?: boolean
  /** Open editor tabs, closed or moved when the Files tree deletes or renames their files. */
  editorTabs?: FileTreeEditorTabs
  /** Optional controls beside the pin button, such as the Analysis editor settings. */
  settingsMenu?: ReactNode
  /** Whether this project's left Files column is open; Files then leaves this sidebar. */
  filesPanelOpen: boolean
  /** Tabs shown first, whose content stays mounted; the project view has none. */
  leadingTabs: RightSidebarLeadingTab[]
  /** The view's choice of shown tabs, or null to show every tab. */
  tabVisibility: RightSidebarTabVisibility | null
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const setMain = useMutation(
    trpc.projects.setDocumentPath.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.projects.get.queryKey() })
        void queryClient.invalidateQueries({ queryKey: trpc.projects.list.queryKey() })
        void queryClient.invalidateQueries({ queryKey: trpc.projects.getMainDocument.queryKey() })
      },
    }),
  )
  const [showCodeChanges, setShowCodeChanges] = useShowCodeChanges()
  const [showSkills] = useShowSkillsPanel()
  const [uxTheme] = useUxTheme()
  const vertical = uxTheme === "cypress"
  // Overlay the close button so hidden controls don't consume horizontal label space.
  const closeButtonClass = (selected: boolean) =>
    cn(
      "flex size-4 shrink-0 items-center justify-center rounded opacity-0 transition-opacity group-hover/tab:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 disabled:invisible",
      selected ? "text-inherit" : "text-muted-foreground",
      vertical
        ? "-ms-1"
        : "pointer-events-none absolute end-0 w-3.5 max-w-[40%] group-hover/tab:pointer-events-auto focus-visible:pointer-events-auto",
    )
  // Tabs take space for the close button only when the strip has room. Otherwise the
  // label uses all of its tab, and is cut before the button while that is shown.
  const closableLabel = (label: string) =>
    vertical ? (
      label
    ) : (
      <>
        <span className="min-w-0 truncate group-hover/tab:max-w-[calc(100%-13px)] group-has-[:focus-visible]/tab:max-w-[calc(100%-13px)]">
          {label}
        </span>
        <span aria-hidden className="max-w-[13px] flex-1" />
      </>
    )
  const [tabOrder, setTabOrder] = useRightSidebarTabOrder()
  const [fileRequest, setFileRequest] = useState<{ source: string | null } | null>(null)
  const [pinPickerOpen, setPinPickerOpen] = useState(false)
  const mainDocument = useMainDocument(workspaceId)
  const summaryAvailable = projectPanels === true || showSummary === true
  const tabs = buildPanelTabs({
    projectPanels: projectPanels === true,
    experimentsAvailable: projectPanels === true || showExperiments === true,
    zoteroAvailable: useServerCapability("project-zotero-viewer"),
    hasMainDocument: Boolean(mainDocument.data),
    summaryAvailable,
    showFilesPanel: filesPanelOpen,
    showSkills,
    showCodeChanges: tabVisibility !== null || showCodeChanges,
    pinnedPanels,
    order: tabOrder,
  })
  // Moving Files to the left or unpinning a file can remove the last visible tab.
  const fallback =
    summaryAvailable &&
    tabVisibility &&
    !tabs.some((tab) => tabVisibility.shown(tab.id)) &&
    !leadingTabs.some((tab) => tabVisibility.shown(tab.id))
  const isShown = (id: string) =>
    tabVisibility === null || tabVisibility.shown(id) || Boolean(fallback && id === SUMMARY_TAB_ID)
  const shownTabs = tabs.filter((tab) => isShown(tab.id))
  // A closable leading tab is always shown; the others follow the view's choice.
  const leadingShown = (tab: RightSidebarLeadingTab) => tab.onClose !== null || isShown(tab.id)
  const tabIds = shownTabs.map((tab) => tab.id)
  const moveTab = (moved: string, target: string, after: boolean) =>
    setTabOrder(movedTabOrder(tabOrder, tabIds, moved, target, after))

  // Native drag-to-reorder (same HTML5 drag-and-drop as the left sidebar lists): the
  // dragged tab id and the hovered drop target, with a before/after side from the
  // pointer position. A completed drag does not fire `click`, so it never selects.
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null)
  const resetDrag = () => {
    setDraggingId(null)
    setDropTarget(null)
  }
  const dragProps = (id: string) => ({
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      setDraggingId(id)
      if (!event.dataTransfer) return
      event.dataTransfer.effectAllowed = "move"
      // A file's tab can also be dropped in the central panel, like a file of the tree.
      const relPath = pinnedRelPath(id)
      if (relPath === null) return
      event.dataTransfer.setData(FILE_DRAG_TYPE, relPath)
      event.dataTransfer.setData(PANEL_TAB_DRAG_TYPE, relPath)
      event.dataTransfer.effectAllowed = "copyMove"
    },
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (draggingId === null) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
      const rect = event.currentTarget.getBoundingClientRect()
      const after = vertical
        ? event.clientY > rect.top + rect.height / 2
        : event.clientX > rect.left + rect.width / 2
      setDropTarget({ id, after })
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault()
      if (draggingId !== null && draggingId !== id) {
        moveTab(draggingId, id, dropTarget?.id === id ? dropTarget.after : false)
      }
      resetDrag()
    },
    onDragEnd: resetDrag,
  })
  // A tab that moved to the central panel is gone before its drag ends.
  if (draggingId !== null && !tabIds.includes(draggingId)) resetDrag()
  const dropClass = (id: string) => {
    if (draggingId === null || draggingId === id || dropTarget?.id !== id) return ""
    if (vertical) {
      return dropTarget.after
        ? "shadow-[inset_0_-2px_0_0_var(--color-primary)]"
        : "shadow-[inset_0_2px_0_0_var(--color-primary)]"
    }
    return dropTarget.after
      ? "shadow-[inset_-2px_0_0_0_var(--color-primary)]"
      : "shadow-[inset_2px_0_0_0_var(--color-primary)]"
  }

  // Alt+Left/Right moves the focused tab one place; focus follows the moved tab
  // after React re-renders the strip in the new order.
  const tabButtons = useRef(new Map<string, HTMLButtonElement>())
  const [refocusId, setRefocusId] = useState<string | null>(null)
  useEffect(() => {
    if (refocusId === null) return
    tabButtons.current.get(refocusId)?.focus()
    setRefocusId(null)
  }, [refocusId])
  const onTabKeyDown = (id: string, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!event.altKey) return
    const forward = event.key === "ArrowRight" || (vertical && event.key === "ArrowDown")
    if (!forward && event.key !== "ArrowLeft" && !(vertical && event.key === "ArrowUp")) return
    event.preventDefault()
    const index = tabIds.indexOf(id)
    const neighbor = tabIds[forward ? index + 1 : index - 1]
    if (neighbor === undefined) return
    moveTab(id, neighbor, forward)
    setRefocusId(id)
  }
  // Selection is controlled when the route passes `activeId` (so the palette can switch
  // panels reactively); otherwise the sidebar owns it internally, seeded once from
  // `initialActiveId`. `onActiveIdChange` still fires in both modes for persistence.
  const controlled = controlledActiveId !== undefined
  const [uncontrolledActiveId, setUncontrolledActiveId] = useState<string>(
    initialActiveId ?? (summaryAvailable ? SUMMARY_TAB_ID : FILES_TAB_ID),
  )
  const activeId = controlled ? (controlledActiveId ?? "") : uncontrolledActiveId
  const selectTab = (id: string) => {
    if (!controlled) setUncontrolledActiveId(id)
    onActiveIdChange?.(id)
  }
  // Project restores its selected tab on reopen. Analysis selections span projects,
  // so only restore a run when the saved selection belongs to this project.
  const [experimentIds, setExperimentIds] = useState<string[]>(() =>
    projectPanels && activeId.startsWith(EXPERIMENT_PREFIX)
      ? [activeId.slice(EXPERIMENT_PREFIX.length)]
      : [],
  )
  const openExperiment = (id: string) => {
    setExperimentIds((ids) => (ids.includes(id) ? ids : [...ids, id]))
    selectTab(EXPERIMENT_PREFIX + id)
  }
  const experimentTabs = experimentIds.map((id): RightSidebarLeadingTab => {
    const key = EXPERIMENT_PREFIX + id
    return {
      id: key,
      label: id,
      description: t(EXPERIMENTS_TAB.description),
      content:
        activeId === key ? (
          <ExperimentDetail projectId={projectId} id={id} onOpen={openExperiment} />
        ) : null,
      onClose: () => {
        setExperimentIds((ids) => ids.filter((other) => other !== id))
        if (activeId === key) {
          if (!isShown(EXPERIMENTS_TAB.id)) tabVisibility?.setShown(EXPERIMENTS_TAB.id, true)
          selectTab(EXPERIMENTS_TAB.id)
        }
      },
    }
  })
  const shownLeading = [...leadingTabs.filter(leadingShown), ...experimentTabs]
  // If the selected tab disappears, prefer Summary when available, then Files elsewhere.
  // While a leading tab is selected no built-in tab is.
  // The first leading tab is also selected when only leading tabs are shown.
  const activeLeading =
    shownLeading.find((tab) => tab.id === activeId) ??
    (shownTabs.length === 0 ? shownLeading[0] : undefined) ??
    null
  const active = activeLeading
    ? null
    : (shownTabs.find((tab) => tab.id === activeId) ??
      shownTabs.find((tab) => tab.id === (summaryAvailable ? SUMMARY_TAB_ID : FILES_TAB_ID)) ??
      shownTabs[0])

  // Pinning is a no-op unless the route wired a handler; guard so the pin menu and
  // the Files tree's right-click menu never silently drop a selection. A pinned file
  // is shown as a tab in views that choose their tabs.
  const pinFile = (relPath: string) => {
    onPinFile?.(relPath)
    tabVisibility?.setShown(`${PINNED_PREFIX}${relPath}`, true)
  }

  const openPage = (relPath: string) => {
    if (editorTabs?.openInCentre && editorTabs.tabs.some((tab) => tab.relPath === relPath)) {
      editorTabs.openInCentre(relPath)
      return
    }
    pinFile(relPath)
    selectTab(`${PINNED_PREFIX}${relPath}`)
  }

  // The pin menu lists every available tab. Hiding the selected tab selects the first other
  // shown tab; the last shown tab cannot be hidden.
  const menuLeading = leadingTabs.filter((tab) => tab.onClose === null)
  const menuTabIds = [...menuLeading.map((tab) => tab.id), ...tabs.map((tab) => tab.id)]
  const shownIds = menuTabIds.filter(isShown)
  const selectedId = activeLeading ? activeLeading.id : active?.id
  // Newly pinned files can appear beyond the end of the visible strip.
  useEffect(() => {
    if (selectedId)
      tabButtons.current.get(selectedId)?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }, [selectedId])
  const toggleTab = (id: string) => {
    if (tabVisibility === null) {
      if (id === CODE_CHANGES_TAB.id) setShowCodeChanges(!showCodeChanges)
      return
    }
    if (!isShown(id)) {
      tabVisibility.setShown(id, true)
      return
    }
    if (shownIds.length <= 1) return
    tabVisibility.setShown(id, false)
    const next = shownIds.find((shownId) => shownId !== id)
    if (id === selectedId && next !== undefined) selectTab(next)
  }
  const removePin = (relPath: string) => {
    const id = `${PINNED_PREFIX}${relPath}`
    if (id === selectedId) {
      const next = shownIds.find((shownId) => shownId !== id)
      if (next !== undefined) selectTab(next)
      else if (tabVisibility !== null) {
        const fallback = menuTabIds.find((tabId) => pinnedRelPath(tabId) === null)
        if (fallback !== undefined) {
          tabVisibility.setShown(fallback, true)
          selectTab(fallback)
        }
      }
    }
    onUnpinFile?.(relPath)
  }
  // Views without individual tab preferences (LaTeX) use the Settings toggle.
  const menuTabs: PinMenuTab[] =
    tabVisibility === null
      ? []
      : [
          ...menuLeading.map((tab) => ({ id: tab.id, label: tab.label })),
          ...tabs
            .filter((tab) => tab.id !== SKILLS_TAB.id)
            .map((tab) => ({
              id: tab.id,
              label: pinnedRelPath(tab.id) ? tab.label : t(tab.label),
            })),
        ].map((tab) => {
          const shown = isShown(tab.id)
          return { ...tab, shown, disabled: shown && shownIds.length <= 1 }
        })
  if (tabVisibility === null) {
    menuTabs.push({
      id: CODE_CHANGES_TAB.id,
      label: t(CODE_CHANGES_TAB.label),
      shown: showCodeChanges,
      disabled: false,
    })
  }
  const pinRef = useRef<HTMLButtonElement | null>(null)
  const pinMenuRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(pinPickerOpen, [pinRef, pinMenuRef], () => setPinPickerOpen(false))

  const fileNameForm = fileRequest && (
    <FileNameForm
      projectId={projectId}
      workspaceId={workspaceId}
      source={fileRequest.source}
      editorTabs={editorTabs}
      onCancel={() => setFileRequest(null)}
      onComplete={(path) => {
        const source = fileRequest.source
        if (source) onUnpinFile?.(source)
        pinFile(path)
        selectTab(PINNED_PREFIX + path)
        setFileRequest(null)
      }}
    />
  )

  return (
    <aside
      data-testid="right-sidebar"
      className="ux-panel ux-inspector relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border"
    >
      <div className="ux-panel-bar flex shrink-0 items-center gap-0.5 border-border border-b p-1">
        <div
          role="tablist"
          aria-orientation={vertical ? "vertical" : "horizontal"}
          aria-label={t("Project panels")}
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
        >
          {shownLeading.map((tab) => {
            const selected = tab.id === activeLeading?.id
            const tabButton = (
              <button
                key={tab.id}
                ref={(node) => {
                  if (node) tabButtons.current.set(tab.id, node)
                  else tabButtons.current.delete(tab.id)
                }}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`panel-tab-${tab.id}`}
                data-active={selected}
                data-feature-label={tab.label}
                data-feature-help={tab.description}
                title={tab.label}
                onClick={() => selectTab(tab.id)}
                className={cn(
                  "min-w-0 flex-auto truncate rounded-md px-1.5 py-1 text-xs transition-colors @max-[360px]/inspector:px-[3px]",
                  tab.onClose && "flex-initial",
                  tab.onClose && !vertical && "flex items-center justify-center",
                  selected
                    ? "bg-selected text-selected-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                {tab.onClose ? closableLabel(tab.label) : tab.label}
              </button>
            )
            const close = tab.onClose
            if (close === null) return tabButton
            return (
              // Keep a few letters visible even when the close button appears.
              <span
                key={tab.id}
                className={cn(
                  "group/tab relative flex min-w-20 flex-1 items-center justify-center rounded-md",
                  tab.id.startsWith(EXPERIMENT_PREFIX) && "ux-pinned-tab",
                  selected && "bg-selected text-selected-foreground",
                )}
              >
                {tabButton}
                <button
                  type="button"
                  data-testid={`panel-tab-close-${tab.id}`}
                  aria-label={`${t("Close ")}${tab.label}`}
                  title={t("Close tab")}
                  onClick={close}
                  className={closeButtonClass(selected)}
                >
                  <X className="size-2.5" aria-hidden />
                </button>
              </span>
            )
          })}
          {shownTabs.map((tab) => {
            const selected = tab.id === active?.id
            const relPath = pinnedRelPath(tab.id)
            const label = relPath ? tab.label : t(tab.label)
            const closable = relPath !== null || (projectPanels && tab.id !== SUMMARY_TAB_ID)
            if (relPath && fileRequest?.source === relPath) {
              return (
                <span key={tab.id} className="flex shrink-0">
                  {fileNameForm}
                </span>
              )
            }
            const tabButton = (
              <button
                key={tab.id}
                ref={(node) => {
                  if (node) tabButtons.current.set(tab.id, node)
                  else tabButtons.current.delete(tab.id)
                }}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`panel-tab-${tab.id}`}
                data-active={selected}
                data-feature-label={label}
                data-feature-help={
                  relPath ? `${t("Pinned file panel showing ")}${relPath}.` : t(tab.description)
                }
                title={relPath ?? t(tab.label)}
                onClick={() => {
                  if (relPath && selected && onPinFile && onUnpinFile)
                    setFileRequest({ source: relPath })
                  else selectTab(tab.id)
                }}
                onKeyDown={(event) => onTabKeyDown(tab.id, event)}
                {...(relPath === null ? dragProps(tab.id) : {})}
                className={cn(
                  "min-w-0 flex-auto truncate rounded-md px-1.5 py-1 text-xs transition-colors @max-[360px]/inspector:px-[3px]",
                  selected
                    ? "bg-selected text-selected-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                  closable && !vertical && "flex items-center justify-center",
                  relPath && "flex-initial",
                  projectPanels && tab.id === SUMMARY_TAB_ID && "min-w-9 flex-initial",
                  draggingId === tab.id && "opacity-50",
                  relPath === null && dropClass(tab.id),
                )}
              >
                {closable ? closableLabel(label) : label}
              </button>
            )
            if (relPath === null) {
              if (!closable) return tabButton
              return (
                <span
                  key={tab.id}
                  className={cn(
                    "group/tab relative flex min-w-9 items-center rounded-md",
                    !vertical && "max-w-[calc-size(max-content,size_+_13px)] flex-auto",
                    selected && "bg-selected text-selected-foreground",
                  )}
                >
                  {tabButton}
                  <button
                    type="button"
                    data-testid={`panel-tab-close-${tab.id}`}
                    aria-label={`${t("Close ")}${t(tab.label)}`}
                    title={t("Close tab")}
                    disabled={shownIds.length <= 1}
                    onClick={() => toggleTab(tab.id)}
                    className={closeButtonClass(selected)}
                  >
                    <X className="size-2.5" aria-hidden />
                  </button>
                </span>
              )
            }
            // Pinned tabs carry an inline unpin affordance (built-in tabs can't be removed);
            // the wrapper is the drag unit so the unpin button moves with its tab.
            return (
              <span
                key={tab.id}
                {...dragProps(tab.id)}
                className={cn(
                  "group/tab relative flex min-w-0 flex-1 items-center justify-center rounded-md",
                  projectPanels && "ux-pinned-tab min-w-24",
                  selected && "bg-selected text-selected-foreground",
                  dropClass(tab.id),
                )}
              >
                {tabButton}
                <button
                  type="button"
                  data-testid={`right-sidebar-unpin:${relPath}`}
                  aria-label={`${t("Unpin ")}${tab.label}`}
                  title={t("Unpin panel")}
                  data-feature-help={t("Remove this pinned file from the sidebar")}
                  onClick={() => removePin(relPath)}
                  className={closeButtonClass(selected)}
                >
                  <X className="size-2.5" aria-hidden />
                </button>
              </span>
            )
          })}
        </div>
        {!vertical && (
          <hr
            aria-orientation="vertical"
            className="mx-1 h-4 w-px shrink-0 self-center border-0 bg-border @max-[310px]/inspector:hidden"
          />
        )}
        {onPinFile && (
          <AddPaneMenu
            panel="right-sidebar"
            onAgent={() => onNewPane("agent")}
            onTerminal={() => onNewPane("terminal")}
            onFile={() => setFileRequest({ source: null })}
          />
        )}
        {fileRequest?.source === null ? fileNameForm : null}
        <button
          ref={pinRef}
          type="button"
          data-testid="right-sidebar-pin"
          aria-haspopup="menu"
          aria-expanded={pinPickerOpen}
          aria-label={t("Tabs and pinned files")}
          title={t("Tabs and pinned files")}
          onClick={() => setPinPickerOpen((value) => !value)}
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded transition-colors hover:bg-accent hover:text-foreground",
            pinPickerOpen ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <Pin className="size-3.5" aria-hidden />
        </button>
        {settingsMenu}
        {onCollapse ? (
          <button
            type="button"
            data-testid="right-sidebar-collapse"
            aria-label={t("Collapse panel")}
            title={t("Collapse panel")}
            data-feature-help={t("Hide the project details sidebar to give the editor more room")}
            onClick={onCollapse}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <PanelRightClose className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </div>
      <div className="ux-panel-body flex min-h-0 flex-1 flex-col">
        {setMain.error ? (
          <WindowNotice
            role="alert"
            testId="set-main-file-error"
            message={setMain.error.message}
            key={setMain.submittedAt}
          />
        ) : null}
        {[...leadingTabs, ...experimentTabs].map((tab) => {
          const selected = tab.id === activeLeading?.id
          return (
            <div
              key={tab.id}
              data-testid={`panel-${tab.id}`}
              hidden={!selected}
              className={selected ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}
            >
              {tab.content}
            </div>
          )
        })}
        {active?.render({
          projectId,
          workspaceId,
          gitAvailable,
          onOpenFile,
          activeRelPath,
          onPinFile: pinFile,
          onOpenPage: openPage,
          onOpenExperiment: openExperiment,
          onSetMainFile: (relPath) => setMain.mutate({ id: projectId, kind: "main", relPath }),
          onOpenInAnalysis: (relPath) =>
            void navigate({ to: "/science/analysis", search: { projectId, file: relPath } }),
          editorTabs,
        })}
      </div>
      {pinPickerOpen ? (
        <div className="ux-pin-menu" ref={pinMenuRef}>
          <PinMenu
            workspaceId={workspaceId}
            tabs={menuTabs}
            pinnedFiles={pinnedPanels}
            onUnpinFile={removePin}
            onToggleTab={toggleTab}
            onPinFile={(relPath) => {
              pinFile(relPath)
              setPinPickerOpen(false)
            }}
          />
        </div>
      ) : null}
    </aside>
  )
}
