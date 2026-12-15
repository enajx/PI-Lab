import { agentSessions, type PiLabDatabase } from "@pi-lab/local-db"
import { desc, eq, isNotNull, sql } from "drizzle-orm"
import { z } from "zod"
import { runGit } from "../../git"

/** The TODO item an agent session is started for: its TODO file and its `#id/`. */
export const sessionTaskSchema = z.object({
  /** The TODO file, relative to the project's main checkout. */
  relPath: z.string().min(1),
  id: z.string().min(1),
})

export type SessionTask = z.infer<typeof sessionTaskSchema>

/** The latest agent session of one TODO item. */
export const taskSessionSchema = z.strictObject({
  sessionId: z.string(),
  projectId: z.string(),
  workspaceId: z.string().nullable(),
  agentId: z.string(),
  taskRelPath: z.string(),
  taskId: z.string(),
  /** HEAD of the session's checkout when it started, or null (no Git, or no commit yet). */
  baseCommit: z.string().nullable(),
  /** Whether the agent still runs. */
  live: z.boolean(),
  state: z.enum(["working", "waiting", "exited"]),
  /** Why a waiting agent waits; null otherwise. */
  waitingReason: z
    .enum(["initial-prompt", "permission", "question", "turn-complete", "idle"])
    .nullable(),
  createdAt: z.number(),
})

export type TaskSession = z.infer<typeof taskSessionSchema>

/**
 * The commit a task session's review diff starts from: HEAD of `dir`, or null
 * when `dir` is not a Git checkout or has no commit yet.
 */
export async function taskBaseCommit(dir: string, gitAvailable: boolean): Promise<string | null> {
  if (!gitAvailable) return null
  const { stdout } = await runGit(dir, ["rev-parse", "--verify", "--quiet", "HEAD"], {
    allowFailure: true,
  })
  return stdout.trim() || null
}

/** Record the TODO item a just-started session works on (after `track` wrote its row). */
export function recordSessionTask(
  db: PiLabDatabase,
  sessionId: string,
  task: SessionTask,
  baseCommit: string | null,
): void {
  db.update(agentSessions)
    .set({ taskRelPath: task.relPath, taskId: task.id, taskBaseCommit: baseCommit })
    .where(eq(agentSessions.sessionId, sessionId))
    .run()
}

/** The newest session of each TODO item that had an agent session, in every project. */
export function listTaskSessions(db: PiLabDatabase): TaskSession[] {
  const rows = db
    .select()
    .from(agentSessions)
    .where(isNotNull(agentSessions.taskId))
    // Same millisecond: the row inserted last is the newer one.
    .orderBy(desc(agentSessions.createdAt), sql`rowid desc`)
    .all()
  const seen = new Set<string>()
  const latest: TaskSession[] = []
  for (const row of rows) {
    if (row.taskId === null || row.taskRelPath === null) continue
    const key = JSON.stringify([row.projectId, row.taskRelPath, row.taskId])
    if (seen.has(key)) continue
    seen.add(key)
    latest.push({
      sessionId: row.sessionId,
      projectId: row.projectId,
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      taskRelPath: row.taskRelPath,
      taskId: row.taskId,
      baseCommit: row.taskBaseCommit,
      live: row.state !== "exited",
      state: row.state,
      waitingReason: row.state === "waiting" ? (row.waitingReason ?? null) : null,
      createdAt: row.createdAt,
    })
  }
  return latest
}
