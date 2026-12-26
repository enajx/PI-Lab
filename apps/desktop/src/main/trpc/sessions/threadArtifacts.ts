import { open, realpath, stat } from "node:fs/promises"
import { agentSessions, projects } from "@pi-lab/local-db"
import { isPiAgent } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { artifactThreadSchema } from "../../../shared/threadArtifacts"
import { agyToolResults } from "../../chat/agyTranscript"
import { createClaudeTranscriptParser } from "../../chat/claudeTranscript"
import { createCodexTranscriptParser } from "../../chat/codexTranscript"
import { recentOpencodeEvents } from "../../chat/opencodeTranscript"
import { createPiTranscriptParser } from "../../chat/piTranscript"
import { type ThreadArtifact, threadArtifactWrites } from "../../chat/threadArtifacts"
import type { AppContext } from "../context"
import { requireWorkspace, resolveInsideDir } from "../files/files"
import { readPdfSnapshot } from "../pdf/pdf"
import { publicProcedure } from "../trpc"
import { workspaceWorkingDir } from "../workspaces/workspaces"
import { subagentRecords } from "./subagents"

type ArtifactThread = z.infer<typeof artifactThreadSchema>
const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024

function missing(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null
  throw error
}

/** Get complete lines near the end without loading a whole long conversation. */
async function recentTranscript(path: string): Promise<string[]> {
  const file = await open(path, "r").catch(missing)
  if (!file) return []
  try {
    const size = (await file.stat()).size
    const length = Math.min(size, MAX_TRANSCRIPT_BYTES)
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await file.read(buffer, 0, length, size - length)
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n")
    if (size > length) lines.shift()
    lines.pop()
    return lines
  } finally {
    await file.close()
  }
}

/** Resolve the root before using the selected child's transcript path or workspace. */
async function loadArtifacts(ctx: AppContext, input: ArtifactThread) {
  const session = ctx.db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.sessionId, input.sessionId))
    .get()
  const project = ctx.db.select().from(projects).where(eq(projects.id, input.projectId)).get()
  if (!session || session.projectId !== input.projectId || !project) return null
  const directory = session.workspaceId
    ? workspaceWorkingDir(ctx.db, requireWorkspace(ctx.db, session.workspaceId))
    : project.repoPath
  const pi = isPiAgent(session.agentId)
  if (!pi && !["claude-code", "codex", "gemini", "opencode"].includes(session.agentId)) return null
  let structured: ThreadArtifact[] = []
  if (!input.childId && ctx.structured?.has(session.sessionId)) {
    const { items } = ctx.structured.read(session.sessionId, null).page
    const events = items
      .slice(-250)
      .flatMap(({ events }) =>
        events.filter((event) => event.type === "tool-call" || event.type === "tool-result"),
      )
    structured = threadArtifactWrites(events, directory)
    if (pi || session.agentId === "claude-code" || session.agentId === "codex")
      return { directory, artifacts: structured }
  }

  const child = input.childId
    ? (await subagentRecords(ctx, input.projectId)).find(
        (candidate) => candidate.sessionId === session.sessionId && candidate.id === input.childId,
      )
    : null
  if (input.childId && !child) return null
  const conversationId = ctx.chat?.currentConversation(session.sessionId) ?? session.conversationId
  const path = input.childId
    ? child?.transcriptPath
    : conversationId && (await ctx.chat?.locate(session.sessionId, session.agentId, conversationId))
  if (!path) return { directory, artifacts: structured }
  if (session.agentId === "gemini" || session.agentId === "opencode") {
    const id = child?.conversationId ?? conversationId
    if (!id) return null
    const events =
      session.agentId === "opencode"
        ? recentOpencodeEvents(path, id)
        : agyToolResults(await recentTranscript(path))
    const native = threadArtifactWrites(events, directory)
    const artifacts = [
      ...new Map([...structured, ...native].map((item) => [item.relPath, item])).values(),
    ]
    return { directory, artifacts: artifacts.sort((a, b) => b.at - a.at) }
  }
  const parser = pi
    ? createPiTranscriptParser()
    : session.agentId === "codex"
      ? createCodexTranscriptParser()
      : createClaudeTranscriptParser({ includeSidechain: child !== null })
  const lines = await recentTranscript(path)
  return {
    directory,
    artifacts: threadArtifactWrites(
      lines.flatMap((line) => parser.parseLine(line)),
      directory,
    ),
  }
}

/** Reject linked entries whose real location is outside the session's working directory. */
async function checkedArtifactPath(
  directory: string,
  artifact: ThreadArtifact,
): Promise<string | null> {
  const base = await realpath(directory).catch(missing)
  if (!base) return null
  const target = resolveInsideDir(base, artifact.relPath)
  const resolved = await realpath(target).catch(missing)
  if (!resolved || resolved !== target) return null
  return (await stat(resolved).catch(missing))?.isFile() ? resolved : null
}

export const threadArtifacts = publicProcedure
  .input(artifactThreadSchema)
  .query(async ({ ctx, input }) => {
    const result = await loadArtifacts(ctx, input)
    if (!result) return []
    const artifacts: ThreadArtifact[] = []
    for (const artifact of result.artifacts) {
      if (await checkedArtifactPath(result.directory, artifact)) artifacts.push(artifact)
      if (artifacts.length === 30) break
    }
    return artifacts
  })

export const threadArtifactPreview = publicProcedure
  .input(
    artifactThreadSchema.extend({
      relPath: z.string().min(1),
      load: z.boolean(),
      dataset: z.string().nullable(),
    }),
  )
  .query(async ({ ctx, input }) => {
    const result = await loadArtifacts(ctx, input)
    const artifact = result?.artifacts.find((candidate) => candidate.relPath === input.relPath)
    const absPath = artifact && result && (await checkedArtifactPath(result.directory, artifact))
    if (!artifact || !absPath)
      throw new TRPCError({ code: "NOT_FOUND", message: "Thread artifact no longer available" })
    if (artifact.kind === "pdf") {
      return { artifact, preview: null, pdf: await readPdfSnapshot(absPath, false) }
    }
    const preview = await ctx.analysisPreview.preview({
      absPath,
      relPath: artifact.relPath,
      load: input.load,
      dataset: input.dataset,
    })
    return { artifact, preview, pdf: null }
  })
