import { realpathSync, statSync } from "node:fs"
import { isAbsolute, relative, sep } from "node:path"
import {
  agentSessions,
  getAgentSettingsOrDefaults,
  projects,
  type Workspace,
  workspaces,
} from "@pi-lab/local-db"
import { getAgent, isPiAgent } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import type Database from "better-sqlite3"
import { and, eq, ne } from "drizzle-orm"
import type {
  ChatSearchHit,
  ContinueSavedResult,
  PastSession,
  SavedChat,
  SessionHistory,
} from "../../../shared/clientApi"
import { claudeSessionRunning } from "../../agents/claudeSessionRunning"
import { withConversation } from "../../agents/conversations"
import { chatSupported } from "../../chat/chatService"
import { handoffExcerpt, handoffLimit } from "../../chat/handoffText"
import { opencodeSessionExists } from "../../chat/opencodeTranscript"
import {
  deleteStoredChat,
  type StoredChat,
  savedHistory,
  savedItems,
  searchStoredChats,
  storedChat,
  storedChats,
} from "../../chat/savedChats"
import type { AppContext } from "../context"
import { type StartChoices, startAgentSession, startChoices } from "../sessions/sessions"
import { workspaceWorkingDir } from "../workspaces"

/** A database failure never falls back to reading the agent's files in the saved view. */
export function store(ctx: AppContext): Database.Database {
  const db = ctx.chat?.database
  if (!db)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Saved chats are unavailable. Check Settings.",
    })
  return db
}

/** A project's chats become accessible again when the same folder is added back. */
export function lookup(
  ctx: AppContext,
  chatId: string,
): { db: Database.Database; chat: StoredChat; projectId: string; projectName: string } {
  const db = store(ctx)
  const chat = storedChat(db, chatId)
  // An empty path means no project matched the import. Removed projects keep their path.
  if (chat?.projectPath === "") return { db, chat, projectId: "", projectName: "No project" }
  const project =
    chat &&
    ctx.db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.repoPath, chat.projectPath))
      .get()
  if (!project || !chat)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "The saved chat or its project is no longer available.",
    })
  return { db, chat, projectId: project.id, projectName: project.name }
}

/** Pass only display fields to the client. */
export function summary(ctx: AppContext, chat: StoredChat, projectId: string): PastSession {
  const { chatId, agentId, title, lastActivity, savedSize } = chat
  const agentLabel = getAgent(agentId, ctx.agentCatalog)?.label ?? agentId
  return {
    chatId,
    projectId,
    agentId,
    agentLabel,
    ...(chat.sourceApp && { sourceApp: chat.sourceApp }),
    title: title || agentLabel,
    lastActivity,
    savedSize,
  }
}

/** No project is a list in All projects. It is never a launch location. */
export function unassigned(ctx: AppContext): PastSession[] {
  return storedChats(store(ctx), "").map((chat) => summary(ctx, chat, ""))
}

/** The client may choose a destination only when the original has no project. */
function destination(ctx: AppContext, current: string, choice: string | undefined) {
  if (current && (!choice || choice === current)) return current
  if (
    !current &&
    choice &&
    ctx.db.select({ id: projects.id }).from(projects).where(eq(projects.id, choice)).get()
  )
    return choice
  throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a project to continue this chat." })
}

/** Match the latest conversation, not everything a terminal ran before /clear. */
function activeSessions(ctx: AppContext, projectId: string | undefined) {
  const active = ctx.db
    .select({
      sessionId: agentSessions.sessionId,
      agentId: agentSessions.agentId,
      workspaceId: agentSessions.workspaceId,
      kind: workspaces.kind,
    })
    .from(agentSessions)
    .leftJoin(workspaces, eq(agentSessions.workspaceId, workspaces.id))
    .where(
      and(
        ne(agentSessions.state, "exited"),
        projectId ? eq(agentSessions.projectId, projectId) : undefined,
      ),
    )
    .all()
  const latest = store(ctx).prepare<
    [string],
    { id: string }
  >(`SELECT c.conversation_id AS id FROM chat_sessions s JOIN chats c ON c.id=s.chat_id
    WHERE s.session_id=? ORDER BY s.rowid DESC LIMIT 1`)
  return active.map((row) => ({
    ...row,
    conversationId: ctx.chat?.currentConversation(row.sessionId) ?? latest.get(row.sessionId)?.id,
  }))
}

/** Listing and reading never start a terminal or run an agent. */
export function pastSessions(ctx: AppContext, projectId: string): PastSession[] {
  const project = ctx.db
    .select({ path: projects.repoPath })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get()
  if (!project)
    throw new TRPCError({ code: "NOT_FOUND", message: "The project is no longer available." })
  const active = activeSessions(ctx, undefined)
  return storedChats(store(ctx), project.path)
    .filter(
      (chat) =>
        !active.some(
          (row) => row.agentId === chat.agentId && row.conversationId === chat.conversationId,
        ),
    )
    .map((chat) => summary(ctx, chat, projectId))
}

/** Match live sessions to their current conversation's saved copy. */
function activeChatCopies(ctx: AppContext, projectId: string | undefined) {
  const find = store(ctx).prepare<[string, string], { id: string }>(
    "SELECT id FROM chats WHERE agent_id=? AND conversation_id=?",
  )
  return activeSessions(ctx, projectId).flatMap((row) => {
    if (!row.conversationId) return []
    const chat = find.get(row.agentId, row.conversationId)
    return chat ? [{ sessionId: row.sessionId, chatId: chat.id }] : []
  })
}

/** Keep current conversations, including the caller’s own prompt, out of agent history. */
export function activeChats(ctx: AppContext): string[] {
  return activeChatCopies(ctx, undefined).map((row) => row.chatId)
}

/** Only live sessions whose current conversation has a saved copy. */
export function activeSavedSessions(ctx: AppContext, projectId: string): string[] {
  return activeChatCopies(ctx, projectId).map((row) => row.sessionId)
}

/** A removed project's chats stay private until its folder is added back to this server. */
export function search(
  ctx: AppContext,
  input: {
    query: string
    projectId?: string
    limit?: number
    offset?: number
    includeUnassigned?: boolean
  },
  excluded?: string[],
): ChatSearchHit[] {
  const rows = ctx.db
    .select({ id: projects.id, name: projects.name, path: projects.repoPath })
    .from(projects)
    .where(input.projectId ? eq(projects.id, input.projectId) : undefined)
    .all()
  const byPath = new Map(rows.map((row) => [row.path, row]))
  // Agent grants cover projects. Only the user's All projects view includes unattached imports.
  if (input.includeUnassigned && !input.projectId)
    byPath.set("", { id: "", name: "No project", path: "" })
  const hits = searchStoredChats(
    store(ctx),
    input.query,
    [...byPath.keys()],
    input.limit ?? 50,
    input.offset ?? 0,
    excluded,
  )
  return hits.map(({ projectPath, sourceApp, ...hit }) => {
    const project = byPath.get(projectPath)
    if (!project) throw new Error("A search result belongs to an unavailable project.")
    const agentLabel = getAgent(hit.agentId, ctx.agentCatalog)?.label ?? hit.agentId
    return {
      ...hit,
      ...(sourceApp && { sourceApp }),
      title: hit.title || agentLabel,
      projectId: project.id,
      projectName: project.name,
      agentLabel,
    }
  })
}

/** A continuation can point back to an import without a project. Never reveal removed projects. */
function links(ctx: AppContext, chat: StoredChat, projectId: string) {
  const db = store(ctx)
  const from = db
    .prepare<[string], { id: string | null }>("SELECT continued_from AS id FROM chats WHERE id=?")
    .get(chat.chatId)
  const to = db
    .prepare<[string], { id: string }>(
      "SELECT id FROM chats WHERE continued_from=? ORDER BY created_at,id",
    )
    .all(chat.chatId)
  const related = (id: string) => {
    const row = storedChat(db, id)
    if (!row) return null
    if (row.projectPath === chat.projectPath) return summary(ctx, row, projectId)
    if (!row.projectPath) return summary(ctx, row, "")
    const project = ctx.db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.repoPath, row.projectPath))
      .get()
    return project ? summary(ctx, row, project.id) : null
  }
  return {
    continuedFrom: from?.id ? related(from.id) : null,
    continuedTo: to.flatMap(({ id }) => related(id) ?? []),
  }
}

/** Read just the current chat and its links while the terminal or live chat is on screen. */
export function sessionHistory(ctx: AppContext, sessionId: string): SessionHistory | null {
  const service = ctx.chat
  const db = service?.database
  if (!db || !service) return null
  const latest = db
    .prepare<[string], { id: string }>(
      "SELECT chat_id AS id FROM chat_sessions WHERE session_id=? ORDER BY rowid DESC LIMIT 1",
    )
    .get(sessionId)
  if (!latest) return null
  const chat = storedChat(db, latest.id)
  const current = service.currentConversation(sessionId)
  if (!chat || (current && chat.conversationId !== current)) return null
  const project = ctx.db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.repoPath, chat.projectPath))
    .get()
  if (!project) return null
  return {
    chat: summary(ctx, chat, project.id),
    ...links(ctx, chat, project.id),
    usageLimit: service.usageLimit(sessionId),
  }
}

interface HandoffTarget {
  chatId: string
  agentId: string
  model?: string | null
}

/** A same-agent continuation must use that agent's own resume path. */
function target(ctx: AppContext, input: HandoffTarget) {
  const source = lookup(ctx, input.chatId)
  if (
    input.agentId === source.chat.agentId ||
    !chatSupported(input.agentId) ||
    !getAgent(input.agentId, ctx.agentCatalog)
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose a different agent that supports chat.",
    })
  const model =
    input.model ?? getAgentSettingsOrDefaults(ctx.db).launchDefaults[input.agentId]?.model ?? null
  return { ...source, model }
}

/** Build an editable excerpt without starting an agent or creating the private files. */
export function handoffPreview(ctx: AppContext, input: HandoffTarget) {
  const { db, model } = target(ctx, input)
  return handoffExcerpt(db, input.chatId, input.agentId, model)
}

/** Check the edited excerpt again at launch, using the actual destination model. */
export async function continueWith(
  ctx: AppContext,
  input: HandoffTarget &
    StartChoices & {
      origin?: "project" | "latex" | "analysis" | "tasks"
      destinationProjectId?: string
      text: string
      workspaceMode: "main" | "worktree"
    },
) {
  const { chat, projectId: current, model } = target(ctx, input)
  const { chatId, agentId, text, destinationProjectId, ...choices } = input
  const projectId = destination(ctx, current, destinationProjectId)
  if (!text.trim())
    throw new TRPCError({ code: "BAD_REQUEST", message: "Enter text for the new session." })
  if (Buffer.byteLength(text) > handoffLimit(agentId, model))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The text is too long for this model. Shorten it and try again.",
    })
  return startAgentSession(ctx, {
    ...choices,
    agentId,
    projectId,
    origin: input.origin ?? "project",
    handoff: { chatId, text, agentLabel: summary(ctx, chat, projectId).agentLabel },
  })
}

/** Start an independent conversation with the selected tab's saved context. */
export function forkSession(ctx: AppContext, input: { chatId: string; sessionId: string }) {
  const history = sessionHistory(ctx, input.sessionId)
  const session = ctx.db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.sessionId, input.sessionId))
    .get()
  if (!history || history.chat.chatId !== input.chatId || !session)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "The session's saved context is no longer available. Open the menu again.",
    })
  const { db, chat, projectId } = lookup(ctx, input.chatId)
  const { agentId } = chat
  const choices = startChoices.parse(session.launchChoices ?? {})
  const model =
    choices.model ?? getAgentSettingsOrDefaults(ctx.db).launchDefaults[agentId]?.model ?? null
  const { text } = handoffExcerpt(db, input.chatId, agentId, model)
  return startAgentSession(ctx, {
    ...choices,
    agentId,
    projectId,
    origin: session.origin,
    handoff: { chatId: input.chatId, text, agentLabel: history.chat.agentLabel },
  })
}

/** The same chat can open read-only while its session is already running. */
export function saved(ctx: AppContext, chatId: string): SavedChat {
  const { db, chat, projectId } = lookup(ctx, chatId)
  return {
    ...summary(ctx, chat, projectId),
    ...links(ctx, chat, projectId),
    items: savedItems(db, chatId),
    running: activeSessions(ctx, undefined).some(
      (row) => row.agentId === chat.agentId && row.conversationId === chat.conversationId,
    ),
  }
}

/** Check every daemon, including ones running an older version, before destructive actions or resume. */
export async function runningState(ctx: AppContext, chat: StoredChat) {
  const sessions = activeSessions(ctx, undefined)
  const linked = store(ctx)
    .prepare<[string], { id: string }>("SELECT session_id AS id FROM chat_sessions WHERE chat_id=?")
    .all(chat.chatId)
  // Try the current terminal before older links. One unreachable daemon
  // cannot rule out a known live session on another daemon.
  const ids = new Set<string>()
  const previous = new Set(linked.map((row) => row.id))
  for (const row of sessions) {
    if (row.agentId === chat.agentId && row.conversationId === chat.conversationId)
      ids.add(row.sessionId)
    else if (row.conversationId) previous.delete(row.sessionId)
  }
  for (const id of previous) ids.add(id)
  let uncertain = false
  for (const sessionId of ids) {
    const state = await ctx.sessionState(sessionId)
    if (state === "gone") continue
    const row =
      sessions.find((row) => row.sessionId === sessionId) ??
      ctx.db
        .select({
          sessionId: agentSessions.sessionId,
          workspaceId: agentSessions.workspaceId,
          kind: workspaces.kind,
        })
        .from(agentSessions)
        .leftJoin(workspaces, eq(agentSessions.workspaceId, workspaces.id))
        .where(eq(agentSessions.sessionId, sessionId))
        .get()
    if (state === "unknown" || !row?.workspaceId || !row.kind || row.kind === "paper") {
      uncertain = true
      continue
    }
    return {
      status: "live" as const,
      sessionId: row.sessionId,
      workspaceId: row.workspaceId,
      kind: row.kind,
      warning: null,
      shellKeyWarning: null,
    }
  }
  return uncertain ? ("unknown" as const) : null
}

/** An unreachable daemon prevents a manual delete or resume. Bulk clean up can skip this chat. */
export async function running(ctx: AppContext, chat: StoredChat) {
  const state = await runningState(ctx, chat)
  if (state === "unknown")
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "PI Lab could not verify whether this chat is running. Try again when the terminal reconnects.",
    })
  return state
}

/** Look up the agent's id for the lock. The operation checks the chat still exists after waiting. */
export function withChat<T>(
  ctx: AppContext,
  chatId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const { chat } = lookup(ctx, chatId)
  return withConversation(chat.agentId, chat.conversationId, operation)
}

/** Remove only the server's copy. Foreign keys delete its own items and links. */
export async function deleteSaved(ctx: AppContext, chatId: string): Promise<void> {
  const { db, chat } = lookup(ctx, chatId)
  if (
    (chat.agentId === "claude-code" && (await claudeSessionRunning(ctx, chat.conversationId))) ||
    (await running(ctx, chat))
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "End the running session before deleting this chat.",
    })
  deleteStoredChat(db, chat)
  ctx.chat?.historyChanged()
}

/** OpenCode stores all sessions in one database. The other agents have one file per conversation. */
async function canResume(ctx: AppContext, chat: StoredChat, projectId: string): Promise<boolean> {
  // Pi looks up --session-id in the current checkout. A different folder silently starts an empty chat.
  if (
    isPiAgent(chat.agentId) &&
    chat.workingDir !== chat.projectPath &&
    !originalWorkspace(ctx, chat, projectId).workingDir
  )
    return false
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(chat.conversationId)) return false
  const path =
    chat.agentId === "codex"
      ? chat.transcriptPath
      : await ctx.chat?.locate("", chat.agentId, chat.conversationId)
  if (!path) return false
  if (chat.agentId === "opencode") return opencodeSessionExists(path, chat.conversationId)
  const stat = statSync(path, { throwIfNoEntry: false })
  return Boolean(stat?.isFile() && stat.size > 0)
}

/** A transcript may name any folder. Only use an existing directory inside this project's checkout. */
function originalWorkspace(
  ctx: AppContext,
  chat: StoredChat,
  projectId: string,
): {
  workspace: Workspace | null
  workingDir?: string
} {
  const dir = chat.workingDir
  if (
    !chat.projectPath ||
    !dir ||
    !isAbsolute(dir) ||
    dir === chat.projectPath ||
    !statSync(dir, { throwIfNoEntry: false })?.isDirectory()
  )
    return { workspace: null }
  const workingDir = realpathSync(dir)
  const within = (root: string) => {
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return false
    const path = relative(realpathSync(root), workingDir)
    return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)
  }
  const worktrees = ctx.db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.projectId, projectId), eq(workspaces.kind, "worktree")))
    .all()
  const workspace = worktrees.find((row) => within(workspaceWorkingDir(ctx.db, row)))
  if (workspace) return { workspace, workingDir }
  return within(chat.projectPath) ? { workspace: null, workingDir } : { workspace: null }
}

/** Resolve again after confirmation in case the terminal or transcript changed. */
export async function continueSaved(
  ctx: AppContext,
  input: {
    chatId: string
    destinationProjectId?: string
    confirm?: boolean
    confirmedMode?: "resume" | "new"
  },
): Promise<ContinueSavedResult> {
  const { db, chat, projectId: original } = lookup(ctx, input.chatId)
  const projectId = destination(ctx, original, input.destinationProjectId)
  const current = await running(ctx, chat)
  if (current) return current
  const mode = (await canResume(ctx, chat, projectId)) ? "resume" : "new"
  if (!input.confirm || input.confirmedMode !== mode) return { status: "confirm", mode }
  if (
    mode === "resume" &&
    chat.agentId === "claude-code" &&
    (await claudeSessionRunning(ctx, chat.conversationId))
  ) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Claude Code is using this conversation outside PI Lab. Close the other session before continuing here.",
    })
  }
  const result = await startAgentSession(ctx, {
    projectId,
    agentId: chat.agentId,
    origin: "project",
    ...(mode === "resume"
      ? {
          resume: {
            conversationId: chat.conversationId,
            ...originalWorkspace(ctx, chat, projectId),
          },
        }
      : { history: savedHistory(db, chat.chatId) }),
  })
  if (!original) {
    const project = ctx.db
      .select({ path: projects.repoPath })
      .from(projects)
      .where(eq(projects.id, projectId))
      .get()
    if (project) {
      db.prepare(
        "UPDATE chats SET project_id=?,project_path=?,working_dir=? WHERE id=? AND project_path=''",
      ).run(projectId, project.path, project.path, chat.chatId)
      ctx.chat?.historyChanged()
    }
  }
  return { status: "started", ...result }
}
