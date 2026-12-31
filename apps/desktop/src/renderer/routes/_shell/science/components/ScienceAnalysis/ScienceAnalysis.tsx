import {
  ALL_DATA_FILE_CATEGORIES,
  categoryOf,
  classifyDataFile,
  DATA_FILE_CATEGORY_LABELS,
  type DataFileCategory,
  type FormatChip,
  fileFormatOf,
  formatChipOf,
  formatChipsOf,
} from "@pi-lab/shared/analysis/file-kind"
import { fuzzyMatch, highlightSegments } from "@pi-lab/shared/search/fuzzy"
import { Button, badgeVariants, cn, Input } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import {
  ChartArea,
  ChevronRight,
  CloudDownload,
  FileCode2,
  FileText,
  Folder,
  ListTree,
  Loader2,
  Microscope,
  Search,
} from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { DataFileEntry } from "../../../../../../main/trpc/science/analysis"
import {
  type ExperimentChat,
  experimentPath,
  useExperimentChats,
  useResultsFiles,
} from "../../../../../Chat/useExperimentChats"
import { ExperimentChatRow } from "../../../../../Chat/WorkChats"
import { EdgeResizeHandle } from "../../../../../components/EdgeResizeHandle"
import {
  HeaderShortcuts,
  headerIconButtonClass,
} from "../../../../../components/HeaderShortcuts/HeaderShortcuts"
import { ProjectWorkflowControl, useSkillLink } from "../../../../../components/ProjectWorkflow"
import type { TreeMenuState } from "../../../../../Editor/components/FileTree/FileTreeManage"
import { FILE_DRAG_TYPE } from "../../../../../Editor/fileDrag"
import { useTranslate } from "../../../../../i18n/language"
import { useMachineScope } from "../../../../../machines/machines"
import { projectRoute } from "../../../../../machines/projectRoute"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import {
  ANALYSIS_FILES_MAX_WIDTH,
  ANALYSIS_FILES_MIN_WIDTH,
  useAnalysisFilesWidth,
  useAnalysisFlatList,
  useCurrentProject,
  useOldFetchInstructions,
} from "../../../../../preferences/preferences"
import { QuickFind, type QuickFindItem } from "../../../../../QuickFind"
import { KEEPS_ESCAPE, OPEN_OVERLAY, overlayIsOpen } from "../../../../../shortcuts/keyGuards"
import { eventMatchesShortcut } from "../../../../../shortcuts/shortcuts"
import { withLaunchId } from "../../../../../trpc/launch"
import { useTRPC } from "../../../../../trpc/react"
import { useReportViewProject } from "../../../components/StatusBar/viewProjectStore"
import { setPendingLaunch } from "../../../projects/-pendingLaunch"
import { setPendingNewFile, setPendingNotebook } from "../../../projects/-pendingOpenFile"
import { setPendingTaskSession } from "../../../projects/-pendingTaskSession"
import { renameProjectPinnedPanel } from "../../../projects/-workspaceState"
import { CentralTab } from "../../../projects/components/CentralPanel/CentralPanel"
import { useNewSessionShortcut } from "../../../projects/components/CentralPanel/newSessionShortcut"
import {
  type DockItem,
  fileItemId,
  SplitDock,
} from "../../../projects/components/SplitDock/SplitDock"
import { ProjectPicker } from "../ProjectPicker"
import { useMeasuredWidth } from "../ScienceSessionPanel"
import { fitAnalysisFiles } from "../ScienceSessionPanel/panelFit"
import { ScienceTabShell } from "../ScienceTabShell"
import { AnalysisPreview, NewPaneButtons, type NewPaneKind } from "./components/AnalysisPreview"
import { useAnalysisTabs } from "./components/AnalysisTabs/useAnalysisTabs"
import { ExperimentsStructureSelect } from "./components/ExperimentsStructure"
import { AnalysisFileMenu } from "./components/FileMenu/AnalysisFileMenu"
import { ExperimentTracker } from "./ExperimentTracker"
import "./selectFolderPrompt.css"

/** A project's Analysis view, kept while the app runs (see `ANALYSIS_VIEWS`). */
interface AnalysisViewState {
  query: string
  category: DataFileCategory | "all"
  format: string | null
  openRows: string[]
}

/** Each project's Analysis view, kept in `sessionStorage`: for this app session, not saved to disk. */
const ANALYSIS_VIEWS = {
  key: (projectId: string): string => `pi-lab.analysis.view.${projectId}`,
  get(projectId: string): AnalysisViewState | undefined {
    const raw = window.sessionStorage.getItem(this.key(projectId))
    return raw === null ? undefined : (JSON.parse(raw) as AnalysisViewState)
  },
  set(projectId: string, state: AnalysisViewState): void {
    window.sessionStorage.setItem(this.key(projectId), JSON.stringify(state))
  },
}

/**
 * Analysis science tab — a **read-only data
 * browser**: pick a project, browse the data/analysis files in its results
 * folder (`results/` by default, set in Settings; each project can choose its
 * own above the search). The list has one row per experiment (a file's
 * `listGroup`: its experiment, else its run), collapsed, that opens to show
 * its files, following the experiments folder structure (Folders by
 * default; set in Settings, and per project below the folder field). It is
 * filtered by a search box, which opens the matching experiments, and the
 * category chips.
 * Preview a selected
 * file in a side pane. CSV/TSV render as a sampled table (or a line chart when
 * they look like a metric log), NumPy arrays as a chart (1-D) or grid (2-D),
 * images inline, JSON pretty-printed, text as a head; everything else shows a
 * metadata card.
 *
 * The filter chips are {@link DataFileCategory}s (Data, Figures, Markup, Text, …),
 * only those present. Below them, a row of smaller format chips shows the
 * fixed formats of the selected category (e.g. Figures: PNG, PDF, SVG, JPG),
 * those with no files greyed out, or the formats present under All when there
 * is more than one. A format chip filters
 * to that format; clicking it again shows all formats again.
 *
 * A project picker above Results folder opens on the current project (the one last
 * opened or picked, see `useCurrentProject`); `initialProjectId` (from
 * `?projectId=`) selects one and makes it current, and the picker always wins
 * afterwards. With no usable choice it falls back to the
 * most-recently-opened project (`projects.list` is ordered that way). The two
 * columns each own their own scroll. Agents, terminals, notebooks and new files
 * asked for here open in the Project view.
 */
export function ScienceAnalysis({
  initialProjectId,
  initialExperiment,
  initialFolder,
  initialFile,
}: {
  initialProjectId?: string
  /** The experiment to show: its name, or its path inside the results folder. */
  initialExperiment?: string
  /** The experiment's folder (project-relative), when it has one. */
  initialFolder?: string
  /** A project file to preview (from "Open in Analysis"), or null. */
  initialFile: string | null
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const projectsQuery = useQuery(trpc.projects.list.queryOptions())
  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data])

  const [savedProjectId, setSavedProjectId] = useCurrentProject()
  const navigate = useNavigate()
  // A project of another machine: the address keeps its machine.
  const machineId = useMachineScope()?.machineId ?? null
  const machineSearch = machineId ? { machineId } : {}
  // The picker makes the choice current and replaces the address.
  const chooseProject = (projectId: string): void => {
    setSavedProjectId(projectId)
    void navigate({
      to: "/science/analysis",
      search: { ...machineSearch, projectId },
      replace: true,
    })
  }
  // A project given in the address wins and becomes the current one.
  useEffect(() => {
    if (initialProjectId) setSavedProjectId(initialProjectId)
  }, [initialProjectId, setSavedProjectId])
  const wanted = initialProjectId ?? savedProjectId
  // An unknown or missing choice falls back to the most-recently-opened project.
  const selectedProject = projects.find((project) => project.id === wanted) ?? projects[0]
  const selectedProjectId = selectedProject?.id ?? null
  useReportViewProject(selectedProjectId)
  const [oldFetchInstructions, setOldFetchInstructions] = useOldFetchInstructions()
  const [savedFilesWidth, persistFilesWidth] = useAnalysisFilesWidth()
  const [filesWidth, setFilesWidth] = useState(savedFilesWidth)
  useEffect(() => setFilesWidth(savedFilesWidth), [savedFilesWidth])
  // The file list and preview fit the row's width (no horizontal scroll).
  const [rowRef, rowWidth] = useMeasuredWidth()
  const drawnFilesWidth = fitAnalysisFiles(rowWidth, filesWidth)
  const capabilities = useQuery({
    ...trpc.projects.capabilities.queryOptions({ id: selectedProject?.id ?? "" }),
    enabled: Boolean(selectedProject),
  })
  const gitAvailable = capabilities.data?.git === true
  const gitDisabledReason = capabilities.isError
    ? `${t("Could not check Git availability: ")}${capabilities.error.message}`
    : capabilities.isPending
      ? t("Checking Git availability…")
      : t("Initialize Git to run Git-state-aware project routines.")

  const [query, setQuery] = useState("")
  // The filter is a category; an optional format (file extension) narrows within it.
  const [categoryFilter, setCategoryFilter] = useState<DataFileCategory | "all">("all")
  const [formatFilter, setFormatFilter] = useState<string | null>(null)
  // The open preview tabs (saved per project); the active one is the selected file.
  const tabs = useAnalysisTabs(selectedProjectId, initialFile)
  const openFile = tabs.openInActiveTab
  const selectedRelPath = tabs.active
  const closeActiveRef = useRef(() => {})
  closeActiveRef.current = () => {
    if (tabs.active) tabs.close(tabs.active)
  }
  // Rows and folders the user opened. A search opens every row and folder with a match.
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set())
  // Each project's view (file, open rows, search, filters) is kept while the app runs,
  // so leaving Analysis and coming back, or switching projects, shows it as it was.
  // `restoredFor` is the project whose view the state holds; it is saved only then.
  const [restoredFor, setRestoredFor] = useState<string | null>(null)
  useEffect(() => {
    if (!selectedProjectId) return
    const saved = ANALYSIS_VIEWS.get(selectedProjectId)
    setQuery(saved?.query ?? "")
    setCategoryFilter(saved?.category ?? "all")
    setFormatFilter(saved?.format ?? null)
    setOpenRows(new Set(saved?.openRows ?? []))
    setRestoredFor(selectedProjectId)
  }, [selectedProjectId])
  useEffect(() => {
    if (!selectedProjectId || restoredFor !== selectedProjectId) return
    ANALYSIS_VIEWS.set(selectedProjectId, {
      query,
      category: categoryFilter,
      format: formatFilter,
      openRows: [...openRows],
    })
  }, [categoryFilter, formatFilter, openRows, query, restoredFor, selectedProjectId])
  const [findOpen, setFindOpen] = useState(false)
  const [fileMenu, setFileMenu] = useState<TreeMenuState | null>(null)
  const closeFileMenu = useCallback(() => setFileMenu(null), [])
  const [shortcutError, setShortcutError] = useState<string | null>(null)
  // Sessions, notebooks and new files open in the Project view, as from Tasks.
  const showProject = (projectId: string): void => {
    void navigate(projectRoute(machineId, projectId))
  }
  const openAgent = (
    projectId: string,
    label: string,
    session: { sessionId: string; agentId: string; kind: "branch" | "worktree" },
  ): void => {
    setPendingTaskSession(projectId, {
      kind: "agent",
      sessionId: session.sessionId,
      label,
      wsKind: session.kind,
      launch: { type: "agent", agentId: session.agentId, workspaceMode: "policy" },
    })
    showProject(projectId)
  }
  const openNewPane = (projectId: string, create: NewPaneKind): void => {
    if (create === "markdown") setPendingNewFile(projectId)
    else setPendingLaunch(projectId, { kind: create })
    showProject(projectId)
  }
  useNewSessionShortcut(() => {
    if (overlayIsOpen()) return false
    if (selectedProjectId) {
      setPendingLaunch(selectedProjectId, { kind: "new-session" })
      showProject(selectedProjectId)
    } else setShortcutError(t("Pick a project to open a session"))
    return true
  })
  // Analyze experiments follows the new-session setting (Settings > Shortcuts), which
  // opens a terminal agent by default. When it is set to "Terminal", the project's
  // agent still starts, since a skill needs an agent to run it.
  const analyzeExperiments = useMutation(
    withLaunchId(
      trpc.sessions.startAnalyzeExperiments.mutationOptions({
        onSuccess: (result, input) => openAgent(input.projectId, t("Analyze experiments"), result),
        onError: (cause) => setShortcutError(cause.message),
      }),
    ),
  )
  // Report starts the project's agent with its report skill, chosen from the button's
  // right-click menu.
  const reportSkill = useSkillLink("report")
  const report = useMutation(
    withLaunchId(
      trpc.sessions.startReport.mutationOptions({
        onSuccess: (result, input) => openAgent(input.projectId, t("Report"), result),
        onError: (cause) => setShortcutError(cause.message),
      }),
    ),
  )
  const { listing, allFiles } = useResultsFiles(selectedProjectId)
  const refetchListing = listing.refetch
  const resultsMissing = listing.data?.exists === false
  // The experiment the address asks for, from the Experiments lists or a saved chat.
  const target = selectedProjectId === initialProjectId ? initialExperiment : undefined
  const resultsFolder = listing.data?.resultsFolder
  const targetFolder = useMemo(
    () =>
      target && resultsFolder !== undefined
        ? listedFolder(target, initialFolder, resultsFolder, allFiles)
        : null,
    [allFiles, initialFolder, resultsFolder, target],
  )
  const place = useMemo(
    () => (targetFolder === null ? null : placeOf(targetFolder, allFiles)),
    [allFiles, targetFolder],
  )
  const targetRow = useRef<HTMLButtonElement>(null)
  // The tabs and the buttons share one bar. The active file puts its own controls there too.
  const tabBar = useRef<HTMLDivElement>(null)
  const [fileControls, setFileControls] = useState<HTMLElement | null>(null)
  // The folder shown last, so the user can close it again while the address still names it.
  const [shownFolder, setShownFolder] = useState<string | null>(null)
  const [missingFolder, setMissingFolder] = useState<string | null>(null)
  useEffect(() => {
    if (targetFolder === null || targetFolder === shownFolder) return
    if (restoredFor !== selectedProjectId) return
    if (!place) {
      // The list can be from before the experiment wrote its files.
      void refetchListing().then(() => setMissingFolder(targetFolder))
      return
    }
    // The last search or filter could hide the folder.
    setQuery("")
    setCategoryFilter("all")
    setFormatFilter(null)
    setOpenRows((previous) => new Set([...previous, ...place.open]))
    setShownFolder(targetFolder)
  }, [place, refetchListing, restoredFor, selectedProjectId, shownFolder, targetFolder])
  // After the row and its files are drawn.
  useEffect(() => {
    if (shownFolder === null) return
    targetRow.current?.scrollIntoView?.({ block: "start" })
    targetRow.current?.focus({ preventScroll: true })
  }, [shownFolder])
  const isTarget = (rowId: string): boolean => shownFolder !== null && place?.row === rowId
  const chats = useExperimentChats(selectedProjectId, allFiles)
  const byExperiment = useMemo(() => {
    const map = new Map<string, ExperimentChat[]>()
    for (const link of chats.data ?? []) {
      const entries = map.get(link.experiment)
      if (entries) entries.push(link)
      else map.set(link.experiment, [link])
    }
    return map
  }, [chats.data])
  const chatRows = (path: string) =>
    byExperiment.get(path)?.map((link) => <ExperimentChatRow key={link.chat.chatId} link={link} />)

  // Tabs of files that are no longer listed close ("Open in Analysis" files stay).
  const retainTabs = tabs.retain
  useEffect(() => {
    if (!listing.data || tabs.loadedFor !== selectedProjectId) return
    const listed = new Set(allFiles.map((file) => file.relPath))
    retainTabs((relPath) => relPath === initialFile || listed.has(relPath))
  }, [allFiles, initialFile, listing.data, retainTabs, selectedProjectId, tabs.loadedFor])

  // Escape deselects the file (the preview shows "Select a file…"), unless focus
  // is in a field, terminal or editor, an inner handler took the key, or a
  // dialog, menu or palette was open as the key went down (checked in the
  // capture phase, as popups that close on Escape may be gone by the bubble phase).
  useEffect(() => {
    let overlayOpen = false
    const onKeyDownCapture = (event: KeyboardEvent): void => {
      if (event.key === "Escape") overlayOpen = document.querySelector(OPEN_OVERLAY) !== null
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented || overlayOpen) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (event.target instanceof Element && event.target.closest(KEEPS_ESCAPE)) return
      closeActiveRef.current()
    }
    window.addEventListener("keydown", onKeyDownCapture, true)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("keydown", onKeyDownCapture, true)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [])

  // Context-aware ⌘F: while Analysis is open, the quick-open shortcut opens a fuzzy
  // finder over this project's data files (the shell skips /science/* so this tab is
  // the sole ⌘F owner here). The finder runs its own filter independently.
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (eventMatchesShortcut(event, "quick-open")) {
        event.preventDefault()
        setFindOpen(true)
      }
    }
    window.addEventListener("keydown", onWindowKeyDown)
    return () => window.removeEventListener("keydown", onWindowKeyDown)
  }, [])

  // The full file list as quick-find items (intentionally not narrowed by the inline
  // substring box or category chips — QuickFind does its own fuzzy match). The label is
  // the basename; the hint is the containing directory, if any.
  const findItems = useMemo<QuickFindItem[]>(
    () =>
      allFiles.map((file) => {
        const slash = file.relPath.lastIndexOf("/")
        return {
          id: file.relPath,
          label: file.name,
          hint: slash >= 0 ? file.relPath.slice(0, slash) : undefined,
          icon: FileText,
        }
      }),
    [allFiles],
  )

  // Categories present, in canonical order (the top-level filter chips).
  const categoriesPresent = useMemo(() => {
    const set = new Set<DataFileCategory>(allFiles.map((f) => categoryOf(f.kind)))
    return ALL_DATA_FILE_CATEGORIES.filter((c) => set.has(c))
  }, [allFiles])

  // The format row. A selected category lists its fixed chips (from
  // file-kind.ts), absent ones greyed out, then any other format present; All
  // lists only the formats present, category by category.
  const formatRow = useMemo<Array<{ chip: FormatChip; present: boolean }>>(() => {
    const presentByCategory = new Map<DataFileCategory, Map<string, FormatChip>>()
    for (const file of allFiles) {
      const category = categoryOf(file.kind)
      const chip = formatChipOf(fileFormatOf(file.relPath))
      const chips = presentByCategory.get(category) ?? new Map<string, FormatChip>()
      chips.set(chip.id, chip)
      presentByCategory.set(category, chips)
    }
    const rowOf = (category: DataFileCategory, onlyPresent: boolean) => {
      const present = presentByCategory.get(category) ?? new Map<string, FormatChip>()
      const fixed = formatChipsOf(category)
      const extras = [...present.values()]
        .filter((chip) => !fixed.some((candidate) => candidate.id === chip.id))
        .sort((a, b) => a.label.localeCompare(b.label))
      return [...fixed, ...extras]
        .map((chip) => ({ chip, present: present.has(chip.id) }))
        .filter((entry) => !onlyPresent || entry.present)
    }
    if (categoryFilter !== "all") return rowOf(categoryFilter, false)
    return ALL_DATA_FILE_CATEGORIES.flatMap((category) => rowOf(category, true))
  }, [allFiles, categoryFilter])

  const filtered = useMemo(() => {
    const needle = query.trim()
    const ranked: RankedAnalysisFile[] = []
    for (const file of allFiles) {
      if (categoryFilter !== "all" && categoryOf(file.kind) !== categoryFilter) continue
      if (formatFilter !== null && formatChipOf(fileFormatOf(file.relPath)).id !== formatFilter) {
        continue
      }

      const nameMatch = fuzzyMatch(needle, file.name)
      const pathMatch = fuzzyMatch(needle, file.relPath)
      if (nameMatch === null && pathMatch === null) continue
      ranked.push({
        file,
        namePositions: nameMatch?.positions ?? [],
        // When the basename already carries the match, highlighting it again in
        // the path is visual noise; directory-only matches remain visible here.
        pathPositions: nameMatch === null ? (pathMatch?.positions ?? []) : [],
      })
    }
    // The list shows them in its folder tree, sorted by name.
    return ranked
  }, [allFiles, query, categoryFilter, formatFilter])

  // The list model from the filtered files: group rows (folders above the
  // experiment level) holding experiment rows, experiment rows with no group,
  // the loose files ("No experiment") and the project's reports/ folder. Each
  // row's files keep their folder tree.
  const model = useMemo(
    () => buildListModel(filtered, listing.data?.truncatedExperiments ?? []),
    [filtered, listing.data],
  )
  // With the folder tree hidden, the files are listed directly, sorted by path.
  const [flatList] = useAnalysisFlatList()
  const flatFiles = useMemo(
    () => [...filtered].sort((a, b) => byName(a.file.relPath, b.file.relPath)),
    [filtered],
  )
  // A list of only loose results files (a flat list) shows them with no row.
  const onlyLooseFiles =
    model.groups.length === 0 &&
    model.experiments.length === 0 &&
    model.reports === null &&
    model.loose !== null
  const searching = query.trim() !== ""
  const isOpen = (id: string): boolean => searching || openRows.has(id)
  const toggleRow = (id: string): void =>
    setOpenRows((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  // A list without folder rows shows the experiment from its first file.
  const targetFile = place && (flatList || place.row === null) ? place.file : null
  const fileRow = (rankedFile: RankedAnalysisFile) => (
    <FileRow
      key={rankedFile.file.relPath}
      rowRef={rankedFile.file.relPath === targetFile ? targetRow : undefined}
      file={rankedFile.file}
      namePositions={rankedFile.namePositions}
      pathPositions={rankedFile.pathPositions}
      selected={rankedFile.file.relPath === selectedRelPath}
      onSelect={() => openFile(rankedFile.file.relPath)}
      onContextMenu={(event) => {
        event.preventDefault()
        setFileMenu({
          entry: { relPath: rankedFile.file.relPath, name: rankedFile.file.name, kind: "file" },
          x: event.clientX,
          y: event.clientY,
        })
      }}
    />
  )
  /** A folder's contents like the project file tree: subfolders first, then files. */
  const treeContents = (rowId: string, folder: TreeFolder) => (
    <>
      {folder.folders.map((child) => {
        const id = `${rowId}/${child.path}`
        const open = isOpen(id)
        return (
          <div key={child.path} className="flex flex-col gap-1">
            <FolderRow
              testId="analysis-folder"
              dataName={child.path}
              label={child.name}
              isPath={false}
              open={open}
              rowRef={isTarget(id) ? targetRow : undefined}
              onToggle={() => toggleRow(id)}
              help={t("Show or hide the files of this folder.")}
            />
            {open ? (
              <div
                data-testid="analysis-folder-contents"
                className="ml-3 flex flex-col gap-1 border-border border-l pl-1"
              >
                {/* Folders has no experiment rows, so its folders show the chats. */}
                {rowId === "loose" && listing.data?.plainFolders ? chatRows(child.path) : null}
                {treeContents(rowId, child)}
              </div>
            ) : null}
          </div>
        )
      })}
      {folder.files.map(fileRow)}
    </>
  )
  /** An experiment row (or the loose files, or reports/) and, when open, its tree. */
  const experimentBlock = (
    id: string,
    testId: string,
    dataExperiment: string,
    label: string,
    node: { tree: TreeFolder; truncated: boolean; path?: string },
  ) => {
    const open = isOpen(id)
    return (
      <div
        key={id}
        data-testid={testId}
        data-experiment={dataExperiment}
        className="flex flex-col gap-1"
      >
        <FolderRow
          testId="analysis-experiment"
          dataName={dataExperiment}
          label={label}
          isPath={false}
          open={open}
          rowRef={isTarget(id) ? targetRow : undefined}
          onToggle={() => toggleRow(id)}
          help={t("Show or hide the files of this experiment.")}
        />
        {open ? (
          <div
            data-testid="analysis-experiment-files"
            className="ml-3 flex flex-col gap-1 border-border border-l pl-1"
          >
            {node.path && chatRows(node.path)}
            {node.truncated ? <TruncatedNotice /> : null}
            {treeContents(id, node.tree)}
          </div>
        ) : null}
      </div>
    )
  }
  const experimentNodeBlock = (node: ExperimentNode) =>
    experimentBlock(node.id, "analysis-experiment-group", node.experiment, node.experiment, node)

  // Selecting a category (or the selected one again) clears the format filter.
  const selectCategory = (category: DataFileCategory | "all") => {
    setCategoryFilter(category)
    setFormatFilter(null)
  }

  return (
    <ScienceTabShell
      layout="cards"
      testId="science-analysis"
      title={t("Analysis")}
      subtitle={t("Experiments logs and visualisation")}
      actions={
        <>
          <HeaderShortcuts
            view="analysis"
            projectId={selectedProjectId}
            onError={setShortcutError}
            onSkillSessionStarted={(session) =>
              selectedProjectId ? openAgent(selectedProjectId, session.label, session) : undefined
            }
            builtins={[
              {
                id: "analyze-experiments",
                label: t("Analyze experiments"),
                node: (
                  <button
                    type="button"
                    data-testid="analysis-analyze-experiments"
                    disabled={!selectedProjectId || analyzeExperiments.isPending}
                    aria-label={t("Analyze experiments")}
                    data-feature-label={t("Analyze experiments")}
                    title={selectedProjectId ? t("Analyze experiments") : t("Select a project")}
                    data-feature-help={t(
                      "Start an agent that summarises what each experiment shows",
                    )}
                    onClick={() => {
                      if (!selectedProjectId) return
                      setShortcutError(null)
                      analyzeExperiments.mutate({ projectId: selectedProjectId })
                    }}
                    className={headerIconButtonClass}
                  >
                    <Microscope className="size-3.5 shrink-0" aria-hidden />
                  </button>
                ),
              },
              {
                id: "report",
                label: t("Report"),
                node: (
                  <button
                    type="button"
                    {...reportSkill.buttonProps}
                    data-testid="analysis-report"
                    disabled={!selectedProjectId || report.isPending}
                    aria-label={t("Report")}
                    title={t("Report")}
                    data-feature-label={t("Report")}
                    data-feature-help={
                      selectedProjectId
                        ? `${t("Start an agent that builds a report with the report skill")}. ${t("Right-click to change its skill.")}`
                        : t("Select a project")
                    }
                    onClick={() => {
                      if (!selectedProjectId) return
                      setShortcutError(null)
                      report.mutate({ projectId: selectedProjectId })
                    }}
                    className={headerIconButtonClass}
                  >
                    <FileCode2 className="size-3.5 shrink-0" aria-hidden />
                  </button>
                ),
              },
              {
                id: "fetch-experiments",
                label: t("Fetch experiments"),
                node: selectedProject ? (
                  <ProjectWorkflowControl
                    key={selectedProject.id}
                    projectId={selectedProject.id}
                    projectName={selectedProject.name}
                    task="fetch-experiments"
                    variant="icon"
                    testId="analysis-fetch-experiments"
                    disabled={!gitAvailable}
                    disabledReason={!gitAvailable ? gitDisabledReason : undefined}
                  />
                ) : (
                  <button
                    type="button"
                    data-testid="analysis-fetch-experiments"
                    disabled
                    aria-label={t("Fetch experiments")}
                    title={t("Select a project")}
                    data-feature-label={t("Fetch experiments")}
                    className={headerIconButtonClass}
                  >
                    <CloudDownload className="size-3.5 shrink-0" aria-hidden />
                  </button>
                ),
              },
            ]}
          />
          {reportSkill.popups}
          {machineId === null ? (
            <ExperimentTracker repoPath={selectedProject?.repoPath ?? null} />
          ) : null}
          {target && !place && targetFolder !== null && missingFolder === targetFolder ? (
            <WindowNotice
              key={targetFolder}
              role="status"
              testId="analysis-no-files"
              message={t("No files in Analysis for {experiment}").replace("{experiment}", target)}
            />
          ) : null}
          {shortcutError ? (
            <WindowNotice
              role="alert"
              message={shortcutError}
              testId="analysis-shortcut-error"
              onDismiss={() => setShortcutError(null)}
            />
          ) : null}
          {oldFetchInstructions.trim() ? (
            <WindowNotice
              role="status"
              persistent
              testId="analysis-old-fetch-instructions"
              message={`${t("PI Lab no longer uses your saved fetch instructions. To keep them, add this text to .claude/skills/fetch-experiments/SKILL.md in the project:")}\n\n${oldFetchInstructions}`}
              action={
                <Button variant="outline" size="sm" onClick={() => setOldFetchInstructions("")}>
                  {t("Dismiss")}
                </Button>
              }
            />
          ) : null}
        </>
      }
    >
      {/* Each column is its own rounded card, 12px apart, like the project view. They fit
          the row's width: when it runs short the file list narrows, then the preview. */}
      <div ref={rowRef} className="flex min-h-0 flex-1 gap-3 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {projects.length === 0 ? (
            <div className="relative min-h-0 flex-1 overflow-y-auto p-3">
              <NoProjectsState />
            </div>
          ) : (
            // A click on empty space (an element marked data-deselect-area itself, not
            // a file, control or preview content inside it) deselects, like Escape.
            // biome-ignore lint/a11y/useKeyWithClickEvents: Escape is the keyboard way to deselect.
            // biome-ignore lint/a11y/noStaticElementInteractions: only empty backgrounds react.
            <div
              data-deselect-area
              className="flex min-h-0 flex-1 gap-3"
              onClick={(event) => {
                if (
                  event.target instanceof HTMLElement &&
                  event.target.hasAttribute("data-deselect-area")
                ) {
                  closeActiveRef.current()
                }
              }}
            >
              {/* Left card: search + category filter + file list, resizable from the gap on its right. */}
              <div
                data-testid="analysis-files-column"
                className="relative flex min-h-0 shrink-0"
                style={{ width: drawnFilesWidth }}
              >
                <EdgeResizeHandle
                  side="right"
                  width={drawnFilesWidth}
                  onResize={setFilesWidth}
                  onResizeEnd={persistFilesWidth}
                  min={ANALYSIS_FILES_MIN_WIDTH}
                  max={ANALYSIS_FILES_MAX_WIDTH}
                  testId="analysis-files-edge-drag"
                />
                <div
                  data-deselect-area
                  className="ux-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border"
                >
                  <div
                    data-deselect-area
                    className="flex shrink-0 flex-col gap-2 border-border border-b px-4 py-2"
                  >
                    <ProjectPicker
                      testId="analysis-project-select"
                      label={t("Analysis project")}
                      help={t("Choose which project repository to scan for data files.")}
                      value={selectedProjectId ?? ""}
                      projects={projects}
                      allLabel={null}
                      onChange={chooseProject}
                    />
                    {selectedProjectId ? (
                      <ResultsFolderField
                        key={selectedProjectId}
                        projectId={selectedProjectId}
                        projectPath={selectedProject?.repoPath ?? null}
                        resultsFolder={listing.data?.resultsFolder ?? null}
                        overridden={listing.data?.overridden === true}
                        exists={listing.data?.exists ?? null}
                        listError={listing.error?.message}
                      />
                    ) : null}
                    <div className="relative">
                      <Search className="-translate-y-1/2 absolute top-1/2 left-2.5 size-3.5 text-muted-foreground" />
                      <Input
                        data-testid="analysis-search"
                        aria-label={t("Search data files")}
                        data-feature-label={t("Search data files")}
                        data-feature-help={t(
                          "Filter this project's discovered data files by name or path.",
                        )}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("Search files…")}
                        className="h-7 pl-7 text-xs md:text-xs"
                        disabled={allFiles.length === 0}
                      />
                    </div>
                    {categoriesPresent.length > 0 ? (
                      <div
                        className="mt-1 flex flex-wrap gap-1"
                        data-testid="analysis-category-filters"
                      >
                        <FilterChip
                          label={t("All")}
                          active={categoryFilter === "all"}
                          onClick={() => selectCategory("all")}
                          testId="analysis-category-all"
                          size="category"
                          disabled={false}
                        />
                        {categoriesPresent.map((category) => (
                          <FilterChip
                            key={category}
                            label={t(DATA_FILE_CATEGORY_LABELS[category])}
                            active={categoryFilter === category}
                            onClick={() => selectCategory(category)}
                            testId={`analysis-category-${category}`}
                            size="category"
                            disabled={false}
                          />
                        ))}
                      </div>
                    ) : null}
                    {/* A selected category always shows its row; All only with several formats. */}
                    {formatRow.length > (categoryFilter === "all" ? 1 : 0) ? (
                      // One line only: a row wider than the panel scrolls sideways.
                      <div
                        className="flex shrink-0 gap-1 overflow-x-auto [scrollbar-width:none] [&>*]:shrink-0"
                        data-testid="analysis-format-filters"
                      >
                        {formatRow.map(({ chip, present }) => (
                          <FilterChip
                            key={chip.id}
                            label={chip.label}
                            active={formatFilter === chip.id}
                            onClick={() =>
                              setFormatFilter((current) => (current === chip.id ? null : chip.id))
                            }
                            testId={`analysis-format-${chip.id}`}
                            size="format"
                            disabled={!present}
                          />
                        ))}
                      </div>
                    ) : null}
                  </div>

                  {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move the focus between the row buttons inside. */}
                  <div
                    data-testid="analysis-files-list"
                    data-deselect-area
                    onKeyDown={moveListFocus}
                    className="min-h-0 flex-1 overflow-y-auto"
                  >
                    {listing.data?.partial ? (
                      <p
                        data-testid="analysis-partial"
                        role="status"
                        className="m-3 text-right text-muted-foreground text-xs"
                        title={listing.data.skipped.join("\n")}
                      >
                        {t("{count} paths could not be read").replace(
                          "{count}",
                          String(listing.data.skipped.length),
                        )}
                      </p>
                    ) : null}
                    {listing.isError ? (
                      <WindowNotice
                        role="alert"
                        testId="analysis-list-error"
                        message={`${t("Could not read project data files:")} ${listing.error.message}`}
                      />
                    ) : resultsMissing && allFiles.length === 0 ? null : allFiles.length === 0 &&
                      !listing.isLoading ? (
                      <EmptyState />
                    ) : (
                      <div data-deselect-area className="flex flex-col gap-3 p-3">
                        {chats.error && (
                          <WindowNotice
                            role="alert"
                            message={chats.error.message}
                            testId="analysis-chats-error"
                          />
                        )}
                        {resultsMissing ? (
                          <p
                            data-testid="analysis-results-missing"
                            className="rounded border border-border border-dashed px-2 py-1.5 text-muted-foreground text-xs"
                          >
                            {t("No {folder} folder in this project").replace(
                              "{folder}",
                              `${listing.data?.resultsFolder ?? ""}/`,
                            )}
                          </p>
                        ) : null}
                        {flatList ? (
                          <div data-testid="analysis-flat-files" className="flex flex-col gap-1">
                            {(listing.data?.truncatedExperiments.length ?? 0) > 0 ? (
                              <TruncatedNotice />
                            ) : null}
                            {flatFiles.map((entry, index) => {
                              const path = experimentPath(entry.file)
                              const previous = flatFiles[index - 1]
                              if (
                                !path ||
                                (previous && experimentPath(previous.file) === path) ||
                                !byExperiment.has(path)
                              )
                                return fileRow(entry)
                              return (
                                <div key={entry.file.relPath} className="flex flex-col gap-1">
                                  {chatRows(path)}
                                  {fileRow(entry)}
                                </div>
                              )
                            })}
                          </div>
                        ) : onlyLooseFiles && model.loose ? (
                          <div data-testid="analysis-flat-files" className="flex flex-col gap-1">
                            {model.loose.truncated ? <TruncatedNotice /> : null}
                            {treeContents("loose", model.loose.tree)}
                          </div>
                        ) : (
                          <>
                            {model.groups.map((group) => {
                              const open = isOpen(group.id)
                              return (
                                <div
                                  key={group.id}
                                  data-testid="analysis-group-block"
                                  data-group={group.group}
                                  className="flex flex-col gap-1"
                                >
                                  <FolderRow
                                    testId="analysis-group"
                                    dataName={group.group}
                                    label={group.group}
                                    isPath
                                    open={open}
                                    rowRef={isTarget(group.id) ? targetRow : undefined}
                                    onToggle={() => toggleRow(group.id)}
                                    help={t("Show or hide the experiments of this group.")}
                                  />
                                  {open ? (
                                    <div
                                      data-testid="analysis-group-contents"
                                      className="ml-3 flex flex-col gap-1 border-border border-l pl-1"
                                    >
                                      {group.experiments.map(experimentNodeBlock)}
                                      {group.truncated ? <TruncatedNotice /> : null}
                                      {treeContents(group.id, group.tree)}
                                    </div>
                                  ) : null}
                                </div>
                              )
                            })}
                            {model.experiments.map(experimentNodeBlock)}
                            {model.loose && listing.data?.plainFolders ? (
                              <>
                                {model.loose.truncated ? <TruncatedNotice /> : null}
                                {treeContents("loose", model.loose.tree)}
                              </>
                            ) : null}
                            {model.loose && !listing.data?.plainFolders
                              ? experimentBlock(
                                  "loose",
                                  "analysis-experiment-group",
                                  "",
                                  t("No experiment"),
                                  model.loose,
                                )
                              : null}
                            {model.reports
                              ? experimentBlock(
                                  "reports",
                                  "analysis-reports-group",
                                  "reports/",
                                  t("Reports (reports/)"),
                                  model.reports,
                                )
                              : null}
                          </>
                        )}

                        {filtered.length === 0 && allFiles.length > 0 ? (
                          <p
                            data-testid="analysis-no-matches"
                            className="px-1 text-muted-foreground text-xs"
                          >
                            {t("No files match the current filter.")}
                          </p>
                        ) : null}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Right card: preview pane for the selected file. */}
              <div
                data-testid="analysis-preview-column"
                data-deselect-area
                className="ux-panel ux-dock flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border"
              >
                {selectedProjectId &&
                tabs.loadedFor === selectedProjectId &&
                tabs.files.length > 0 ? (
                  <>
                    <div
                      ref={tabBar}
                      data-testid="analysis-tab-bar"
                      className="ux-toolbar @container/controls relative flex shrink-0 items-stretch border-border border-b bg-muted/30"
                    >
                      {/* Empty: the tabs start after the first part of the bar. */}
                      <div className="shrink-0" />
                      <div className="flex-1" />
                      <div className="flex min-w-0 items-center gap-0.5 px-1">
                        <div
                          ref={setFileControls}
                          className="peer flex min-w-0 items-center gap-2 overflow-hidden pe-1 empty:hidden"
                        />
                        <NewPaneButtons
                          onNewPane={(create) => openNewPane(selectedProjectId, create)}
                        />
                      </div>
                    </div>
                    <div className="flex min-h-0 flex-1">
                      <div className="ux-tab-area relative flex min-h-0 min-w-0 flex-1 flex-col">
                        <SplitDock
                          key={selectedProjectId}
                          toolbar={tabBar}
                          items={tabs.files.map(
                            (relPath): DockItem => ({
                              id: fileItemId(relPath),
                              tab: ({ visible, activate }) => (
                                <CentralTab
                                  kind="file"
                                  label={relPath.slice(relPath.lastIndexOf("/") + 1)}
                                  tooltip={relPath}
                                  active={visible}
                                  onSelect={activate}
                                  onClose={() => tabs.close(relPath)}
                                />
                              ),
                              content: () => (
                                <AnalysisPreview
                                  projectId={selectedProjectId}
                                  projectPath={selectedProject?.repoPath ?? null}
                                  relPath={relPath}
                                  kind={
                                    allFiles.find((file) => file.relPath === relPath)?.kind ??
                                    classifyDataFile(relPath)
                                  }
                                  onOpenNotebook={(notebook) => {
                                    setPendingNotebook(selectedProjectId, notebook)
                                    showProject(selectedProjectId)
                                  }}
                                  controls={tabs.active === relPath ? fileControls : null}
                                />
                              ),
                            }),
                          )}
                          restoringIds={[]}
                          activeId={tabs.active ? fileItemId(tabs.active) : null}
                          onActivate={(id) => tabs.activate(id.slice("file:".length))}
                          onOpenDroppedFile={tabs.openNewTab}
                          onPanelTabDropped={null}
                          placementFor={tabs.placementFor}
                          empty={<NoSelectionState />}
                          initialLayout={tabs.initialLayout}
                          onLayoutChange={tabs.onLayoutChange}
                          onRestoreFailed={(message) => setShortcutError(message)}
                          handle={null}
                        />
                      </div>
                    </div>
                  </>
                ) : resultsMissing && allFiles.length === 0 && !listing.isError ? (
                  <ResultsMissingState resultsFolder={listing.data?.resultsFolder ?? ""} />
                ) : (
                  <div className="relative h-full min-h-0">
                    <NoSelectionState />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {selectedProjectId ? (
        <AnalysisFileMenu
          projectId={selectedProjectId}
          menu={fileMenu}
          onClose={closeFileMenu}
          onOpen={openFile}
          onMoved={(from, to) => {
            if (to) renameProjectPinnedPanel(selectedProjectId, from, to)
            tabs.moved(from, to)
          }}
        />
      ) : null}
      {findOpen ? (
        <QuickFind
          ariaLabel={t("Find a file")}
          placeholder={t("Find a file…")}
          scopeLabel={t("Selected project files")}
          allowGlobalSearch
          items={findItems}
          emptyText={t("No matching files")}
          onSelect={(item) => openFile(item.id)}
          onClose={() => setFindOpen(false)}
        />
      ) : null}
    </ScienceTabShell>
  )
}

/** A folder path with a line break opportunity after each "/". */
function PathWithBreaks({ path }: { path: string }) {
  const parts = path.split("/")
  return parts.map((part, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed path, in order.
    <span key={index}>
      {part}
      {index < parts.length - 1 ? (
        <>
          /<wbr />
        </>
      ) : null}
    </span>
  ))
}

/** A folder of a row's file tree: its subfolders and files (both sorted by name). */
interface TreeFolder {
  name: string
  /** Its path inside the row ("" for the row itself). */
  path: string
  folders: TreeFolder[]
  files: RankedAnalysisFile[]
}

/** Keep the same expansion key when entering from a saved chat or opening a row. */
function experimentRowId(group: string | null, experiment: string): string {
  return `e:${group ?? ""}\u0000${experiment}`
}

/**
 * The experiment's folder as the list names it. The given folder can differ from it in
 * upper and lower case, or be missing when the server found no run. Then the folder is the
 * one the listing gives to the experiment with this id.
 */
function listedFolder(
  id: string,
  given: string | undefined,
  resultsFolder: string,
  files: readonly DataFileEntry[],
): string {
  const results = resultsFolder.replace(/^(\.\/+)+|\/+$/g, "")
  if (given) {
    // macOS finds a folder whatever the case of its name.
    const start = `${given}/`.toLowerCase()
    const inside = files.find(({ relPath }) => relPath.toLowerCase().startsWith(start))
    if (inside) return inside.relPath.slice(0, given.length)
  }
  const name = id.toLowerCase()
  const paths = files.map(experimentPath).filter((path) => path !== null)
  const path =
    paths.find((candidate) => candidate.toLowerCase() === name) ??
    paths.find((candidate) => candidate.toLowerCase().endsWith(`/${name}`))
  if (path) return `${results}/${path}`
  // Run files directly in the results folder are an experiment with the folder's name.
  if (id === results.split("/").at(-1)) return results
  return given ?? `${results}/${id}`
}

/**
 * Where a project folder is in the list: the rows to open, the row to mark (the folder
 * itself, or null when the structure has no row for it) and its first file. Null when no
 * file inside the folder is listed.
 */
function placeOf(
  folder: string,
  files: readonly DataFileEntry[],
): { open: string[]; row: string | null; file: string } | null {
  // In the order the list shows them.
  const [file] = files
    .filter(({ relPath }) => relPath.startsWith(`${folder}/`))
    .sort((a, b) => byName(a.relPath, b.relPath))
  if (!file) return null
  const { relPath, innerPath, group, experiment } = file
  const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")))
  /** The folder that the file's outermost row stands for. */
  const root = relPath.slice(0, -(innerPath.length + 1))
  const rows: { id: string; path: string }[] = []
  if (file.inReportsFolder) rows.push({ id: "reports", path: root })
  else if (group === null && experiment === null) rows.push({ id: "loose", path: root })
  if (group !== null) rows.push({ id: `g:${group}`, path: experiment ? parent(root) : root })
  if (experiment !== null) rows.push({ id: experimentRowId(group, experiment), path: root })
  const rowId = rows.at(-1)?.id ?? ""
  const folders = innerPath.split("/").slice(0, -1)
  for (const index of folders.keys()) {
    const inner = folders.slice(0, index + 1).join("/")
    rows.push({ id: `${rowId}/${inner}`, path: `${root}/${inner}` })
  }
  const open = rows.filter(({ path }) => folder === path || folder.startsWith(`${path}/`))
  // A folder above a group row has no row of its own, so its first group is shown.
  const shown = open.length > 0 ? open : rows.slice(0, 1)
  const row = shown.at(-1)?.id ?? null
  return { open: shown.map(({ id }) => id), row: row === "loose" ? null : row, file: relPath }
}

/** An experiment row: its files as a tree. */
interface ExperimentNode {
  /** Unique id, also the key of its open state. */
  id: string
  /** Its path inside the results folder, which its saved chats name. */
  path: string
  experiment: string
  tree: TreeFolder
  /** True when the listing kept only the experiment's first files. */
  truncated: boolean
}

/** A group row: the folders above the experiment level, its experiments and its own files. */
interface GroupNode {
  id: string
  group: string
  experiments: ExperimentNode[]
  tree: TreeFolder
  truncated: boolean
}

/** The file list: group rows, experiments with no group, loose files, reports/. */
interface ListModel {
  groups: GroupNode[]
  experiments: ExperimentNode[]
  loose: { tree: TreeFolder; truncated: boolean } | null
  reports: { tree: TreeFolder; truncated: boolean } | null
}

/** Sort names like the file tree: numbers in order. */
function byName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true })
}

/** Build the folder tree of a row's files from their `innerPath`. */
function buildTree(files: RankedAnalysisFile[]): TreeFolder {
  const root: TreeFolder = { name: "", path: "", folders: [], files: [] }
  for (const rankedFile of files) {
    const parts = rankedFile.file.innerPath.split("/").slice(0, -1)
    let folder = root
    for (const part of parts) {
      const path = folder.path === "" ? part : `${folder.path}/${part}`
      let child = folder.folders.find((candidate) => candidate.name === part)
      if (!child) {
        child = { name: part, path, folders: [], files: [] }
        folder.folders.push(child)
      }
      folder = child
    }
    folder.files.push(rankedFile)
  }
  const sort = (folder: TreeFolder): void => {
    folder.folders.sort((a, b) => byName(a.name, b.name))
    folder.files.sort((a, b) => byName(a.file.name, b.file.name))
    for (const child of folder.folders) sort(child)
  }
  sort(root)
  return root
}

/**
 * Group the filtered files into the list model. Groups and experiments are
 * sorted by name; a row with no matching files is left out.
 */
function buildListModel(
  files: RankedAnalysisFile[],
  truncated: Array<{ group: string | null; experiment: string | null; inReportsFolder: boolean }>,
): ListModel {
  const isCut = (group: string | null, experiment: string | null, inReportsFolder: boolean) =>
    truncated.some(
      (entry) =>
        entry.group === group &&
        entry.experiment === experiment &&
        entry.inReportsFolder === inReportsFolder,
    )
  const byRow = new Map<string, RankedAnalysisFile[]>()
  const reports: RankedAnalysisFile[] = []
  for (const rankedFile of files) {
    if (rankedFile.file.inReportsFolder) {
      reports.push(rankedFile)
      continue
    }
    const key = `${rankedFile.file.group ?? ""}\u0000${rankedFile.file.experiment ?? ""}`
    const row = byRow.get(key)
    if (row) row.push(rankedFile)
    else byRow.set(key, [rankedFile])
  }
  const groups = new Map<string, GroupNode>()
  const experiments: ExperimentNode[] = []
  let loose: ListModel["loose"] = null
  for (const rowFiles of byRow.values()) {
    const { group, experiment } = rowFiles[0]?.file ?? { group: null, experiment: null }
    if (group === null && experiment === null) {
      loose = { tree: buildTree(rowFiles), truncated: isCut(null, null, false) }
      continue
    }
    if (group !== null && !groups.has(group)) {
      groups.set(group, {
        id: `g:${group}`,
        group,
        experiments: [],
        tree: buildTree([]),
        truncated: false,
      })
    }
    const groupNode = group === null ? null : (groups.get(group) ?? null)
    if (experiment === null) {
      if (groupNode) {
        groupNode.tree = buildTree(rowFiles)
        groupNode.truncated = isCut(group, null, false)
      }
      continue
    }
    const node: ExperimentNode = {
      id: experimentRowId(group, experiment),
      path: group ? `${group}/${experiment}` : experiment,
      experiment,
      tree: buildTree(rowFiles),
      truncated: isCut(group, experiment, false),
    }
    if (groupNode) groupNode.experiments.push(node)
    else experiments.push(node)
  }
  for (const group of groups.values()) {
    group.experiments.sort((a, b) => byName(a.experiment, b.experiment))
  }
  experiments.sort((a, b) => byName(a.experiment, b.experiment))
  return {
    groups: [...groups.values()].sort((a, b) => byName(a.group, b.group)),
    experiments,
    loose,
    reports:
      reports.length > 0 ? { tree: buildTree(reports), truncated: isCut(null, null, true) } : null,
  }
}

/** A collapsible row of the list (a group, an experiment or a folder); no counts. */
function FolderRow({
  testId,
  dataName,
  label,
  isPath,
  open,
  rowRef,
  onToggle,
  help,
}: {
  testId: "analysis-group" | "analysis-experiment" | "analysis-folder"
  /** The row's `data-group`, `data-experiment` or `data-folder` value. */
  dataName: string
  label: string
  /** True when `label` is a folder path (it then wraps after each "/"). */
  isPath: boolean
  open: boolean
  /** Given to the folder of the experiment that Analysis was opened for. */
  rowRef: React.RefObject<HTMLButtonElement | null> | undefined
  onToggle: () => void
  help: string
}) {
  const dataAttribute =
    testId === "analysis-group"
      ? { "data-group": dataName }
      : testId === "analysis-experiment"
        ? { "data-experiment": dataName }
        : { "data-folder": dataName }
  return (
    <button
      type="button"
      ref={rowRef}
      data-testid={testId}
      {...dataAttribute}
      aria-expanded={open}
      aria-current={rowRef ? "true" : undefined}
      data-feature-label={label}
      data-feature-help={help}
      onClick={onToggle}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
        rowRef ? "bg-muted" : "hover:bg-muted/60",
      )}
    >
      <ChevronRight
        className={cn(
          "size-3.5 shrink-0 text-muted-foreground transition-transform",
          open && "rotate-90",
        )}
        aria-hidden
      />
      <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      {/* A long name wraps (after a "/" first) and shows in full on hover. */}
      <span
        data-testid={`${testId}-label`}
        className={cn(
          "min-w-0 flex-1 [overflow-wrap:anywhere]",
          testId !== "analysis-folder" && "font-medium",
        )}
        title={label}
      >
        {isPath ? <PathWithBreaks path={label} /> : label}
      </span>
    </button>
  )
}

/** Shown in an open row whose files were cut at the listing's per-row cap. */
function TruncatedNotice() {
  const t = useTranslate()
  return (
    <p
      data-testid="analysis-experiment-truncated"
      role="status"
      className="px-2 text-right text-[10px] text-muted-foreground"
    >
      {t("More files than listed")}
    </p>
  )
}

/** A single file row in the list (icon, name, repo-relative path, size). */
function FileRow({
  rowRef,
  file,
  namePositions,
  pathPositions,
  selected,
  onSelect,
  onContextMenu,
}: {
  /** Given to the first file of the experiment that Analysis was opened for. */
  rowRef: React.RefObject<HTMLButtonElement | null> | undefined
  file: DataFileEntry
  namePositions: number[]
  pathPositions: number[]
  selected: boolean
  onSelect: () => void
  /** Right-click: the file's menu. */
  onContextMenu: (event: React.MouseEvent) => void
}) {
  const t = useTranslate()
  return (
    <button
      type="button"
      ref={rowRef}
      data-testid="analysis-file"
      data-rel-path={file.relPath}
      data-kind={file.kind}
      aria-pressed={selected}
      aria-current={rowRef ? "true" : undefined}
      data-feature-label={file.name}
      data-feature-help={t("Open a read-only preview of this repository data file.")}
      onClick={onSelect}
      onContextMenu={onContextMenu}
      // Dragged onto the preview, the file opens as another tab or split.
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(FILE_DRAG_TYPE, file.relPath)
        event.dataTransfer.effectAllowed = "copyMove"
      }}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
        selected ? "bg-accent text-accent-foreground" : rowRef ? "bg-muted" : "hover:bg-muted/60",
      )}
    >
      <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium" title={file.relPath}>
          <HighlightedText text={file.name} positions={namePositions} />
        </span>
        {file.relPath !== file.name ? (
          <span className="truncate text-[10px] text-muted-foreground" title={file.relPath}>
            <HighlightedText text={file.relPath} positions={pathPositions} />
          </span>
        ) : null}
      </span>
      <span className="shrink-0 text-[10px] text-muted-foreground/70">{formatSize(file.size)}</span>
    </button>
  )
}

/** A file that passes the filters, with its search match positions. */
interface RankedAnalysisFile {
  file: DataFileEntry
  namePositions: number[]
  pathPositions: number[]
}

function HighlightedText({ text, positions }: { text: string; positions: number[] }) {
  let offset = 0
  return highlightSegments(text, positions).map((segment) => {
    const start = offset
    offset += segment.text.length
    return segment.matched ? (
      <mark
        key={`matched-${start}`}
        data-testid="analysis-match"
        className="bg-transparent font-semibold text-primary"
      >
        {segment.text}
      </mark>
    ) : (
      <span key={`plain-${start}`}>{segment.text}</span>
    )
  })
}

/** A clickable filter chip: a category or "All", or a (smaller) format chip. */
function FilterChip({
  label,
  active,
  onClick,
  testId,
  size,
  disabled,
}: {
  label: string
  active: boolean
  onClick: () => void
  testId: string
  /** "format" chips (the second row) have smaller text and padding. */
  size: "category" | "format"
  /** A format with no files: greyed out and not clickable. */
  disabled: boolean
}) {
  const t = useTranslate()
  return (
    <button
      type="button"
      data-testid={testId}
      data-active={active}
      aria-pressed={active}
      disabled={disabled}
      data-feature-label={`${label} ${t("filter")}`}
      data-feature-help={t("Filter the data-file list by format or analysis category.")}
      onClick={onClick}
      className={cn(
        badgeVariants({ variant: active ? "default" : "muted" }),
        "cursor-pointer select-none disabled:cursor-not-allowed disabled:opacity-40",
        size === "format" && "px-1.5 py-0 text-[10px]",
      )}
    >
      {label}
    </button>
  )
}

/** Human-readable byte size (B / KB / MB). */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Shown when no project is open at all (nothing to scan). */
function NoProjectsState() {
  const t = useTranslate()
  return (
    <div
      data-testid="science-analysis-no-projects"
      className="ux-panel flex flex-col items-center gap-3 rounded-lg border border-border border-dashed p-12 text-center"
    >
      <ChartArea className="size-8 text-muted-foreground" aria-hidden />
      <div className="flex flex-col gap-1">
        <p className="font-medium text-foreground text-sm">{t("No projects open")}</p>
        <p className="max-w-sm text-muted-foreground text-xs leading-relaxed">
          {t("Open a project from the sidebar to browse the data files in its repo.")}
        </p>
      </div>
    </div>
  )
}

/**
 * The results folder row above the file search: the folder Analysis lists,
 * "Change…" (folder picker; the router accepts only folders inside the
 * project and stores it for this project) and, when the project uses its own
 * folder, "Reset to default". A refused folder shows the reason. When the
 * folder does not exist (`exists: false`) no folder is shown; the one-liner
 * "Select experiments folder" and an accent glow on its "Select…" button (it
 * fades in and out until clicked) point the user to it. Below
 * it, the project's experiments folder structure.
 */
function ResultsFolderField({
  projectId,
  projectPath,
  resultsFolder,
  overridden,
  exists,
  listError,
}: {
  projectId: string
  /** The project's folder, where the folder picker opens; null while unknown. */
  projectPath: string | null
  resultsFolder: string | null
  overridden: boolean
  /** Whether the folder exists; null while the listing loads. */
  exists: boolean | null
  listError: string | undefined
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const setResultsFolder = useMutation(
    trpc.science.analysis.setResultsFolder.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: trpc.science.analysis.listFiles.queryKey() }),
    }),
  )
  const pickDirectory = useMutation(trpc.system.pickDirectory.mutationOptions())
  const busy = setResultsFolder.isPending || pickDirectory.isPending
  const error = pickDirectory.error ?? setResultsFolder.error
  const missing = exists === false
  // The ring stays on the Select… button until it is clicked.
  const [ringClicked, setRingClicked] = useState(false)
  const change = (): void => {
    setRingClicked(true)
    setResultsFolder.reset()
    pickDirectory.mutate(projectPath ? { defaultPath: projectPath } : undefined, {
      onSuccess: (dir) => {
        if (dir) setResultsFolder.mutate({ projectId, dir })
      },
    })
  }
  const buttonClass =
    "shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
  return (
    <div data-testid="analysis-results-folder" className="flex flex-col gap-1">
      {/* With no folder yet, the heading asks for one; once there is one it names it. */}
      <span
        data-testid={missing ? "analysis-select-folder-prompt" : "analysis-results-folder-heading"}
        className="font-medium text-[10px] text-muted-foreground uppercase tracking-wider"
      >
        {missing ? t("Select experiments folder") : t("Results folder")}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {exists === null ? (
          <LoadingDots label={t("Finding the results folder…")} />
        ) : missing ? null : (
          <span
            data-testid="analysis-results-folder-path"
            className="min-w-0 flex-1 truncate font-mono text-xs"
            title={resultsFolder === null ? undefined : `${resultsFolder}/`}
          >
            {resultsFolder === null ? "" : `${resultsFolder}/`}
          </span>
        )}
        <button
          type="button"
          data-testid="analysis-results-folder-change"
          data-highlighted={missing && !ringClicked}
          data-feature-label={t("Change results folder")}
          data-feature-help={t(
            "Choose a folder inside the project to list in Analysis. Its folders are grouped by the experiments folder structure below.",
          )}
          disabled={busy}
          onClick={change}
          className={cn(buttonClass, missing && !ringClicked && "analysis-select-folder-glow")}
        >
          {missing ? t("Select…") : t("Change…")}
        </button>
        {overridden ? (
          <button
            type="button"
            data-testid="analysis-results-folder-reset"
            data-feature-label={t("Reset to default")}
            data-feature-help={t("Use the default results folder from Settings again.")}
            disabled={busy}
            onClick={() => setResultsFolder.mutate({ projectId, dir: null })}
            className={buttonClass}
          >
            {t("Reset to default")}
          </button>
        ) : null}
      </div>
      {error ? (
        <WindowNotice role="alert" message={error.message} testId="analysis-results-folder-error" />
      ) : null}
      {/* The label sits above the select so the select gets the column's full width. */}
      <div className="flex min-w-0 flex-col gap-1">
        <span className="font-medium text-[10px] text-muted-foreground uppercase tracking-wider">
          {t("Structure")}
        </span>
        <div className="flex min-w-0 items-start gap-1.5">
          <div className="min-w-0 flex-1">
            <ExperimentsStructureSelect
              projectId={projectId}
              testId="analysis-structure"
              listError={listError}
            />
          </div>
          <FlatListToggle />
        </div>
      </div>
    </div>
  )
}

/**
 * Hide the folder tree: list the files directly, each with its path below its
 * name. The same choice as Settings > Analysis (kept globally).
 */
function FlatListToggle() {
  const t = useTranslate()
  const [flatList, setFlatList] = useAnalysisFlatList()
  const label = t("Hide folders")
  return (
    <button
      type="button"
      data-testid="analysis-flat-toggle"
      aria-pressed={flatList}
      aria-label={label}
      title={label}
      data-feature-label={label}
      data-feature-help={t("List the files directly, each with its path, without folders.")}
      onClick={() => setFlatList(!flatList)}
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md border border-border hover:bg-accent",
        flatList && "bg-accent text-accent-foreground",
      )}
    >
      <ListTree className="size-3.5" aria-hidden />
    </button>
  )
}

/**
 * Shown in the preview card when the results folder does not exist in the selected
 * project and nothing else is listed; the file list card keeps the folder field.
 */
function ResultsMissingState({ resultsFolder }: { resultsFolder: string }) {
  const t = useTranslate()
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div
        data-testid="analysis-results-missing"
        className="ux-panel flex flex-col items-center gap-3 rounded-lg border border-border border-dashed p-8 text-center"
      >
        <ChartArea className="size-8 text-muted-foreground" aria-hidden />
        <div className="flex flex-col gap-1">
          <p className="font-medium text-foreground text-sm">
            {t("No {folder} folder in this project").replace("{folder}", `${resultsFolder}/`)}
          </p>
          <p className="max-w-xs text-muted-foreground text-xs leading-relaxed">
            {t("Use Select… above to choose the folder that holds the experiment results.")}
          </p>
        </div>
      </div>
    </div>
  )
}

/** Shown when the selected project has no data/analysis files. */
function EmptyState() {
  const t = useTranslate()
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div
        data-testid="science-analysis-empty"
        className="ux-panel flex flex-col items-center gap-3 rounded-lg border border-border border-dashed p-8 text-center"
      >
        <ChartArea className="size-8 text-muted-foreground" aria-hidden />
        <div className="flex flex-col gap-1">
          <p className="font-medium text-foreground text-sm">{t("No data files found")}</p>
          <p className="max-w-xs text-muted-foreground text-xs leading-relaxed">
            {t(
              "Analysis lists the data files, images, notebooks, and plots discovered in the project's repo.",
            )}
          </p>
        </div>
      </div>
    </div>
  )
}

/** Right-pane placeholder before a file is selected. */
function NoSelectionState() {
  const t = useTranslate()
  return (
    <div
      data-testid="analysis-no-selection"
      className="flex h-full items-center justify-center p-6 text-center"
    >
      <p className="max-w-xs text-muted-foreground text-sm">{t("Select a file to view it.")}</p>
    </div>
  )
}

/** The rows of the Analysis file list that the arrow keys move between, in list order. */
const LIST_ROWS = [
  '[data-testid="analysis-group"]',
  '[data-testid="analysis-experiment"]',
  '[data-testid="analysis-folder"]',
  '[data-testid="analysis-file"]',
].join(", ")

/**
 * Up and down arrows move the focus between the file list's rows (groups,
 * experiments, folders and files); Enter or Space then opens the focused row,
 * as a click does.
 */
function moveListFocus(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(LIST_ROWS)]
  if (rows.length === 0) return
  event.preventDefault()
  const current = rows.indexOf(document.activeElement as HTMLElement)
  const next =
    current === -1
      ? event.key === "ArrowDown"
        ? 0
        : rows.length - 1
      : Math.min(rows.length - 1, Math.max(0, current + (event.key === "ArrowDown" ? 1 : -1)))
  const row = rows[next]
  row?.focus()
  row?.scrollIntoView({ block: "nearest" })
}

/** The setup wizard's "Checking…" spinner: something is being read (the results folder while it is scanned). */
function LoadingDots({ label }: { label: string }) {
  const t = useTranslate()
  return (
    <span
      data-testid="analysis-loading-dots"
      role="status"
      title={label}
      className="inline-flex min-w-0 flex-1 items-center gap-1 text-muted-foreground text-xs"
    >
      <Loader2 className="size-3 animate-spin" aria-hidden />
      {t("Checking…")}
    </span>
  )
}
