import type { EditorSettings } from "@pi-lab/local-db"
import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate, useRouterState } from "@tanstack/react-router"
import {
  Bug,
  ChartArea,
  FileCode2,
  FileDiff,
  FilePlus2,
  Files,
  FlaskConical,
  FolderGit2,
  FolderPlus,
  History,
  Inbox,
  Keyboard,
  LayoutDashboard,
  Library,
  ListPlus,
  Microscope,
  Moon,
  Network,
  NotebookPen,
  Origami,
  PanelLeft,
  Presentation,
  Save,
  ScanSearch,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  WandSparkles,
  Waypoints,
} from "lucide-react"
import type { ComponentType } from "react"
import { useGlobalChatSearch } from "../Chat/ChatSearch"
import { openDictationHistory } from "../dictation/historyPicker"
import { useTranslate } from "../i18n/language"
import { ISSUE_ACTION_LABELS, useOpenIssueForm } from "../issueReport/issueForms"
import { localServerOff } from "../machines/localServer"
import { projectRoute } from "../machines/projectRoute"
import { notesActionSearch } from "../Notes/noteState"
import {
  useExperimentalV2,
  useShowCodeChanges,
  useShowFilesPanel,
  useShownNavEntries,
  useSidebarCollapsed,
} from "../preferences/preferences"
import { useTheme } from "../providers/ThemeProvider"
import { readActiveQuickTarget } from "../QuickEditor/quickEditorState"
import { rememberSettingsReturnRoute } from "../routes/_shell/-settingsReturnRoute"
import { validateSettingsSearch } from "../routes/_shell/-settingsSearch"
import {
  type AddProjectRequest,
  useAddProjectController,
} from "../routes/_shell/components/AddProjectController"
import {
  type NewFileRequest,
  useNewFileController,
} from "../routes/_shell/components/NewFileController"
import { setPendingNewFile, setPendingOpenFile } from "../routes/_shell/projects/-pendingOpenFile"
import { openQuickAddTodo } from "../routes/_shell/science/components/ScienceTasks/quickAddTodoStore"
import { useTRPC } from "../trpc/react"
import { requestUpdateCheck } from "../updates/UpdateFeedback"
import { settingsSectionCommands, useDirectSettingsCommands } from "./settingsCommands"

/** A single entry in the global command palette: searchable label + the action it runs. */
export interface PaletteCommand {
  /** Stable id (React key + `data-command-id`). */
  id: string
  /** Primary, fuzzy-searched text. */
  label: string
  /** Secondary muted text shown on the right (e.g. a project's path). */
  hint?: string
  /** Setting names that should find this command without listing every option. */
  terms?: readonly string[]
  /** Section this belongs to (kept for ordering; not a header in v1). */
  group: "Navigate" | "View" | "Settings" | "Projects" | "Dictation"
  icon: ComponentType<{ className?: string }>
  /** Perform the action. The palette closes after success and shows rejected writes. */
  run?: (() => void) | (() => Promise<unknown>)
  /** Header this sub-list choice is listed under. */
  section?: string
  /** Instead of `run`: open a sub-list of choices that previews the highlighted one. */
  submenu?: PaletteSubmenu
}

/**
 * Choices shown in place of the command list, like VS Code's Color Theme picker.
 * With `preview`, the highlighted choice is shown live and Escape or closing the
 * palette calls `preview(null)` to go back to what was set before. Without it,
 * nothing changes until Enter. `apply` may return a promise; a rejection stays
 * visible in the palette.
 */
export interface PaletteSubmenu {
  /** Choices in display order; a third element puts the choice under that header. */
  options: readonly (readonly [value: string, label: string, section?: string])[]
  current: string
  preview: ((value: string | null) => void) | null
  apply: ((value: string) => void) | ((value: string) => Promise<unknown>)
}

/** Param-less navigation targets — literal `to`s so TanStack types them precisely. */
const NAV_TARGETS = [
  { id: "dashboard", label: "Go to Projects Dashboard", icon: LayoutDashboard, to: "/" },
  { id: "attention", label: "Go to Action needed", icon: Inbox, to: "/attention" },
  { id: "agent-graph", label: "Go to Agent graph", icon: Network, to: "/agent-graph" },
  { id: "lab", label: "Go to Lab manager", icon: Microscope, to: "/science/lab" },
  { id: "library", label: "Go to Library", icon: Library, to: "/science/library" },
  { id: "analysis", label: "Go to Analysis", icon: ChartArea, to: "/science/analysis" },
  { id: "slides", label: "Go to Slides", icon: Presentation, to: "/science/slides" },
  { id: "cluster", label: "Go to Cluster", icon: Server, to: "/science/cluster" },
  { id: "skills", label: "Go to Skills", icon: Origami, to: "/science/skills" },
  { id: "workflows", label: "Go to Routines", icon: Waypoints, to: "/automations" },
  { id: "editor", label: "Go to Editor", icon: FileCode2, to: "/quick-edit" },
  { id: "notes", label: "Go to Notes", icon: NotebookPen, to: "/notes" },
  { id: "settings", label: "Open Settings", icon: Settings, to: "/settings" },
] as const

/** Build the palette's controller-backed New/Add Project command. */
export function createAddProjectCommand(
  openAddProject: (request: AddProjectRequest) => void,
  navigateToProject: (projectId: string, machineId: string | null) => void,
): PaletteCommand {
  return {
    id: "add-project",
    label: "New/Add Project",
    group: "Projects",
    icon: FolderPlus,
    run: () =>
      openAddProject({
        onAdded: (project, machineId) => navigateToProject(project.id, machineId),
      }),
  }
}

/** Build the palette command that dispatches the app-global project/path flow. */
export function createNewFileCommand(
  openNewFile: (request: NewFileRequest) => void,
  navigateToFile: (projectId: string, relPath: string) => void,
  initialProjectId?: string,
): PaletteCommand {
  return {
    id: "new-file",
    label: "New file",
    group: "Projects",
    icon: FilePlus2,
    run: () => {
      if (initialProjectId) {
        setPendingNewFile(initialProjectId)
        return
      }
      openNewFile({
        onCreated: ({ projectId, relPath }) => navigateToFile(projectId, relPath),
      })
    },
  }
}

/**
 * Builds the live global command palette list: param-less navigations, a couple of global view
 * toggles (theme, sidebar), the searchable Settings toggles (editor + project-view
 * preferences, flipped in place), and one entry per opened project (most-recently-opened
 * first, jumping to its project view). Project-scoped actions (open agent/terminal/…)
 * are deliberately excluded in v1 — they live in the project route's local state and
 * need a dispatch seam to be globally runnable.
 */
export function usePaletteCommands(): PaletteCommand[] {
  const t = useTranslate()
  const navigate = useNavigate()
  const openChatSearch = useGlobalChatSearch()
  const { location } = useRouterState()
  const { openAddProject } = useAddProjectController()
  const { openNewFile } = useNewFileController()
  const { resolvedMode, toggleTheme } = useTheme()
  const [collapsed, setCollapsed] = useSidebarCollapsed()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const projects = useQuery(trpc.projects.list.queryOptions()).data ?? []

  // DB-backed editor settings (read for dynamic labels, written via updateEditor —
  // mirroring the project route: mutate, then invalidate `settings.get`).
  const settingsQuery = useQuery(trpc.settings.get.queryOptions())
  const editor: EditorSettings = settingsQuery.data?.editor ?? DEFAULT_EDITOR_SETTINGS
  const updateEditor = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() }),
    }),
  )
  const patchEditor = (next: Partial<EditorSettings>) => updateEditor.mutateAsync(next)

  // Renderer-only (localStorage) preference toggles.
  const [experimentalV2, setExperimentalV2] = useExperimentalV2()
  const [showFilesPanel, setShowFilesPanel] = useShowFilesPanel()
  const [showCodeChanges, setShowCodeChanges] = useShowCodeChanges()

  const [shown] = useShownNavEntries()
  const navCommands: PaletteCommand[] = NAV_TARGETS.filter(
    (target) =>
      (target.id !== "lab" || shown.has("lab")) &&
      (target.id !== "slides" || (shown.has("slides") && !localServerOff())),
  ).map((target) => ({
    id: `nav-${target.id}`,
    label: target.label,
    group: "Navigate",
    icon: target.icon,
    run: () => {
      if (target.id === "settings") rememberSettingsReturnRoute(location)
      void (target.id === "editor"
        ? navigate({ to: "/quick-edit", search: { target: readActiveQuickTarget()?.id } })
        : navigate({ to: target.to }))
    },
  }))

  const notesCommands: PaletteCommand[] = [
    {
      id: "new-note",
      label: "New note",
      group: "Navigate",
      icon: NotebookPen,
      run: () =>
        void navigate({
          to: "/notes",
          search: notesActionSearch(location.pathname, location.search, "new"),
        }),
    },
    {
      id: "open-vault",
      label: "Open vault…",
      group: "Navigate",
      icon: NotebookPen,
      run: () =>
        void navigate({
          to: "/notes",
          search: notesActionSearch(location.pathname, location.search, "open-vault"),
        }),
    },
  ]

  const viewCommands: PaletteCommand[] = [
    {
      id: "toggle-theme",
      label: resolvedMode === "dark" ? "Switch to light theme" : "Switch to dark theme",
      group: "View",
      icon: resolvedMode === "dark" ? Sun : Moon,
      run: toggleTheme,
    },
    {
      id: "toggle-sidebar",
      label: collapsed ? "Expand sidebar" : "Collapse sidebar",
      group: "View",
      icon: PanelLeft,
      run: () => setCollapsed(!collapsed),
    },
  ]

  const dictationHistoryCommand: PaletteCommand = {
    id: "dictation-history",
    label: "Dictation history",
    group: "Dictation",
    icon: History,
    run: openDictationHistory,
  }

  const directSettingsCommands = useDirectSettingsCommands()
  const openIssueForm = useOpenIssueForm()
  const settingsCommands: PaletteCommand[] = [
    ...directSettingsCommands,
    ...settingsSectionCommands(t, (section) => {
      rememberSettingsReturnRoute(location)
      const returnTarget =
        location.pathname === "/settings"
          ? validateSettingsSearch(location.search).returnTarget
          : undefined
      return navigate({ to: "/settings", search: { section, returnTarget } })
    }),
    {
      id: "check-for-updates",
      label: "Check for updates",
      group: "Settings",
      icon: ScanSearch,
      run: requestUpdateCheck,
    },
    {
      id: "report-bug",
      label: ISSUE_ACTION_LABELS.bug,
      group: "Settings",
      icon: Bug,
      run: () => openIssueForm("bug"),
    },
    {
      id: "request-feature",
      label: ISSUE_ACTION_LABELS.feature,
      group: "Settings",
      icon: Bug,
      run: () => openIssueForm("feature"),
    },
    {
      id: "open-first-run-setup",
      label: "Run first-launch setup",
      group: "Settings",
      icon: ScanSearch,
      run: () => void navigate({ to: "/setup" }),
    },
    {
      id: "settings-editor-vim",
      label: editor.vim ? "Turn off Vim mode" : "Turn on Vim mode",
      group: "Settings",
      icon: Keyboard,
      run: () => patchEditor({ vim: !editor.vim }),
    },
    {
      id: "settings-editor-autosave",
      label: editor.autosave ? "Turn off editor autosave" : "Turn on editor autosave",
      group: "Settings",
      icon: Save,
      run: () => patchEditor({ autosave: !editor.autosave }),
    },
    {
      id: "settings-editor-format-on-save",
      label: editor.formatOnSave ? "Turn off format on save" : "Turn on format on save",
      group: "Settings",
      icon: WandSparkles,
      run: () => patchEditor({ formatOnSave: !editor.formatOnSave }),
    },
    {
      id: "settings-editor-checker",
      label:
        editor.typeChecker === "ty"
          ? "Switch type checker to pyrefly"
          : "Switch type checker to ty",
      group: "Settings",
      icon: ShieldCheck,
      run: () => patchEditor({ typeChecker: editor.typeChecker === "ty" ? "pyrefly" : "ty" }),
    },
    {
      id: "settings-show-files-panel",
      label: showFilesPanel ? "Hide Files panel" : "Show Files panel",
      group: "Settings",
      icon: Files,
      run: () => setShowFilesPanel(!showFilesPanel),
    },
    {
      id: "settings-show-code-changes",
      label: showCodeChanges ? 'Hide "Code diffs" panel' : 'Show "Code diffs" panel',
      group: "Settings",
      icon: FileDiff,
      run: () => setShowCodeChanges(!showCodeChanges),
    },
    {
      id: "settings-experimental-v2",
      label: experimentalV2
        ? "Disable experimental v2 features"
        : "Enable experimental v2 features",
      group: "Settings",
      icon: FlaskConical,
      run: () => setExperimentalV2(!experimentalV2),
    },
  ]

  const projectCommands: PaletteCommand[] = projects.map((project) => ({
    id: `project-${project.id}`,
    label: project.name,
    hint: project.repoPath,
    group: "Projects",
    icon: FolderGit2,
    run: () => void navigate({ to: "/projects/$projectId", params: { projectId: project.id } }),
  }))

  const addProjectCommand = createAddProjectCommand(openAddProject, (projectId, machineId) => {
    if (machineId === null) {
      void queryClient.invalidateQueries({ queryKey: trpc.projects.list.queryKey() })
    }
    void navigate(projectRoute(machineId, projectId))
  })
  const activeProjectId = location.pathname.match(/^\/projects\/([^/]+)/)?.[1]
  const newFileCommand = createNewFileCommand(
    openNewFile,
    (projectId, relPath) => {
      setPendingOpenFile(projectId, relPath)
      void navigate({ to: "/projects/$projectId", params: { projectId } })
    },
    activeProjectId,
  )
  const addTodoCommand: PaletteCommand = {
    id: "add-todo",
    label: "Add TODO",
    group: "Projects",
    icon: ListPlus,
    run: () => openQuickAddTodo(activeProjectId ?? ""),
  }

  return [
    ...navCommands,
    ...notesCommands,
    ...viewCommands,
    dictationHistoryCommand,
    ...settingsCommands,
    addProjectCommand,
    newFileCommand,
    addTodoCommand,
    ...(openChatSearch
      ? [
          {
            id: "search-chats",
            label: "Search chats",
            group: "Projects" as const,
            icon: ScanSearch,
            run: openChatSearch,
          },
        ]
      : []),
    ...projectCommands,
  ].map((command) =>
    command.id.startsWith("project-") ? command : { ...command, label: t(command.label) },
  )
}
