import { TRPCError } from "@trpc/server"
import { observable } from "@trpc/server/observable"
import { z } from "zod"
import {
  type ChatSendResult,
  type ChatView,
  chatSendResultSchema,
  chatViewSchema,
} from "../../../shared/clientApi"
import type { ChatService } from "../../chat/chatService"
import type { AppContext } from "../context"
import { publicProcedure, router } from "../trpc"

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

/** Chat views of terminal agent sessions (see `chat/chatService.ts`). */
export const chatRouter = router({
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
        const status = await chatOf(ctx).send(input.sessionId, input.text)
        if (status === "draft") return { status }
        // The Enter after the message starts a turn, as Enter typed in the terminal does.
        ctx.activityMonitor.userInput(input.sessionId, "\r")
        ctx.caffeine.markTerminalActivity()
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
