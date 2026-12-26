import { existsSync, statSync } from "node:fs"
import { agentSessions, getAgentSettingsOrDefaults } from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import { and, eq, ne } from "drizzle-orm"
import { z } from "zod"
import { createAgyTranscriptParser } from "../../chat/agyTranscript"
import { createClaudeTranscriptParser } from "../../chat/claudeTranscript"
import { createCodexTranscriptParser } from "../../chat/codexTranscript"
import { asRecord, asString, jsonObject } from "../../chat/events"
import { recentOpencodeEvents } from "../../chat/opencodeTranscript"
import { TranscriptTail } from "../../chat/transcriptTail"
import type { AppContext } from "../context"
import { publicProcedure } from "../trpc"
import { subagentRecords } from "./subagents"

const scope = z.object({ projectId: z.string().min(1), sessionId: z.string().min(1) })

/** Bound polling cost even when a session has large tool outputs. */
function recentLines(path: string | null, bytes: number): string[] {
  if (!path || !existsSync(path)) return []
  const offset = Math.max(0, statSync(path).size - bytes)
  const tail = new TranscriptTail(path)
  tail.skipRecordedPrefix(offset)
  return tail.read().lines.slice(offset ? 1 : 0)
}

/** Prefer provider evidence to a requested launch alias. */
function reportedModel(lines: string[], child: boolean): string | null {
  for (const line of lines.reverse()) {
    const row = jsonObject(line)
    if (!row || (!child && row.isSidechain)) continue
    const model =
      row.type === "assistant"
        ? asRecord(row.message)?.model
        : row.type === "turn_context"
          ? asRecord(row.payload)?.model
          : row.type === "PLANNER_RESPONSE"
            ? row.model
            : null
    if (asString(model) && model !== "<synthetic>") return asString(model)
  }
  return null
}

const childScope = scope.extend({ childId: z.string().min(1) })

/** Resolve the project's spawn edge and ask its owner again for each send. */
async function childInput(ctx: AppContext, input: z.infer<typeof childScope>) {
  const { projectId, sessionId, childId } = input
  if (!ctx.structured?.has(sessionId)) return null
  const child = (await subagentRecords(ctx, projectId)).find(
    (row) => row.id === childId && row.sessionId === sessionId,
  )
  if (child?.agentId !== "codex") return null
  return ctx.structured.childInput(
    sessionId,
    child.root,
    child.conversationId,
    child.parentConversationId,
  )
}

export const threads = {
  canSendToChild: publicProcedure
    .input(childScope)
    .output(z.boolean())
    .query(async ({ ctx, input }) => Boolean(await childInput(ctx, input))),
  sendToChild: publicProcedure
    .input(childScope.extend({ text: z.string().trim().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const send = await childInput(ctx, input)
      if (!send)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Direct input unavailable for this thread",
        })
      await send(input.text)
    }),
  threadModel: publicProcedure
    .input(scope.extend({ childId: z.string().min(1).optional() }))
    .output(z.string().nullable())
    .query(async ({ ctx, input }) => {
      const { sessionId, projectId, childId } = input
      if (childId) {
        const child = (await subagentRecords(ctx, projectId)).find(
          (row) => row.id === childId && row.sessionId === sessionId,
        )
        if (!child) throw new TRPCError({ code: "NOT_FOUND", message: "Thread unavailable" })
        if (child.agentId === "opencode") return child.model ?? null
        return (
          reportedModel(recentLines(child.transcriptPath, 128 * 1024), true) ?? child.model ?? null
        )
      }
      const session = ctx.db
        .select()
        .from(agentSessions)
        .where(
          and(
            eq(agentSessions.sessionId, sessionId),
            eq(agentSessions.projectId, projectId),
            ne(agentSessions.state, "exited"),
          ),
        )
        .get()
      if (!session) return null
      if (ctx.structured?.has(sessionId))
        return ctx.structured.read(sessionId, null).controls.current.model ?? null
      const transcript = ctx.chat?.database
        ?.prepare<[string], { path: string | null; conversationId: string }>(
          "SELECT c.transcript_path AS path,c.conversation_id AS conversationId FROM chats c JOIN chat_sessions s ON s.chat_id=c.id WHERE s.session_id=? ORDER BY s.rowid DESC LIMIT 1",
        )
        .get(sessionId)
      const model =
        session.agentId !== "opencode" &&
        transcript &&
        ctx.chat?.currentConversation(sessionId) === transcript.conversationId
          ? reportedModel(recentLines(transcript.path, 128 * 1024), false)
          : null
      return (
        model ??
        session.launchChoices?.model ??
        getAgentSettingsOrDefaults(ctx.db).launchDefaults[session.agentId]?.model ??
        null
      )
    }),
  threadTranscript: publicProcedure
    .input(childScope)
    .output(
      z.array(z.object({ id: z.string(), type: z.enum(["user", "assistant"]), text: z.string() })),
    )
    .query(async ({ ctx, input }) => {
      const child = (await subagentRecords(ctx, input.projectId)).find(
        (row) => row.sessionId === input.sessionId && row.id === input.childId,
      )
      if (!child) throw new TRPCError({ code: "NOT_FOUND", message: "Thread unavailable" })
      if (child.agentId === "opencode" && child.transcriptPath) {
        return recentOpencodeEvents(child.transcriptPath, child.conversationId)
          .filter((event) => event.type === "assistant" || event.type === "user")
          .slice(-100)
      }
      const parser =
        child.agentId === "claude-code"
          ? createClaudeTranscriptParser()
          : child.agentId === "codex"
            ? createCodexTranscriptParser()
            : createAgyTranscriptParser()
      const messages = []
      for (const line of recentLines(child.transcriptPath, 512 * 1024)) {
        // Claude suppresses sidechains in the parent chat. Here the file is the sidechain itself.
        const row = child.agentId === "claude-code" ? jsonObject(line) : null
        for (const event of parser.parseLine(
          row?.isSidechain ? JSON.stringify({ ...row, isSidechain: false }) : line,
        )) {
          if (event.type === "user" || event.type === "assistant") messages.push(event)
        }
      }
      return messages.slice(-100)
    }),
}
