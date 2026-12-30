/**
 * Browser-safe built-in editor preferences. This module deliberately has no
 * database or Node imports so the renderer can consume the canonical defaults
 * without pulling the local-db migration/runtime barrel into its bundle.
 */
import type { ImportedEditorTheme } from "./editorThemeImport"

export * from "./projectCardButtons"
export * from "./taskDisplay"

import type { ProjectCardButton } from "./projectCardButtons"
import type { TaskDisplayField, TaskSwimlanes } from "./taskDisplay"

export type {
  ImportedEditorTheme,
  ImportedEditorThemeColors,
  ImportedEditorTokenColor,
} from "./editorThemeImport"

export type LatexProvider = "auto" | "bundled" | "system"

export type PythonRunDestination = "central" | "below-editor"

/** The remembered answer to "where should the Overleaf clone go?"; see {@link EditorSettings}. */
export type OverleafCloneLocation = "ask" | "project" | "folder"

/**
 * File format of the research diary: Markdown (`diary.md`), Quarto Markdown
 * (`diary.qmd`), or MyST Markdown (`diary.md` with a MyST front matter).
 */
export type ResearchDiaryFormat = "md" | "qmd" | "myst"

/**
 * Format agents write analysis in: Markdown (`.md`), Quarto (`.qmd`), MyST
 * (`.md` with MyST front matter), HTML (`.html`), a marimo notebook (`.py`) or a
 * Jupyter notebook (`.ipynb`).
 */
export type AnalysisFormat = (typeof ANALYSIS_FORMATS)[number]

/** Every {@link AnalysisFormat}, in the order the Settings and Edit project choices list them. */
export const ANALYSIS_FORMATS = ["md", "qmd", "myst", "html", "marimo", "ipynb"] as const

/** Display names of the analysis formats. */
export const ANALYSIS_FORMAT_LABELS: Readonly<Record<AnalysisFormat, string>> = {
  md: "Markdown",
  qmd: "Quarto",
  myst: "MyST Markdown",
  html: "HTML",
  marimo: "marimo notebook",
  ipynb: "Jupyter notebook",
}

/** The four task priority levels PI Lab shows, most urgent first. */
export const TASK_PRIORITY_LEVELS = ["urgent", "high", "medium", "low"] as const

/** One of {@link TASK_PRIORITY_LEVELS}. */
export type TaskPriorityLevel = (typeof TASK_PRIORITY_LEVELS)[number]

/**
 * How `#priority/` values map to the four levels. A value is read as a level
 * when it equals, ignoring case, that level's written value or one of its read
 * values; a value matching no level is shown as plain text.
 */
export interface TaskPriorityFormat {
  /** The value PI Lab writes for each level. */
  write: Record<TaskPriorityLevel, string>
  /** Other values read as each level. */
  read: Record<TaskPriorityLevel, string[]>
}

/** Default {@link TaskPriorityFormat}: the level names, plus common P0 to P3 forms. */
export const DEFAULT_TASK_PRIORITY_FORMAT: TaskPriorityFormat = {
  write: { urgent: "urgent", high: "high", medium: "medium", low: "low" },
  read: {
    urgent: ["p0", "critical", "crit", "blocker", "highest"],
    high: ["p1"],
    medium: ["p2", "normal", "med"],
    low: ["p3", "lowest"],
  },
}

/** Where a chat view of an agent session shows what the agent asks. */
export type ChatPromptStyle = "cards" | "bar"

export interface EditorSettings {
  /** Save on debounce/blur instead of requiring an explicit ⌘S (default off). */
  autosave: boolean
  /** Enable the CodeMirror Vim keymap (default off). */
  vim: boolean
  /** Run Python type-checking and lint diagnostics in the editor (default off). */
  diagnosticsEnabled: boolean
  /** Which Python type checker the diagnostics run uses (default `ty`). */
  typeChecker: "ty" | "pyrefly"
  /** Run `ruff format` on ⌘S, then reload the buffer (default off). */
  formatOnSave: boolean
  /**
   * Stored id of the editor color theme. Kept a plain string so persistence
   * never couples to the renderer's theme registry.
   */
  editorTheme: string
  /** Parsed/copied custom themes; external source paths are never retained. */
  customEditorThemes: ImportedEditorTheme[]
  /** Default destination for Run Python; each run may override it. */
  pythonRunDestination: PythonRunDestination
  /**
   * Chat views of agent sessions: permission requests, questions and plans as
   * cards in the chat (default) or in a bar above the input box.
   */
  chatPromptStyle: ChatPromptStyle
  /** Five emoji shown first on an agent's message. */
  chatReactionShortcuts: string[]
  /** Offer the emoji reaction tool when a Chat session starts. */
  agentChatReactions: boolean
  /** Keep a local copy of terminal agent chats on the server. */
  saveAgentChats: boolean
  /** Apply the tool output limit when a new chat is first saved. */
  limitChatToolOutput: boolean
  /** Inactivity period for manual chat clean up on this server. */
  chatCleanupPeriod: "week" | "month" | "quarter" | "half-year" | "year"
  /** Allow new agents to search this server's saved chats. */
  agentChatSearchEnabled: boolean
  /** Which projects on this machine an agent may search. */
  agentChatSearchScope: "project" | "all"
  /** New chats use the provider protocol on agents that support it. */
  structuredChat: boolean
  /** LaTeX compiler used for every project; "auto" uses system LaTeX when found, else bundled Tectonic. */
  latexProvider: LatexProvider
  /**
   * Default LaTeX build output folder, relative to the root .tex file's folder
   * ("." means next to the .tex). A paper can override it (default `build`).
   */
  latexOutputDir: string
  /** Show entries whose name starts with "." in the file tree (default on). */
  showHiddenFiles: boolean
  /** Let shown HTML pages read hidden files such as `.env` (default off). */
  pagesReadHiddenFiles: boolean
  /** Ask before moving a file tree entry to the Trash (default on). */
  confirmFileDelete: boolean
  /** Ask before committing unsent paper edits when syncing with Overleaf (default on). */
  confirmOverleafCommit: boolean
  /**
   * Folder where papers added in the LaTeX Editor with no project go, one
   * folder per paper ("~" is the home folder; default `~/Papers`).
   */
  papersFolder: string
  /** Ask where to put such a paper, proposing a folder in {@link papersFolder} (default on). */
  askPapersFolder: boolean
  /**
   * Default notes folder of Notes mode: where new notes are saved unless the
   * user picks a project or another folder ("~" is the home folder; default `~/Notes`).
   */
  notesFolder: string
  /**
   * Folder, relative to the project, where files attached to a task in the TODO
   * view are copied (default `md/attachments`).
   */
  taskAttachmentsFolder: string
  /**
   * How resources added to a task in the TODO view are written: "list", an item
   * of a "Resources:" list of Markdown links in the task's details (default), or
   * "tag", a `#resource/<url-or-path>` tag on the task line. Both are read.
   */
  taskResourceStyle: TaskResourceStyle
  /** How `#priority/` values in TODO Markdown map to the four priority levels. */
  taskPriorityFormat: TaskPriorityFormat
  /** Ask before deleting a task that has sub-tasks, which are deleted with it (default on). */
  confirmSubtaskDelete: boolean
  /**
   * Where a clicked task opens its TODO view in Tasks: a tab in the right panel
   * ("panel", default) or a pop-up over the board ("popup").
   */
  taskViewMode: TaskViewMode
  /** Show the button that opens Tasks in a separate window (default off). */
  showTasksWindowButton: boolean
  /**
   * Who approves agent work on a task before it is done (Settings > Review,
   * default "user"). Unless it is "none", when an agent session started for a
   * task ends its turn as Done, the task gets `#status/review`. Rows saved with
   * the older boolean `reviewRequired` are read as "user" (true) or "none" (false).
   */
  reviewApprover: ReviewApprover
  /** The parts a review shows open; the others can be opened in the review. */
  reviewParts: ReviewParts
  /**
   * The agent that reviews when {@link reviewApprover} is "other-agent" (a
   * one-shot run); empty means the user's default agent (default empty).
   */
  reviewerAgentId: string
  /** How strict the spec check of a TODO item is (Settings > Tasks, default "normal"). */
  specCheckStrictness: SpecCheckStrictness
  /** The user's own lines added to the spec check's checklist (default none). */
  specCheckChecklist: string[]
  /** Check TODO items of every project automatically in the background (default off). */
  specCheckAuto: boolean
  /** Projects whose TODO items are checked automatically while {@link specCheckAuto} is off. */
  specCheckAutoProjects: string[]
  /**
   * Where Add Overleaf project clones a paper for an existing project: "ask"
   * each time (default), "project" for `<project>/paper`, or "folder" for
   * `<overleafCloneFolder>/<Overleaf project id>`.
   */
  overleafCloneLocation: OverleafCloneLocation
  /** The remembered folder for {@link overleafCloneLocation} "folder" ("~" is the home folder). */
  overleafCloneFolder: string
  /** Research diary file format; switching renames the diary when its panel next opens (default `md`). */
  researchDiaryFormat: ResearchDiaryFormat
  /** Default format agents write analysis in; a project can override it (default `md`). */
  analysisFormat: AnalysisFormat
  /** Ask agents in new sessions to use the experiment wrapper. */
  experimentWrapper: boolean
  /** Project-relative experiments index passed to the wrapper when a project has no override. */
  experimentRunsFile: string
  /** Project-relative results folder passed to the wrapper when a project has no override. */
  experimentResultsFolder: string
  /**
   * Folder name of the skill the Analysis view's Report button starts an agent
   * with, found in the project and user skills folders (default `experiment-report`).
   */
  reportSkill: string
  /** Folder name of the skill Plan research runs; empty until the user links one. */
  planResearchSkill: string
  /** Folder name of the skill Auto-research starts an agent with; empty until the user links one. */
  autoResearchSkill: string
  /**
   * Shown Projects Dashboard card buttons (Settings > Dashboard), saved in full
   * once the user changes them. Absent means never changed, so the current
   * default (`DEFAULT_PROJECT_CARD_BUTTONS`) applies, also to existing installs.
   */
  projectCardButtons?: ProjectCardButton[]
  /**
   * Fields shown on Tasks list rows and Kanban cards for every project
   * (Settings > Tasks), saved once changed. Absent means the current default
   * (`DEFAULT_TASK_DISPLAY_FIELDS`).
   */
  taskDisplayFields?: TaskDisplayField[]
  /** A project's own shown fields, set in the Tasks Display panel; it wins over the default. */
  taskDisplayFieldsByProject?: Record<string, TaskDisplayField[]>
  /** Swimlanes of the Tasks board by status with All projects; absent means `DEFAULT_TASK_SWIMLANES`. */
  taskSwimlanes?: TaskSwimlanes
  /** Split by state of the Tasks board by headings: each heading column in To do, In progress and Done parts; absent means off. */
  taskSplitByState?: boolean
}

/** How a task's resources are written in the TODO Markdown (see `taskResourceStyle`). */
export type TaskResourceStyle = "list" | "tag"

/** Where Tasks opens a clicked task's TODO view: the right panel or a pop-up. */
export type TaskViewMode = "panel" | "popup"

/**
 * Who approves agent work on a task: the user; nobody (the task does not wait
 * for review); "agent", the agent session that did the work, asked to check its
 * work against the item; or "other-agent", a one-shot reviewer run
 * ({@link EditorSettings.reviewerAgentId}). Planned later: a digital twin of the
 * user. Adding one means adding it here, to the Settings > Review choices and to
 * the review watch.
 */
export const REVIEW_APPROVERS = ["user", "none", "agent", "other-agent"] as const

/** One of {@link REVIEW_APPROVERS}. */
export type ReviewApprover = (typeof REVIEW_APPROVERS)[number]

/** How strict the spec check of a TODO item is. */
export const SPEC_CHECK_STRICTNESS = ["lenient", "normal", "strict"] as const

/** One of {@link SPEC_CHECK_STRICTNESS}. */
export type SpecCheckStrictness = (typeof SPEC_CHECK_STRICTNESS)[number]

/** Which parts of a review show open by default. */
export interface ReviewParts {
  /** The agent's last summary message. */
  summary: boolean
  /** The files changed, with the full diff. */
  code: boolean
  /** New or changed images, PDFs, HTML and reports. */
  artefacts: boolean
}

/** Spec defaults for {@link EditorSettings}. */
export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  autosave: false,
  vim: false,
  diagnosticsEnabled: false,
  typeChecker: "ty",
  formatOnSave: false,
  editorTheme: "default",
  customEditorThemes: [],
  pythonRunDestination: "central",
  chatPromptStyle: "cards",
  chatReactionShortcuts: ["👍", "👎", "❓", "🫣", "👀"],
  agentChatReactions: true,
  saveAgentChats: true,
  limitChatToolOutput: false,
  chatCleanupPeriod: "month",
  agentChatSearchEnabled: false,
  agentChatSearchScope: "project",
  structuredChat: false,
  latexProvider: "auto",
  latexOutputDir: "build",
  showHiddenFiles: true,
  pagesReadHiddenFiles: false,
  confirmFileDelete: true,
  confirmOverleafCommit: true,
  papersFolder: "~/Papers",
  askPapersFolder: true,
  notesFolder: "~/Notes",
  taskAttachmentsFolder: "md/attachments",
  taskResourceStyle: "list",
  taskPriorityFormat: DEFAULT_TASK_PRIORITY_FORMAT,
  taskViewMode: "panel",
  showTasksWindowButton: false,
  confirmSubtaskDelete: true,
  reviewApprover: "user",
  reviewParts: { summary: true, code: true, artefacts: true },
  reviewerAgentId: "",
  specCheckStrictness: "normal",
  specCheckChecklist: [],
  specCheckAuto: false,
  specCheckAutoProjects: [],
  overleafCloneLocation: "ask",
  overleafCloneFolder: "",
  researchDiaryFormat: "md",
  analysisFormat: "md",
  experimentWrapper: false,
  experimentRunsFile: "EXPERIMENTS.md",
  experimentResultsFolder: "results",
  reportSkill: "experiment-report",
  planResearchSkill: "",
  autoResearchSkill: "",
}
