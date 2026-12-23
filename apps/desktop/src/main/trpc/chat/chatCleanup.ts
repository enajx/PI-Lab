import { basename } from "node:path"
import { setImmediate } from "node:timers/promises"
import { getSettingsOrDefaults, projects } from "@pi-lab/local-db"
import { getAgent } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import type Database from "better-sqlite3"
import { z } from "zod"
import {
  type ChatStorage,
  chatCleanupPeriodSchema,
  chatItemSchema,
  chatStorageSchema,
  type RemovedChat,
  removedChatSchema,
} from "../../../shared/clientApi"
import { activeClaudeSessions, claudeSessionRunning } from "../../agents/claudeSessionRunning"
import { withConversation } from "../../agents/conversations"
import { diskSize, pendingBytes, reclaimSpace } from "../../chat/chatSpace"
import { deleteStoredChat, savedItems, storedChat } from "../../chat/savedChats"
import type { AppContext } from "../context"
import { publicProcedure } from "../trpc"
import { chatOperations } from "./chatOperations"
import { activeChats, running, runningState, store } from "./pastSessions"

type Period = ChatStorage["period"]
const months = { month: 1, quarter: 3, "half-year": 6, year: 12 }
const offerThreshold = 500_000_000

/** Keep the same local time, clamping the day to the last day of a shorter month. */
function shiftMonths(time: number, count: number): number {
  const date = new Date(time)
  const day = date.getDate()
  date.setMonth(date.getMonth() + count, 1)
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  return date.setDate(Math.min(day, last))
}

/** Exactly the chosen age is still inside the period. */
function cutoff(period: Period): number {
  const now = Date.now()
  if (period !== "week") return shiftMonths(now, -months[period])
  const date = new Date(now)
  return date.setDate(date.getDate() - 7)
}

/** Archived projects still exist. A new project id at the same path restores normal access. */
function paths(ctx: AppContext): string {
  return JSON.stringify(
    ctx.db
      .select({ path: projects.repoPath })
      .from(projects)
      .all()
      .map((row) => row.path),
  )
}

const removed = "project_path <> '' AND project_path NOT IN (SELECT value FROM json_each(?))"
const inactive = "last_activity < ? AND id NOT IN (SELECT value FROM json_each(?))"

/** Count stored payload bytes separately from SQLite's actual disk use. Never read message bodies. */
function storage(ctx: AppContext, checked: string[] | null): ChatStorage {
  const db = store(ctx)
  const period = getSettingsOrDefaults(ctx.db).editor.chatCleanupPeriod
  const totals = db
    .prepare<[number, string, ...string[]], { eligibleBytes: number; eligibleCount: number }>(
      `SELECT coalesce(sum(saved_size),0) AS eligibleBytes,count(*) AS eligibleCount FROM chats WHERE ${inactive}
       ${checked ? "AND id IN (SELECT value FROM json_each(?))" : ""}`,
    )
    .get(
      cutoff(period),
      JSON.stringify(activeChats(ctx)),
      ...(checked ? [JSON.stringify(checked)] : []),
    )
  if (!totals) throw Error("Could not count saved chats.")
  const removedCount = db
    .prepare(`SELECT count(*) FROM chats WHERE ${removed}`)
    .pluck()
    .get(paths(ctx)) as number
  return {
    bytes: diskSize(db),
    ...totals,
    removedCount,
    reclaimPending:
      pendingBytes(db) > 0 || Number(db.pragma("freelist_count", { simple: true })) > 0,
    period,
  }
}

/** A chat may have resumed, gained messages or been deleted while a daemon was answering. */
async function stillInactive(ctx: AppContext, id: string, until: number) {
  const db = store(ctx)
  const chat = storedChat(db, id)
  if (!chat || chat.lastActivity >= until || (await runningState(ctx, chat))) return null
  const current = storedChat(db, id)
  return current && current.lastActivity < until && !activeChats(ctx).includes(id) ? current : null
}

interface Candidate {
  id: string
  agentId: string
  conversationId: string
  linked: number
}

/** Take a fixed list so another window cannot expand a clean up already in progress. */
function candidates(ctx: AppContext, until: number) {
  return store(ctx)
    .prepare<[number, string], Candidate>(
      `SELECT id,agent_id AS agentId,conversation_id AS conversationId,
        EXISTS(SELECT 1 FROM chat_sessions WHERE chat_id=chats.id) AS linked
        FROM chats WHERE ${inactive} ORDER BY last_activity`,
    )
    .all(until, JSON.stringify(activeChats(ctx)))
}

/** PI Lab already guards its own agents. Also protect live chats reported by the configured Claude CLI. */
async function outsideChats(ctx: AppContext, rows: Candidate[]): Promise<Set<string>> {
  const ids = new Set<string>()
  if (!rows.some((row) => row.agentId === "claude-code")) return ids
  const active = await activeClaudeSessions(ctx)
  if (active)
    for (const row of rows) {
      if (row.agentId === "claude-code" && active.has(row.conversationId)) ids.add(row.id)
    }
  return ids
}

/** A separate client can claim this month's offer while we check terminal sessions. */
function due(db: Database.Database): boolean {
  if (db.prepare("SELECT 1 FROM chat_meta WHERE key='cleanup-dismissed'").get()) return false
  const last = db
    .prepare("SELECT value FROM chat_meta WHERE key='cleanup-last-offer'")
    .pluck()
    .get()
  return !last || shiftMonths(Number(last), 1) <= Date.now()
}

/** A reminder never deletes. Claim it on this server before showing it in one window. */
async function offer(ctx: AppContext): Promise<ChatStorage | null> {
  const db = ctx.chat?.database
  if (!db || !due(db) || chatOperations.has(db)) return null
  const status = storage(ctx, null)
  if (status.eligibleBytes < offerThreshold) return null
  const until = cutoff(status.period)
  const rows = candidates(ctx, until)
  const external = await outsideChats(ctx, rows)
  const checked: string[] = []
  for (const [index, row] of rows.entries()) {
    if (index % 50 === 0) {
      await setImmediate()
      if (!due(db) || chatOperations.has(db)) return null
    }
    if (external.has(row.id)) continue
    if (!row.linked || (await stillInactive(ctx, row.id, until))) checked.push(row.id)
  }
  // The first chat may have changed while a later daemon answered. Recount only verified ids.
  const current = storage(ctx, checked)
  if (
    current.period !== status.period ||
    current.eligibleBytes < offerThreshold ||
    !due(db) ||
    chatOperations.has(db)
  )
    return null
  db.prepare("INSERT OR REPLACE INTO chat_meta VALUES ('cleanup-last-offer',?)").run(
    String(Date.now()),
  )
  return current
}

/** Only the explicit Clean up button reaches this path. Recheck every chat under its resume lock. */
async function cleanUp(ctx: AppContext, period: Period) {
  const db = store(ctx)
  if (chatOperations.get(db) === "copy")
    throw new TRPCError({
      code: "CONFLICT",
      message: "Wait for chat import to finish before cleaning up.",
    })
  if (chatOperations.has(db))
    throw new TRPCError({ code: "CONFLICT", message: "Chat clean up is already running." })
  if (getSettingsOrDefaults(ctx.db).editor.chatCleanupPeriod !== period) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "The clean up period changed. Check Settings and try again.",
    })
  }
  const before = diskSize(db)
  const until = cutoff(period)
  const rows = candidates(ctx, until)
  let deleted = 0
  chatOperations.set(db, "cleanUp")
  try {
    const external = await outsideChats(ctx, rows)
    for (const { id, agentId, conversationId } of rows) {
      if (external.has(id)) continue
      await withConversation(agentId, conversationId, async () => {
        const current = await stillInactive(ctx, id, until)
        if (!current) return
        deleteStoredChat(db, current)
        deleted++
      })
      await setImmediate()
    }
    await reclaimSpace(db)
    return {
      deleted,
      skipped: rows.length - deleted,
      freedBytes: Math.max(0, before - diskSize(db)),
    }
  } finally {
    chatOperations.delete(db)
    if (deleted) ctx.chat?.historyChanged()
  }
}

/** Only Settings lists these copies. No paths or removed project ids go to agent search. */
function removedChats(ctx: AppContext): RemovedChat[] {
  const rows = store(ctx)
    .prepare<
      [string],
      Omit<RemovedChat, "agentLabel" | "folder"> & { agentId: string; path: string }
    >(
      `SELECT id AS chatId,title,project_path AS path,agent_id AS agentId,last_activity AS lastActivity,
       saved_size AS savedSize FROM chats WHERE ${removed} ORDER BY last_activity DESC,id`,
    )
    .all(paths(ctx))
  return rows.map(({ path, agentId, ...row }) => {
    const agentLabel = getAgent(agentId, ctx.agentCatalog)?.label ?? agentId
    return { ...row, title: row.title || agentLabel, agentLabel, folder: basename(path) }
  })
}

/** Never use the removed-project view for a chat that has returned to Past sessions. */
function removedChat(ctx: AppContext, id: string) {
  const db = store(ctx)
  const chat = storedChat(db, id)
  if (!chat || !db.prepare(`SELECT 1 FROM chats WHERE id=? AND ${removed}`).get(id, paths(ctx)))
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This chat is no longer in a removed project.",
    })
  return chat
}

/** Confirm project membership again after waiting for the lock and for the terminal. */
function deleteRemoved(ctx: AppContext, id: string) {
  const chat = removedChat(ctx, id)
  return withConversation(chat.agentId, chat.conversationId, async () => {
    if (
      (chat.agentId === "claude-code" && (await claudeSessionRunning(ctx, chat.conversationId))) ||
      (await running(ctx, chat))
    )
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "End the running session before deleting this chat.",
      })
    deleteStoredChat(store(ctx), removedChat(ctx, id))
    ctx.chat?.historyChanged()
  })
}

const selection = z.object({ chatId: z.string().min(1) })
export const chatCleanup = {
  storage: publicProcedure.output(chatStorageSchema).query(({ ctx }) => storage(ctx, null)),
  cleanupOffer: publicProcedure
    .output(chatStorageSchema.nullable())
    .mutation(({ ctx }) => offer(ctx)),
  dismissCleanup: publicProcedure.mutation(({ ctx }) => {
    store(ctx).prepare("INSERT OR REPLACE INTO chat_meta VALUES ('cleanup-dismissed','1')").run()
  }),
  cleanUp: publicProcedure
    .input(z.object({ period: chatCleanupPeriodSchema }))
    .mutation(({ ctx, input }) => cleanUp(ctx, input.period)),
  removedChats: publicProcedure
    .output(z.array(removedChatSchema))
    .query(({ ctx }) => removedChats(ctx)),
  removedChat: publicProcedure
    .input(selection)
    .output(z.array(chatItemSchema))
    .query(({ ctx, input }) => {
      const chat = removedChat(ctx, input.chatId)
      return savedItems(store(ctx), chat.chatId)
    }),
  deleteRemoved: publicProcedure
    .input(selection)
    .mutation(({ ctx, input }) => deleteRemoved(ctx, input.chatId)),
}
