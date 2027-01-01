import { z } from "zod"
import { triggerSchema } from "./triggers"

/**
 * Wire schemas of the client API: what the PI Lab server sends to the desktop
 * app and the phone. Plain JSON only (times are epoch milliseconds). This
 * module imports only zod, so any client and any transport can reuse it.
 *
 * Objects the server builds are strict: a field the schema does not list is an
 * error, never dropped. JSON blobs stored in the database (project metadata,
 * gradient, agent config) use plain `z.object`: a key no app version reads
 * (left by an older version) is dropped from the reply instead of failing the
 * whole project list. Their typed fields are still checked.
 */

/** `{ ok: true }`, the result of a call that has nothing else to say. */
export const okSchema = z.strictObject({ ok: z.literal(true) })

/** The view an agent was started from. */
export const agentSessionOriginSchema = z.enum(["project", "latex", "analysis", "tasks", "routine"])

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export const notificationSoundSchema = z.enum(["chime", "pulse", "success", "alert", "silent"])

export const notificationEventTypeSchema = z.enum([
  "agentInput",
  "agentTurnCompletion",
  "terminalCompletion",
  "workflowStart",
  "workflowCompletion",
  "workflowFailure",
  "experiment",
])

/** What a click on a notification opens. */
export const notificationActivationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("experiment"), projectId: z.string().min(1) }),
  z.object({
    type: z.literal("agent"),
    projectId: z.string().min(1),
    workspaceId: z.string().min(1),
    sessionId: z.string().min(1),
    agentId: z.string().min(1),
    /** The view the agent was started from; a click opens that view. */
    origin: agentSessionOriginSchema,
    label: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("workflow"),
    workflowId: z.string().min(1),
    runId: z.string().min(1),
  }),
  z.object({
    type: z.literal("terminal"),
    projectId: z.string().min(1),
    workspaceId: z.string().min(1),
    sessionId: z.string().min(1),
    label: z.string().min(1),
  }),
])

export const notificationSoundEventSchema = z.object({ sound: notificationSoundSchema })

export const notificationDeliveryErrorSchema = z.object({ message: z.string().min(1) })

export const notificationRequestSchema = z.strictObject({
  eventType: notificationEventTypeSchema,
  title: z.string(),
  body: z.string(),
  target: notificationActivationSchema,
})

/** One notification the server sent; `at` is epoch ms. */
export const notificationEventSchema = z.strictObject({
  id: z.string(),
  at: z.number(),
  kind: z.enum(["info", "request"]),
  request: notificationRequestSchema,
  sound: notificationSoundSchema,
})

/**
 * A message on a client's notification stream. An alert with `banner: false`
 * is listed (a request can still be answered) but shows no banner or sound.
 */
export const notificationStreamMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("alert"),
    event: notificationEventSchema,
    banner: z.boolean(),
  }),
  z.strictObject({ type: z.literal("cleared"), id: z.string() }),
])

/**
 * One option of a terminal menu. `key` names it in `terminal.chooseOption`.
 * `cursor`: the agent's cursor is on it. `checked`: its tick in a multi-select
 * question (null when it has no tick box). `freeText`: choosing it takes
 * typed text ("Type something.").
 */
export const terminalMenuOptionSchema = z.strictObject({
  key: z.string(),
  label: z.string(),
  detail: z.string().nullable(),
  cursor: z.boolean(),
  checked: z.boolean().nullable(),
  freeText: z.boolean(),
})

/**
 * A menu an agent shows in its terminal (read by the server from the screen
 * text). `id` identifies the question and its options, not the cursor or the
 * ticks; `terminal.chooseOption` writes nothing when the menu on screen has
 * another id. `tabs`: the questions of a tabbed form (without its Submit
 * step), null for a menu with no tabs.
 */
export const terminalMenuSchema = z.strictObject({
  id: z.string(),
  question: z.string().nullable(),
  multiSelect: z.boolean(),
  options: z.array(terminalMenuOptionSchema),
  tabs: z.array(z.strictObject({ label: z.string(), answered: z.boolean() })).nullable(),
})

export type TerminalMenu = z.infer<typeof terminalMenuSchema>

/**
 * What the phone asks for on a menu: `choose` picks an option (in a
 * multi-select question it ticks or unticks it), `text` sends typed text to
 * a free-text option, `submit` confirms a multi-select question, `cancel`
 * presses Escape (at Claude Code's plan menu it keeps Claude planning).
 */
export const menuActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("choose"), option: z.string().min(1) }),
  z.strictObject({ kind: z.literal("text"), option: z.string().min(1), text: z.string() }),
  z.strictObject({ kind: z.literal("submit") }),
  z.strictObject({ kind: z.literal("cancel") }),
])

export type MenuAction = z.infer<typeof menuActionSchema>

/**
 * `terminal.chooseOption`'s result. `menu-changed`: the menu on screen is not
 * the one the phone saw, nothing was written. `finished`: the keys sent end
 * the menu (the agent moves on).
 */
export const chooseOptionResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("sent"), finished: z.boolean() }),
  z.strictObject({ status: z.literal("duplicate") }),
  z.strictObject({ status: z.literal("menu-changed") }),
])

export type ChooseOptionResult = z.infer<typeof chooseOptionResultSchema>

/**
 * A terminal's visible screen as plain text: one line per row, trailing
 * spaces and trailing empty lines removed; `cols` and `rows` are the PTY size.
 */
export const screenTextSchema = z.strictObject({
  text: z.string(),
  cols: z.number().int(),
  rows: z.number().int(),
  /** The menu the agent shows at the bottom of the screen, when the server can read it. */
  menu: terminalMenuSchema.optional(),
})

// ---------------------------------------------------------------------------
// Chat view of a terminal agent session
// ---------------------------------------------------------------------------

/**
 * One step of the agent's own work: a tool call (with a one-line summary of
 * its input and, once it is back, a short result) or a thinking block.
 */
export const chatWorkStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("tool"),
    id: z.string(),
    name: z.string(),
    summary: z.string(),
    /** The tool's result text, shortened; null while it runs. */
    result: z.string().nullable(),
    failed: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("thinking"), id: z.string(), text: z.string() }),
])

export type ChatWorkStep = z.infer<typeof chatWorkStepSchema>

/**
 * One item of a chat view, in order. `user`: a message the user sent.
 * `assistant`: a text reply, shown in full. `work`: the agent's steps between
 * two texts, shown as one collapsed line: `startedAt` to `endedAt`, of which
 * `workedMs` the agent worked (without the time it waited for the user's
 * answers). Times are epoch milliseconds.
 */
export const chatItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("compact"), id: z.string(), at: z.number(), text: z.string() }),
  z.strictObject({
    kind: z.literal("user"),
    id: z.string(),
    text: z.string(),
    at: z.number(),
    reactions: z.array(z.string()).optional(),
  }),
  z.strictObject({
    kind: z.literal("assistant"),
    reactions: z.array(z.string()).optional(),
    id: z.string(),
    text: z.string(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal("work"),
    id: z.string(),
    startedAt: z.number(),
    endedAt: z.number(),
    workedMs: z.number(),
    steps: z.array(chatWorkStepSchema),
  }),
])

export type ChatItem = z.infer<typeof chatItemSchema>

/** A saved chat in the project's past sessions list. */
export const pastSessionSchema = z.strictObject({
  chatId: z.string(),
  projectId: z.string(),
  sourceApp: z.string().optional(),
  title: z.string(),
  agentId: z.string(),
  agentLabel: z.string(),
  lastActivity: z.number(),
  savedSize: z.number(),
})
export type PastSession = z.infer<typeof pastSessionSchema>

/** What the agent graph shows about a live session besides its live state. */
export const graphSessionSchema = z.strictObject({
  sessionId: z.string(),
  /** The saved chat's title; null before the first saved message. */
  title: z.string().nullable(),
  taskRelPath: z.string().nullable(),
  taskId: z.string().nullable(),
  /** The branch checked out in the session's folder; null when not asked for or detached. */
  branch: z.string().nullable(),
})
export type GraphSession = z.infer<typeof graphSessionSchema>

/** The server keeps the file list. The client selects apps from that preview only. */
export const chatImportPreviewSchema = z.strictObject({
  token: z.string(),
  sources: z.array(
    z.strictObject({
      app: z.string(),
      count: z.number(),
      bytes: z.number(),
      headlessCount: z.number(),
      headlessBytes: z.number(),
    }),
  ),
  unreadable: z.number(),
})
export type ChatImportPreview = z.infer<typeof chatImportPreviewSchema>

export const chatImportResultSchema = z.strictObject({
  imported: z.number(),
  skipped: z.number(),
  unreadable: z.number(),
})
export type ChatImportResult = z.infer<typeof chatImportResultSchema>

/** Settings and the monthly clean up offer describe one server's copy. */
export const chatCleanupPeriodSchema = z.enum(["week", "month", "quarter", "half-year", "year"])
export const chatStorageSchema = z.strictObject({
  bytes: z.number(),
  eligibleBytes: z.number(),
  eligibleCount: z.number(),
  removedCount: z.number(),
  reclaimPending: z.boolean(),
  period: chatCleanupPeriodSchema,
})
export type ChatStorage = z.infer<typeof chatStorageSchema>

export const removedChatSchema = pastSessionSchema
  .omit({ projectId: true, agentId: true })
  .extend({ folder: z.string() })
export type RemovedChat = z.infer<typeof removedChatSchema>

/** A message or command in a saved chat. The item id also identifies a step inside a work group. */
export const chatSearchHitSchema = z.strictObject({
  chatId: z.string(),
  sourceApp: z.string().optional(),
  title: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  agentId: z.string(),
  agentLabel: z.string(),
  itemId: z.string(),
  at: z.number(),
  snippet: z.string(),
  kind: z.enum(["user", "assistant", "tool-call"]),
})
export type ChatSearchHit = z.infer<typeof chatSearchHitSchema>

/** A read-only chat has no terminal or prompt controls. */
export const savedChatSchema = pastSessionSchema.extend({
  items: z.array(chatItemSchema),
  running: z.boolean(),
  continuedFrom: pastSessionSchema.nullable().optional(),
  continuedTo: z.array(pastSessionSchema).optional(),
})
export type SavedChat = z.infer<typeof savedChatSchema>

/** Enough information for a live session to link its chats without reading the messages. */
export const sessionHistorySchema = z.strictObject({
  chat: pastSessionSchema,
  continuedFrom: pastSessionSchema.nullable(),
  continuedTo: z.array(pastSessionSchema),
  usageLimit: z.boolean(),
})
export type SessionHistory = z.infer<typeof sessionHistorySchema>

/**
 * What the agent asks the user, shown as a card or in the bar above the input
 * box. `permission`: a tool needs approval. `question`: a question with
 * choices. `plan`: a plan to approve. `menu` is the agent's menu as read from
 * its screen; answers go through `terminal.chooseOption` with its `id`.
 * `detail`: what the request is about (the command, the file, the plan text).
 */
export const chatPromptSchema = z.strictObject({
  kind: z.enum(["permission", "question", "plan"]),
  title: z.string(),
  detail: z.string().nullable(),
  menu: terminalMenuSchema,
})

export type ChatPrompt = z.infer<typeof chatPromptSchema>

/**
 * A chat view of one agent session. `supported`: the agent has a readable
 * transcript (false: the session can only be shown as a terminal).
 * `state`: starting (no sign of work yet), ready (at its prompt before a
 * first turn), working, waiting for the user,
 * done with its turn, or exited.
 */
export const chatViewSchema = z.strictObject({
  sessionId: z.string(),
  agentId: z.string(),
  supported: z.boolean(),
  state: z.enum(["starting", "ready", "working", "waiting", "done", "exited"]),
  items: z.array(chatItemSchema),
  prompt: chatPromptSchema.nullable(),
})

export type ChatView = z.infer<typeof chatViewSchema>

/**
 * `chat.send`'s result, nothing sent for: `draft`, the terminal has text the
 * user typed there and did not send; `prompt`, the agent shows a menu (its
 * keys would answer it); `not-sent`, the text reached the agent's input line
 * but Enter did not send it (the next send then counts it as a draft).
 */
export const chatSendResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("sent") }),
  z.strictObject({ status: z.literal("duplicate") }),
  z.strictObject({ status: z.literal("draft") }),
  z.strictObject({ status: z.literal("prompt") }),
  z.strictObject({ status: z.literal("not-sent") }),
])

export type ChatSendResult = z.infer<typeof chatSendResultSchema>

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

/**
 * Optional actions a server can support, listed in its hello. A client hides
 * an action whose capability the connected server does not list.
 * - `devices`: `server.devices.*` (device tokens and revoking them).
 * - `launch-ids`: agent starts accept a `launchId` and never run twice for one.
 * - `answer-request`: `server.answerRequest` (one answer per pending request).
 * - `machines`: the hello names the machine (id, host name, platform, arch).
 * - `screen-text`: `terminal.screenText` (a session's visible screen as plain text).
 * - `dictation-stream`: `dictation.stream.*` (PCM sent while the user speaks);
 *   `dictation.status` says if a model is ready.
 * - `agent-resume`: the server restarts agents that were running before a
 *   restart, and `sessions.restored` tells an agent tab what became of its
 *   session (a client then never starts an agent tab fresh by itself).
 * - `old-sessions`: `terminal.oldSessions` (sessions on an older PTY daemon,
 *   and where "Restart them" moved them) and `terminal.restartOldSessions`.
 * - `chat-view`: `chat.view`, `chat.send` (a chat view of a terminal agent session).
 * - `past-sessions`: list, read, continue and delete the server's saved chats.
 * - `agent-chat-search`: optional, per-launch tools for an agent to read saved chats.
 * - `chat-cleanup`: manage this machine’s stored chats in Settings.
 * - `chat-import`: preview and copy sessions started outside PI Lab on this server.
 * - `chat-import-agent`: preview only the selected agent’s files in setup.
 * - `project-zotero`: local attachment links, search and the project index.
 * - `zotero-collection-tree`: `science.library.listCollections` can list every collection at once.
 * - `chat-links`: open saved chats from the tasks and experiments they worked on.
 * - `chat-handoff`: continue a saved or running chat with a different agent.
 * - `chat-fork`: fork the current saved context into a new session with the same agent.
 * - `chat-search`: search saved messages and commands in this server's projects.
 * - `thread-connections`: find the task and workspace PR linked to a thread's session.
 * - `tab-requests`: `sessions.tabRequests` (sessions the `pilab` command started get a tab).
 * - `page-hidden-files`: shown HTML pages cannot read hidden files; `refusedFiles` lists tries.
 */
export const SERVER_CAPABILITIES = [
  "devices",
  "launch-ids",
  "answer-request",
  "machines",
  "screen-text",
  "dictation-stream",
  "agent-resume",
  "old-sessions",
  "chat-view",
  "past-sessions",
  "chat-search",
  "agent-chat-search",
  "chat-handoff",
  "chat-fork",
  "chat-links",
  "chat-cleanup",
  "chat-import",
  "chat-import-agent",
  "project-zotero",
  "project-zotero-viewer",
  "zotero-collection-tree",
  "structured-chat",
  "thread-connections",
  "page-hidden-files",
  "tab-requests",
] as const

/**
 * Sent only by a server installed by install.sh (the server bundle): it
 * updates itself, and a connecting app may update it over SSH.
 */
export const SERVER_UPDATE_CAPABILITY = "server-update"

export type ServerCapability =
  | (typeof SERVER_CAPABILITIES)[number]
  | typeof SERVER_UPDATE_CAPABILITY

/** "Update machines automatically" on one server; `selfUpdate` is false for a desktop app's server. */
export const serverUpdateSettingsSchema = z.strictObject({
  autoUpdate: z.boolean(),
  selfUpdate: z.boolean(),
})

/**
 * What the server tells a client when it connects. Capabilities stay plain
 * strings, so a list from a newer server still parses.
 */
export const serverHelloSchema = z.strictObject({
  protocol: z.number().int(),
  build: z.string(),
  version: z.string(),
  pid: z.number().int(),
  capabilities: z.array(z.string()),
  /** Stable id of the server's machine (`machine-id` in its data folder). */
  machineId: z.string(),
  hostname: z.string(),
  /** The home folder on the server's machine, to show its paths as `~/…`. Older servers send none. */
  homeDir: z.string(),
  /** Node's `process.platform` and `process.arch` on the server. */
  platform: z.string(),
  arch: z.string(),
  /**
   * The command that makes a Linux server start at boot and stay after logout,
   * while the machine does not allow that yet; null when nothing is missing.
   * Older servers send none.
   */
  startAtBootCommand: z.string().nullable(),
})

/** One device that may connect to the server; `local` is this machine's app. */
export const deviceSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  createdAt: z.number(),
  revokedAt: z.number().nullable(),
  local: z.boolean(),
})

/** A new device and its token, shown once. */
export const createdDeviceSchema = z.strictObject({ device: deviceSchema, token: z.string() })

/** The result of answering a pending request; only the first answer is accepted. */
export const answerRequestResultSchema = z.strictObject({
  status: z.enum(["accepted", "already-answered"]),
})

/** Work that quitting with "stop" would end. */
export const quitWorkSchema = z.strictObject({
  agents: z.number().int(),
  terminals: z.array(z.strictObject({ project: z.string(), command: z.string() })),
  notebooks: z.number().int(),
})

export const notebookCountSchema = z.number().int()

/**
 * PTY daemon code fingerprints. `running` is the daemon new sessions start on
 * (this build's), null when no daemon runs. `thisBuild` is the daemon code this
 * server's build starts. Older daemons that keep their sessions are in
 * {@link ptyDaemonsSchema}.
 */
export const ptyDaemonInfoSchema = z.strictObject({
  running: z.strictObject({ fingerprint: z.string().nullable() }).nullable(),
  thisBuild: z.string(),
})

/**
 * The running PTY daemons, this build's first. `current`: new sessions start
 * there. `draining`: a daemon of another build that keeps its sessions until
 * they end, then exits. `fingerprint` is null for a daemon built before
 * fingerprints; `sessions` counts sessions whose program still runs.
 */
export const ptyDaemonsSchema = z.array(
  z.strictObject({
    fingerprint: z.string().nullable(),
    protocol: z.number().int(),
    sessions: z.number().int(),
    state: z.enum(["current", "draining"]),
  }),
)

export const backgroundTraySnapshotSchema = z.strictObject({
  projects: z.array(
    z.strictObject({
      runningExperiments: z.number().int().positive().optional(),
      id: z.string(),
      name: z.string(),
      state: z.enum(["working", "waiting", "idle"]),
    }),
  ),
  updateVersion: z.string().nullable().optional(),
})

/** The project holding a file, or null when no project holds it. */
export const projectFileRouteSchema = z
  .strictObject({ projectId: z.string(), relPath: z.string() })
  .nullable()

/** Settings Electron main keeps a copy of. */
export const appSettingsSchema = z.strictObject({
  keepRunningAfterClose: z.boolean(),
  quitChoice: z.enum(["ask", "background"]),
  editorVim: z.boolean(),
})

/** The public update channel selected in settings. */
export const publicUpdateChannelSchema = z.enum(["stable", "beta"])

/** The data format of the server's database, for the desktop updater. */
export const dataCompatibilitySchema = z.strictObject({
  chatMigrations: z.array(z.strictObject({ hash: z.string(), createdAt: z.number() })).optional(),
  formatVersion: z.number().int(),
  migrations: z.array(z.strictObject({ hash: z.string(), createdAt: z.number() })),
})

/** Where the server keeps the key its secrets are encrypted with. */
export const secretProtectionSchema = z.enum(["file", "keychain"])

/** A credential row still encrypted by the old app's Electron safeStorage. */
export const legacyCredentialSchema = z.strictObject({
  table: z.enum(["agent", "service"]),
  key: z.string(),
  encryptedValue: z.string(),
})

export const legacyCredentialMoveSchema = z.strictObject({ moved: z.boolean() })

export const pythonRuntimeSchema = z.strictObject({
  source: z
    .enum(["dot-venv", "venv", "uv-project", "poetry", "virtual-env", "conda", "selected"])
    .nullable(),
  displayName: z.string(),
  interpreterPath: z.string().nullable(),
  version: z.string().optional(),
  environmentPath: z.string().optional(),
  runStrategy: z.strictObject({
    kind: z.enum(["environment", "uv-project", "python3", "python", "unavailable"]),
    command: z.string().nullable(),
    argsPrefix: z.array(z.string()),
  }),
})

export const quickPythonOptionsSchema = z.strictObject({
  runtime: pythonRuntimeSchema,
  options: z.array(
    z.strictObject({ path: z.string(), displayName: z.string(), interpreterPath: z.string() }),
  ),
})

export const quickPythonRunSchema = z.strictObject({
  sessionId: z.string(),
  runtime: pythonRuntimeSchema,
})

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

const tagColorSchema = z.enum([
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
])

const tableAggFunctionSchema = z.enum([
  "count",
  "nunique",
  "sum",
  "mean",
  "median",
  "min",
  "max",
  "std",
  "sem",
  "first",
  "last",
])

/** How Analysis shows one table file name (stored in project metadata). */
const tableSettingsSchema = z.object({
  view: z.enum(["table", "chart"]),
  spec: z
    .object({
      x: z.string(),
      y: z.array(z.string()),
      splitBy: z.string().nullable(),
      chartType: z.enum(["line", "scatter", "bar"]),
      aggregate: z.enum(["none", "mean", "median", "sum", "count"]),
      band: z.enum(["none", "minmax", "std", "ci95"]),
    })
    .nullable(),
  ops: z.object({
    filters: z.array(
      z.object({
        column: z.string(),
        op: z.enum(["eq", "ne", "lt", "le", "gt", "ge", "contains", "in", "blank", "notBlank"]),
        value: z.string(),
        values: z.array(z.string()),
      }),
    ),
    aggregation: z
      .discriminatedUnion("kind", [
        z.object({
          kind: z.literal("groupBy"),
          by: z.array(z.string()),
          values: z.array(z.object({ column: z.string(), fn: tableAggFunctionSchema })),
        }),
        z.object({
          kind: z.literal("pivot"),
          index: z.string(),
          columns: z.string(),
          values: z.string(),
          fn: tableAggFunctionSchema,
        }),
        z.object({ kind: z.literal("describe") }),
        z.object({ kind: z.literal("valueCounts"), columns: z.array(z.string()) }),
      ])
      .nullable(),
    sort: z.array(z.object({ column: z.string(), descending: z.boolean() })),
  }),
  display: z.object({
    hidden: z.array(z.string()),
    order: z.array(z.string()),
    decimals: z.number().nullable(),
    scientific: z.boolean(),
  }),
  chartColors: z.string().nullable().optional(),
})

/** A project badge chosen in Edit project. */
export const projectNavigationBadgeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("letter") }),
  z.object({
    kind: z.literal("icon"),
    icon: z.enum(["folder", "flask", "code", "book", "chart", "telescope"]),
    monochrome: z.boolean(),
  }),
  z.object({
    kind: z.literal("emoji"),
    emoji: z.string().min(1).max(32),
    monochrome: z.boolean(),
  }),
])

/** User-entered project metadata, stored as one JSON blob. */
export const projectMetadataSchema = z.object({
  navigationBadge: projectNavigationBadgeSchema.optional(),
  textTags: z.array(z.object({ label: z.string(), color: tagColorSchema })).optional(),
  collaborators: z.string().optional(),
  venue: z.string().optional(),
  deadline: z.string().optional(),
  emojiTags: z.array(z.string()).optional(),
  referenceLinks: z.array(z.object({ url: z.string(), label: z.string().optional() })).optional(),
  paper: z
    .object({
      dir: z.string(),
      remoteUrl: z.string().nullable(),
      lastSyncAt: z.number().nullable(),
      outputDir: z.string().optional(),
      mainDoc: z.string().optional(),
      syncEnabled: z.boolean().optional(),
    })
    .optional(),
  paperOnly: z.literal(true).optional(),
  paperAutoDetect: z.boolean().optional(),
  stage: z.enum(["planning", "experiments", "paperWriting", "submitted"]).optional(),
  resultsFolder: z.string().optional(),
  slidesFolder: z.string().optional(),
  analysisFormat: z.enum(["md", "qmd", "myst", "html", "marimo", "ipynb"]).optional(),
  tableSettings: z.record(z.string(), tableSettingsSchema).optional(),
})

/** A project row as the server returns it; times are epoch ms. */
export const projectSchema = z.strictObject({
  id: z.string(),
  repoPath: z.string(),
  name: z.string(),
  defaultBranch: z.string().nullable(),
  color: z.string().nullable(),
  /** The card image as a `data:` URL, or null. */
  thumbnail: z.string().nullable(),
  gradient: z.object({ seed: z.number(), palette: z.array(z.string()) }).nullable(),
  digitalRain: z.boolean(),
  metadata: projectMetadataSchema.nullable(),
  taskRelPath: z.string().nullable(),
  mainRelPath: z.string().nullable(),
  typeId: z.string(),
  agentConfig: z.object({ agentId: z.string().nullable().optional() }).nullable(),
  sortIndex: z.number(),
  sortOrder: z.number().nullable(),
  archivedAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  lastOpenedAt: z.number(),
})

/** One `projects.list` entry: the project without its image, and whether it has one. */
export const projectSummarySchema = projectSchema
  .omit({ thumbnail: true })
  .extend({ hasThumbnail: z.boolean() })

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/** Why a waiting agent waits (`WaitingReason` in main/activity/types.ts). */
const waitingReasonSchema = z.enum([
  "initial-prompt",
  "permission",
  "question",
  "turn-complete",
  "idle",
])

/** Live state of one agent, for project indicators and the title bar. */
export const liveAgentStatusSchema = z.strictObject({
  sessionId: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  origin: agentSessionOriginSchema,
  state: z.enum(["working", "waiting"]),
  /** Why a waiting agent waits; left out while it works. */
  waitingReason: waitingReasonSchema.optional(),
  lastActiveAt: z.number().optional(),
})

const projectAgentStatusSchema = z.enum(["working", "waiting", "done", "failed"])

/** One row of a project's "Project Agents" box; `lastActiveAt` is epoch ms. */
export const projectAgentRowSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("external"),
    pid: z.number().int().positive(),
    name: z.enum(["Claude Code", "Claude Desktop", "Codex"]),
    status: z.enum(["busy", "idle", "running"]),
  }),
  z.strictObject({
    kind: z.literal("agent"),
    sessionId: z.string(),
    agentId: z.string(),
    workspaceId: z.string().nullable(),
    origin: z.enum(["project", "latex", "analysis", "tasks", "routine"]),
    name: z.string(),
    status: projectAgentStatusSchema,
    /** Why a waiting agent waits; left out while it works. */
    waitingReason: waitingReasonSchema.optional(),
    lastActiveAt: z.number(),
  }),
  z.strictObject({
    kind: z.literal("background"),
    task: z.enum(["summary", "fetch-experiments", "plan-research", "latex-merge"]),
    status: projectAgentStatusSchema,
    lastActiveAt: z.number(),
  }),
])

/** The result of starting an agent. */
export const startSessionResultSchema = z.strictObject({
  sessionId: z.string(),
  workspaceId: z.string(),
  kind: z.enum(["branch", "worktree"]),
  /** Shown to the user after a start that worked with a limit; null when there is none. */
  warning: z.string().nullable(),
  /** Names (never values) of shell key variables removed on a Subscription start; null when none. */
  shellKeyWarning: z.array(z.string()).nullable(),
})
export type StartSessionResult = z.infer<typeof startSessionResultSchema>

/** A session started outside the window (the `pilab` command) that should get a project tab. */
export const tabRequestSchema = z.strictObject({
  projectId: z.string().min(1),
  sessionId: z.string().min(1),
  /** The agent it runs; null for a plain terminal. */
  agentId: z.string().min(1).nullable(),
  label: z.string().min(1),
  /** Where an agent works; null for a plain terminal. */
  wsKind: z.enum(["branch", "worktree"]).nullable(),
})
export type TabRequest = z.infer<typeof tabRequestSchema>

const workspaceKindSchema = z.enum(["branch", "worktree"]).nullable()

/** Continue asks before launching anything. A running chat opens directly. */
export const continueSavedResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("confirm"), mode: z.enum(["new", "resume"]) }),
  startSessionResultSchema.extend({ status: z.enum(["live", "started"]) }),
])
export type ContinueSavedResult = z.infer<typeof continueSavedResultSchema>

/**
 * `sessions.restored`: what became of an agent tab's session after a restart.
 * - `running`: its process (or another of its conversation) still runs; attach;
 * - `resumed`: the server resumed the conversation at start; attach to `sessionId`;
 * - `fresh`: the server started the agent fresh at start (no saved
 *   conversation, or no known id); attach to `sessionId`;
 * - `failed`: the restart failed; `reason` is the agent's output or the error;
 * - `pending`: it will be restarted (the server has not reconnected to the
 *   daemons yet, or a daemon does not answer): ask again;
 * - `none`: the agent was not running before the restart (closed, exited, the
 *   user's Quit): the tab is not started again.
 */
export const restoredSessionSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("running"), sessionId: z.string() }),
  z.strictObject({
    outcome: z.literal("resumed"),
    sessionId: z.string(),
    kind: workspaceKindSchema,
  }),
  z.strictObject({ outcome: z.literal("fresh"), sessionId: z.string(), kind: workspaceKindSchema }),
  z.strictObject({ outcome: z.literal("failed"), reason: z.string() }),
  z.strictObject({ outcome: z.literal("pending") }),
  z.strictObject({ outcome: z.literal("none") }),
])

/** A session that "Restart them" replaced; `outcome` is set for an agent (resumed or fresh). */
const movedSessionSchema = z.strictObject({
  from: z.string(),
  to: z.string(),
  outcome: z.enum(["resumed", "fresh"]).nullable(),
})

/**
 * `terminal.oldSessions`: the sessions whose program runs on an older (draining)
 * PTY daemon, split into `restartable` (agents and plain shells, which "Restart
 * them" moves) and `staying` (runs such as Python scripts, and workflow agents,
 * which finish on the older version), and every move "Restart them" saved, so a
 * tab showing an old session attaches to the new one.
 */
export const oldSessionsSchema = z.strictObject({
  restartable: z.array(z.string()),
  staying: z.array(z.string()),
  moved: z.array(movedSessionSchema),
})

/** `terminal.restartOldSessions`: what moved, and the agents that could not be started again. */
export const restartOldSessionsSchema = z.strictObject({
  moved: z.array(movedSessionSchema),
  failed: z.array(z.strictObject({ sessionId: z.string(), reason: z.string() })),
})

// ---------------------------------------------------------------------------
// Automations
// ---------------------------------------------------------------------------

const executionModeSchema = z.enum(["interactive", "noninteractive"])

/** One automation in the list; times are epoch ms. */
export const automationListItemSchema = z.strictObject({
  trigger: triggerSchema.nullable().optional(),
  id: z.string(),
  name: z.string(),
  agentId: z.string(),
  executionMode: executionModeSchema,
  projectId: z.string(),
  recurrenceRule: z.string(),
  scheduleSummary: z.string(),
  timezone: z.string(),
  enabled: z.boolean(),
  nextRunAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
})

export const automationDetailSchema = automationListItemSchema.extend({
  prompt: z.string(),
  startAt: z.number(),
})

/** One firing of an automation; times are epoch ms. */
export const automationRunSchema = z.strictObject({
  projectId: z.string().nullable(),
  id: z.string(),
  automationId: z.string(),
  scheduledFor: z.number(),
  state: z.enum(["pending", "launched", "running", "completed", "failed"]),
  workspaceId: z.string().nullable(),
  sessionId: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.number(),
  launchedAt: z.number().nullable(),
  completedAt: z.number().nullable(),
})

export const automationPromptVersionSchema = z.strictObject({
  id: z.string(),
  automationId: z.string(),
  prompt: z.string(),
  origin: z.enum(["edit", "revert"]),
  createdAt: z.number(),
})

export const automationRunNowSchema = z.strictObject({ runId: z.string().nullable() })

/** A schedule preview; `upcoming` holds epoch ms. */
export const schedulePreviewSchema = z.strictObject({
  valid: z.boolean(),
  summary: z.string(),
  upcoming: z.array(z.number()),
})

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/** A file's fingerprint (`mtimeMs` is epoch ms); `exists: false` has zero fields. */
export const fileStatSchema = z.strictObject({
  exists: z.boolean(),
  mtimeMs: z.number(),
  size: z.number().int(),
})

/**
 * `files.write`: `saved` with the written fingerprint, or `conflict` when the
 * file on disk is no longer the version the client opened (nothing written).
 */
export const fileWriteResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("saved"),
    bytes: z.number().int(),
    baseline: fileStatSchema,
    matchesWrittenContent: z.boolean(),
  }),
  z.strictObject({ status: z.literal("conflict"), baseline: fileStatSchema }),
])
