import { TRPCError } from "@trpc/server"
import { observable } from "@trpc/server/observable"
import { z } from "zod"
import {
  type ChatSendResult,
  type ChatView,
  chatSearchHitSchema,
  chatSendResultSchema,
  chatViewSchema,
  continueSavedResultSchema,
  graphSessionSchema,
  pastSessionSchema,
  type SessionHistory,
  savedChatSchema,
  sessionHistorySchema,
  startSessionResultSchema,
} from "../../../shared/clientApi"
import type { ChatService } from "../../chat/chatService"
import { commandSchema } from "../../chat/structured/commands"
import type { Update } from "../../chat/structured/service"
import type { AppContext } from "../context"
import { launches, launchIdSchema } from "../sessions/launchIds"
import { startChoices } from "../sessions/sessions"
import { switchChatMode } from "../sessions/switchChat"
import { publicProcedure, router } from "../trpc"
import { chatCleanup } from "./chatCleanup"
import { chatImport } from "./chatImport"
import { chatLinks } from "./chatLinks"
import { graphSessions } from "./graphSessions"
import {
  continueSaved,
  continueWith,
  deleteSaved,
  forkSession,
  handoffPreview,
  pastSessions,
  saved,
  search,
  sessionHistory,
  unassigned,
  withChat,
} from "./pastSessions"

/** How many chat message IDs the server keeps; older ones are forgotten first. */
const MESSAGE_ID_LIMIT = 500

/** Message ID → the send of that message (a resend after a lost reply sends nothing). */
const sentMessages = new Map<string, Promise<ChatSendResult>>()

function chatOf(ctx: AppContext): ChatService {
  if (!ctx.chat) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Chat views are not available." })
  }
  return ctx.chat
}

function structured(ctx: AppContext) {
  if (!ctx.structured)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Structured chat is not available on this server.",
    })
  return ctx.structured
}

const target = z.object({
  chatId: z.string().min(1),
  agentId: z.string().min(1),
  model: startChoices.shape.model,
})

/** Chat views of terminal agent sessions (see `chat/chatService.ts`). */
export const chatRouter = router({
  ...chatLinks,
  ...chatCleanup,
  ...chatImport,
  unassigned: publicProcedure
    .output(z.array(pastSessionSchema))
    .query(({ ctx }) => unassigned(ctx)),
  search: publicProcedure
    .input(
      z.object({
        query: z.string().max(512),
        projectId: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().nonnegative().optional(),
      }),
    )
    .output(z.array(chatSearchHitSchema))
    .query(({ ctx, input }) => search(ctx, { ...input, includeUnassigned: !input.projectId })),
  /** Names, tasks and branches of every live session, for the agent graph. */
  graphSessions: publicProcedure
    .input(z.object({ branches: z.boolean() }))
    .output(z.array(graphSessionSchema))
    .query(({ ctx, input }) => graphSessions(ctx, input.branches)),
  pastSessions: publicProcedure
    .input(z.object({ projectId: z.string().min(1) }))
    .output(z.array(pastSessionSchema))
    .query(({ ctx, input }) => pastSessions(ctx, input.projectId)),
  saved: publicProcedure
    .input(z.object({ chatId: z.string().min(1) }))
    .output(savedChatSchema)
    .query(({ ctx, input }) => saved(ctx, input.chatId)),
  deleteSaved: publicProcedure
    .input(z.object({ chatId: z.string().min(1) }))
    .mutation(({ ctx, input }) =>
      withChat(ctx, input.chatId, () => deleteSaved(ctx, input.chatId)),
    ),
  continueSaved: publicProcedure
    .input(
      z.object({
        chatId: z.string().min(1),
        destinationProjectId: z.string().min(1).optional(),
        confirm: z.boolean().optional(),
        confirmedMode: z.enum(["resume", "new"]).optional(),
        launchId: launchIdSchema.optional(),
      }),
    )
    .output(continueSavedResultSchema)
    .mutation(({ ctx, input }) =>
      launches.run(
        `chat.continueSaved:${input.chatId}`,
        input.confirm ? input.launchId : undefined,
        () => withChat(ctx, input.chatId, () => continueSaved(ctx, input)),
      ),
    ),

  handoffPreview: publicProcedure
    .input(target)
    .output(z.strictObject({ text: z.string(), truncated: z.boolean(), maxBytes: z.number() }))
    .query(({ ctx, input }) => handoffPreview(ctx, input)),
  continueWith: publicProcedure
    .input(
      target.extend({
        ...startChoices.shape,
        destinationProjectId: z.string().min(1).optional(),
        origin: z.enum(["project", "latex", "analysis", "tasks"]).optional(),
        workspaceMode: z.enum(["main", "worktree"]),
        text: z.string().min(1),
        launchId: launchIdSchema,
      }),
    )
    .output(startSessionResultSchema)
    .mutation(({ ctx, input }) =>
      launches.run(`chat.continueWith:${input.chatId}`, input.launchId, () =>
        withChat(ctx, input.chatId, () => continueWith(ctx, input)),
      ),
    ),
  forkSession: publicProcedure
    .input(
      z.object({
        chatId: z.string().min(1),
        sessionId: z.string().min(1),
        launchId: launchIdSchema,
      }),
    )
    .output(startSessionResultSchema)
    .mutation(({ ctx, input }) =>
      launches.run(`chat.forkSession:${input.sessionId}`, input.launchId, () =>
        withChat(ctx, input.chatId, () => forkSession(ctx, input)),
      ),
    ),
  sessionHistory: publicProcedure
    .input(z.object({ sessionId: z.string().min(1) }))
    .subscription(({ ctx, input }) =>
      observable<SessionHistory | null>((emit) => {
        let last: string | undefined
        const update = () => {
          const history = sessionHistorySchema
            .nullable()
            .parse(sessionHistory(ctx, input.sessionId))
          const next = JSON.stringify(history)
          if (next === last) return
          last = next
          emit.next(history)
        }
        update()
        return chatOf(ctx).onHistoryChange(update)
      }),
    ),

  switchMode: publicProcedure
    .input(z.object({ sessionId: z.string().min(1) }))
    .mutation(({ ctx, input }) => switchChatMode(ctx, input.sessionId)),
  structuredView: publicProcedure
    .input(
      z.object({ sessionId: z.string().min(1), cursor: z.number().int().nonnegative().nullable() }),
    )
    .subscription(({ ctx, input }) =>
      observable<Update>((emit) =>
        structured(ctx).subscribe(input.sessionId, input.cursor, (update) => emit.next(update)),
      ),
    ),
  structuredCommand: publicProcedure
    .input(z.object({ sessionId: z.string().min(1), command: commandSchema }))
    .mutation(({ ctx, input }) => structured(ctx).command(input.sessionId, input.command)),
  /** The session's chat view, sent again on every change. */
  view: publicProcedure
    .input(z.object({ sessionId: z.string().min(1) }))
    .subscription(({ ctx, input }) =>
      observable<ChatView>((emit) =>
        chatOf(ctx).subscribe(input.sessionId, (view) => emit.next(chatViewSchema.parse(view))),
      ),
    ),

  /**
   * Send a message typed in the chat into the agent's terminal (text, then
   * Enter). `draft`: nothing was sent, since the terminal holds text the user
   * typed there and did not send. Accepted once per `messageId`.
   */
  send: publicProcedure
    .input(
      z.object({
        sessionId: z.string().min(1),
        messageId: z.string().min(1).max(200),
        text: z.string().min(1),
      }),
    )
    .output(chatSendResultSchema)
    .mutation(async ({ ctx, input }): Promise<ChatSendResult> => {
      const existing = sentMessages.get(input.messageId)
      if (existing !== undefined) {
        const first = await existing
        return first.status === "sent" ? { status: "duplicate" } : first
      }
      const result = (async (): Promise<ChatSendResult> => {
        // The Enter after the message starts a turn, as Enter typed in the terminal does.
        const status = await chatOf(ctx).send(input.sessionId, input.text, () =>
          ctx.activityMonitor.userInput(input.sessionId, "\r"),
        )
        if (status === "sent") ctx.caffeine.markTerminalActivity()
        return { status }
      })()
      sentMessages.set(input.messageId, result)
      result.catch(() => {
        if (sentMessages.get(input.messageId) === result) sentMessages.delete(input.messageId)
      })
      while (sentMessages.size > MESSAGE_ID_LIMIT) {
        const oldest = sentMessages.keys().next().value
        if (oldest === undefined) break
        sentMessages.delete(oldest)
      }
      return result
    }),
})
