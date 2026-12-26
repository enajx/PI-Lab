import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import { Worker } from "node:worker_threads"
import {
  agentSessions,
  getAgentSettingsOrDefaults,
  getSettingsOrDefaults,
  projects,
  workspaces,
} from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import type Database from "better-sqlite3"
import { eq } from "drizzle-orm"
import { z } from "zod"
import {
  type ChatImportResult,
  chatImportPreviewSchema,
  chatImportResultSchema,
} from "../../../shared/clientApi"
import type { ChatImportJob, ImportCandidate, ImportSelection } from "../../chat/chatImport"
import { opencodeDatabasePath } from "../../chat/opencodeTranscript"
import type { AppContext } from "../context"
import { publicProcedure } from "../trpc"
import { workspaceWorkingDir } from "../workspaces"
import { chatOperations } from "./chatOperations"
import { store } from "./pastSessions"

const previews = new WeakMap<
  Database.Database,
  { token: string; files: ImportSelection["files"] }
>()
const active = new WeakSet<Database.Database>()

/** A request can select apps. File paths and session identifiers never come from the client. */
async function run(
  db: Database.Database,
  job: ChatImportJob,
): Promise<ChatImportResult | ImportSelection> {
  if (active.has(db))
    throw new TRPCError({ code: "CONFLICT", message: "A chat import is already in progress." })
  if (job.op === "copy") {
    if (chatOperations.get(db) === "cleanUp")
      throw new TRPCError({
        code: "CONFLICT",
        message: "Wait for chat clean up to finish before importing.",
      })
    chatOperations.set(db, "copy")
    previews.delete(db)
  }
  active.add(db)
  try {
    return await new Promise<ChatImportResult | ImportSelection>((resolve, reject) => {
      const worker = new Worker(join(__dirname, "chatImportWorker.js"), { workerData: job })
      const failed = () =>
        reject(
          new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Chat import stopped. Check the available disk space and try scanning again.",
          }),
        )
      worker.once("message", resolve)
      worker.once("error", failed)
      worker.once("exit", failed)
      worker.unref()
    })
  } finally {
    active.delete(db)
    if (job.op === "copy") chatOperations.delete(db)
  }
}

/** Exclude PI Lab terminals even if no copy has been recorded yet. */
function sessions(ctx: AppContext) {
  const rows = ctx.db
    .select({
      sessionId: agentSessions.sessionId,
      agentId: agentSessions.agentId,
      conversationId: agentSessions.conversationId,
      state: agentSessions.state,
    })
    .from(agentSessions)
    .all()
  return rows.flatMap(({ agentId, sessionId, conversationId, state }) => {
    const current = state === "exited" ? null : ctx.chat?.currentConversation(sessionId)
    return [conversationId, current].flatMap((id) => (id ? [{ agentId, conversationId: id }] : []))
  })
}

/** Use the same executable and login environment as a live session. */
async function scan(ctx: AppContext, agentId: ImportCandidate["agentId"] | undefined) {
  const include = (id: ImportCandidate["agentId"]) => !agentId || agentId === id
  const db = store(ctx)
  const environment = await ctx.getAgentLaunchEnvironment()
  const home = environment.HOME || homedir()
  let opencode = include("opencode") ? environment.OPENCODE_DB || null : null
  let unavailable = 0
  if (include("opencode") && !opencode) {
    const command =
      getAgentSettingsOrDefaults(ctx.db).executableOverrides.opencode?.trim() || "opencode"
    const bin = await ctx.resolveAgentExecutable(command)
    if (bin)
      opencode = await opencodeDatabasePath(bin, environment).catch(() => {
        unavailable++
        return null
      })
  }
  const result = await run(db, {
    op: "preview",
    database: db.name,
    sessions: sessions(ctx),
    homes: {
      claude: include("claude-code")
        ? environment.CLAUDE_CONFIG_DIR || join(home, ".claude")
        : null,
      codex: include("codex") ? environment.CODEX_HOME || join(home, ".codex") : null,
      agy: include("gemini") ? environment.GEMINI_HOME || join(home, ".gemini") : null,
      opencode,
    },
  })
  if (!("files" in result)) throw new Error("No chat preview returned.")
  const token = randomUUID()
  previews.set(db, { token, files: result.files })
  return { token, sources: result.sources, unreadable: result.unreadable + unavailable }
}

export const chatImport = {
  previewImport: publicProcedure
    .input(z.enum(["claude-code", "codex", "gemini", "opencode"]).optional())
    .output(chatImportPreviewSchema)
    .mutation(({ ctx, input }) => scan(ctx, input)),
  importChats: publicProcedure
    .input(
      z.strictObject({
        token: z.string(),
        apps: z.array(z.string()).min(1),
        includeHeadless: z.boolean(),
      }),
    )
    .output(chatImportResultSchema)
    .mutation(async ({ ctx, input }) => {
      const db = store(ctx)
      const preview = previews.get(db)
      if (!preview || preview.token !== input.token)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This preview expired. Scan for chats again.",
        })
      const files = preview.files.filter(
        (file) => input.apps.includes(file.app) && (input.includeHeadless || !file.headless),
      )
      const roots = ctx.db
        .select({ projectId: projects.id, projectPath: projects.repoPath, root: projects.repoPath })
        .from(projects)
        .all()
      // A project can be one subfolder of a larger repository. Only include that subfolder
      // in each checkout. A missing workspace must never grant access to the whole checkout.
      const checkouts = ctx.db
        .select({ workspace: workspaces, projectPath: projects.repoPath })
        .from(workspaces)
        .innerJoin(projects, eq(projects.id, workspaces.projectId))
        .where(eq(workspaces.kind, "worktree"))
        .all()
      for (const { workspace, projectPath } of checkouts) {
        try {
          const root = workspaceWorkingDir(ctx.db, workspace)
          roots.push({ projectId: workspace.projectId, projectPath, root })
        } catch (error) {
          if (!(error instanceof TRPCError)) throw error
        }
      }
      const result = await run(db, {
        op: "copy",
        database: db.name,
        sessions: sessions(ctx),
        roots,
        files,
        limitToolOutput: getSettingsOrDefaults(ctx.db).editor.limitChatToolOutput,
      })
      if ("files" in result) throw new Error("No chat import result returned.")
      ctx.chat?.historyChanged()
      return result
    }),
}
