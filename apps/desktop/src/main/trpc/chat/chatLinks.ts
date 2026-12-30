import { projects } from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { type PastSession, pastSessionSchema } from "../../../shared/clientApi"
import { findExperimentChats } from "../../chat/experimentRuns"
import { storedChat, storedChats } from "../../chat/savedChats"
import type { AppContext } from "../context"
import { experimentSessions, readExperimentFile } from "../science/experiments/experiments"
import { requireExperimentProject } from "../science/experiments/setup"
import { publicProcedure } from "../trpc"
import { lookup, store, summary } from "./pastSessions"

const id = z.string().min(1)
const task = z.strictObject({ relPath: id, taskId: id })
const experimentLink = z.strictObject({
  experiment: id,
  chat: pastSessionSchema,
  source: z.enum(["recorded", "found", "manual"]),
})
const experimentList = z.object({ projectId: id, relPath: id, experiments: z.array(id) })

/** A project can be removed and opened again under a different id. */
function projectPath(ctx: AppContext, projectId: string): string {
  const project = ctx.db
    .select({ path: projects.repoPath })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get()
  if (!project)
    throw new TRPCError({ code: "NOT_FOUND", message: "The project is no longer available." })
  return project.path
}

/** Only a task start or an attachment writes a chat_tasks row. */
function taskChats(
  ctx: AppContext,
  input: { projectId: string; relPath: string; taskId: string },
): PastSession[] {
  const path = projectPath(ctx, input.projectId)
  const db = store(ctx)
  const matches = db
    .prepare<[string, string, string], { chatId: string }>(`SELECT c.id AS chatId
    FROM chat_tasks t JOIN chats c ON t.chat_id=c.id
    WHERE c.project_path=? AND t.task_rel_path=? AND t.task_id=? ORDER BY c.last_activity DESC,c.id`)
    .all(path, input.relPath, input.taskId)
  return matches.flatMap(({ chatId }) => {
    const chat = storedChat(db, chatId)
    return chat ? [summary(ctx, chat, input.projectId)] : []
  })
}

/** The Analysis group path disambiguates experiments with the same name. */
function leaf(experiment: string): string {
  return experiment.slice(experiment.lastIndexOf("/") + 1)
}

/**
 * A recorded run is authoritative, even if its chat was deleted. For a missing entry,
 * keep matching commands and user corrections in chats.db only. A removed pair stays
 * in the table so rediscovering the same command cannot undo the removal.
 */
async function experimentChats(
  ctx: AppContext,
  input: z.infer<typeof experimentList>,
): Promise<z.infer<typeof experimentLink>[]> {
  const { projectId, relPath } = input
  const project = requireExperimentProject(ctx, projectId)
  const path = project.repoPath
  const file = await readExperimentFile(path, project.metadata?.experimentRunsFile ?? relPath)
  const sessions = experimentSessions(file ?? "")
  const db = store(ctx)
  const experiments = new Set(input.experiments)
  const counts = new Map<string, number>()
  for (const key of experiments) counts.set(leaf(key), (counts.get(leaf(key)) ?? 0) + 1)
  const rows: z.infer<typeof experimentLink>[] = []
  const byRef = db.prepare<[string, string, string], { chatId: string }>(
    "SELECT id AS chatId FROM chats WHERE project_path=? AND agent_id=? AND conversation_id=?",
  )
  const remember = db.prepare(
    "INSERT OR IGNORE INTO chat_experiments(chat_id,experiment_id,source) VALUES (?,?,'found')",
  )
  const stored = db.prepare<
    [string, string],
    { chatId: string; source: "manual" | "found"; removed: number }
  >(`
    SELECT c.id AS chatId,e.source,e.removed FROM chat_experiments e JOIN chats c ON c.id=e.chat_id
    WHERE c.project_path=? AND e.experiment_id=? ORDER BY c.last_activity DESC,c.id`)
  for (const experiment of experiments) {
    const name = leaf(experiment)
    const unique = counts.get(name) === 1
    const refs = sessions.get(experiment) ?? (unique ? sessions.get(name) : undefined)
    const add = (chatId: string, source: "manual" | "recorded" | "found") => {
      const chat = storedChat(db, chatId)
      if (chat) rows.push({ experiment, source, chat: summary(ctx, chat, projectId) })
    }
    const matches = new Set(refs ? [] : findExperimentChats(db, path, experiment, unique))
    for (const chatId of matches) remember.run(chatId, experiment)
    // A delayed registry update must not undo the user's own corrections.
    const decided = new Set<string>()
    for (const row of stored.all(path, experiment)) {
      if (row.removed || row.source === "manual") decided.add(row.chatId)
      // A name that was unique at first can later appear in a second group.
      if (!row.removed && (row.source === "manual" || matches.has(row.chatId)))
        add(row.chatId, row.source)
    }
    for (const ref of refs ?? []) {
      const colon = ref.indexOf(":")
      const chat = byRef.get(path, ref.slice(0, colon), ref.slice(colon + 1))
      if (chat && !decided.has(chat.chatId)) add(chat.chatId, "recorded")
    }
  }
  return rows
}

/** Manual corrections are confined to the same project and cannot edit a registry entry. */
function changeExperimentChat(
  ctx: AppContext,
  input: { experiment: string; chatId: string; replacement: string | null },
): void {
  const { experiment, chatId, replacement } = input
  const { db, projectId } = lookup(ctx, chatId)
  if (replacement && (replacement === chatId || lookup(ctx, replacement).projectId !== projectId)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Choose another chat from this project." })
  }
  db.transaction(() => {
    const removed = db
      .prepare(
        "UPDATE chat_experiments SET removed=1 WHERE chat_id=? AND experiment_id=? AND removed=0",
      )
      .run(chatId, experiment)
    if (!removed.changes)
      throw new TRPCError({ code: "NOT_FOUND", message: "This link is no longer available." })
    if (replacement)
      db.prepare(`INSERT INTO chat_experiments(chat_id,experiment_id,source) VALUES (?,?,'manual')
      ON CONFLICT(chat_id,experiment_id) DO UPDATE SET source='manual',removed=0`).run(
        replacement,
        experiment,
      )
  })()
}

export const chatLinks = {
  taskChats: publicProcedure
    .input(task.extend({ projectId: id }))
    .output(z.array(pastSessionSchema))
    .query(({ ctx, input }) => taskChats(ctx, input)),
  chatTasks: publicProcedure
    .input(z.object({ chatId: id }))
    .output(z.array(task))
    .query(({ ctx, input }) => {
      const { db } = lookup(ctx, input.chatId)
      return db
        .prepare<[string], z.infer<typeof task>>(
          "SELECT task_rel_path AS relPath, task_id AS taskId FROM chat_tasks WHERE chat_id=?",
        )
        .all(input.chatId)
    }),
  experimentChats: publicProcedure
    .input(experimentList)
    .output(z.array(experimentLink))
    .query(({ ctx, input }) => experimentChats(ctx, input)),
  experimentChoices: publicProcedure
    .input(z.object({ projectId: id }))
    .output(z.array(pastSessionSchema))
    .query(({ ctx, input }) =>
      storedChats(store(ctx), projectPath(ctx, input.projectId)).map((chat) =>
        summary(ctx, chat, input.projectId),
      ),
    ),
  changeExperimentChat: publicProcedure
    .input(z.object({ experiment: id, chatId: id, replacement: id.nullable() }))
    .mutation(({ ctx, input }) => changeExperimentChat(ctx, input)),
}
