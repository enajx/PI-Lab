import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { Project } from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import type { AppContext } from "../../context"
import { startAgentSession } from "../../sessions/sessions"
import { parseTaskDocument, selectTask, taskRevision } from "./markdown"
import type { ScienceTask, TaskSelector } from "./model"
import { defaultAgentIdFor } from "./oneShot"
import { checkTask, type TaskCheck } from "./specCheck"
import { updateTask } from "./store"

/** What an autonomous start did: started the agent, or not, with the check that stopped it. */
export type AutonomousStart =
  | { started: true; sessionId: string; workspaceId: string; check: TaskCheck }
  | { started: false; check: TaskCheck }

/**
 * The prompt of an autonomous agent: the task, the TODO file in the main
 * checkout that stays the source of truth, and how to work without the user.
 */
export function autonomousPrompt(task: ScienceTask, todoPath: string): string {
  const details = task.details ? `\n\nDetails:\n${task.details}` : ""
  return `Work on this task in ${task.projectName}:\n\n${task.title}${details}\n\nThe source of truth is the TODO file in the project's main checkout: ${todoPath}. Update that file, not a copy in your checkout, and keep that task's status current as work progresses.\n\nYou work autonomously in your own git worktree: build the task, test it against its done check and commit your work on this branch without waiting for confirmation. Ask the user only when you cannot go on without an answer. When you are done, end your turn with a short summary of what you did.`
}

/**
 * Autonomous start of an agent on a TODO item: check the item's spec first (a
 * kept verdict for the same text counts); when it is not ready, start nothing
 * and return the check. When it is, mark the task WIP, assign it to the
 * agent and remove its `#review/` tag (as Build does), then start the agent in a new git worktree with the task recorded,
 * with the chosen model and effort (the spec check keeps the default agent's settings).
 * When the start fails, the task's status, owner and `#review/` tag are put
 * back and the error is thrown.
 */
export async function startAutonomous(
  ctx: AppContext,
  project: Project,
  input: {
    relPath: string
    selector: TaskSelector
    agentId: string | null
    /** Model and effort for the working agent's launch; null keeps its Settings value. */
    model: string | null
    effort: string | null
  },
): Promise<AutonomousStart> {
  const todoPath = join(project.repoPath, input.relPath)
  const content = await readFile(todoPath, "utf8")
  const task = selectTask(parseTaskDocument(content, project, input.relPath), input.selector)
  if (!task) {
    throw new TRPCError({ code: "NOT_FOUND", message: `The task is no longer in ${input.relPath}` })
  }
  const check = await checkTask(ctx, project, { title: task.title, details: task.details }, false)
  if (check.state !== "ready") return { started: false, check }
  const agentId = input.agentId ?? (await defaultAgentIdFor(ctx, project))

  const marked = await updateTask({
    project,
    relPath: input.relPath,
    expectedRevision: taskRevision(content),
    selector: input.selector,
    patch: { status: "wip", owner: agentId, review: null },
  })
  const id = marked.task.id
  if (!id) throw new Error("The task got no id")
  const started = await startAgentSession(ctx, {
    projectId: project.id,
    agentId: agentId,
    origin: "project",
    workspaceMode: "worktree",
    prompt: autonomousPrompt(marked.task, todoPath),
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    task: { relPath: input.relPath, id },
  }).catch(async (startError: unknown) => {
    const message = startError instanceof Error ? startError.message : String(startError)
    await updateTask({
      project,
      relPath: input.relPath,
      expectedRevision: marked.revision,
      selector: { id },
      patch: { status: task.status, owner: task.owner, review: task.review },
    }).catch((undoError: unknown) => {
      const undo = undoError instanceof Error ? undoError.message : String(undoError)
      throw new Error(`${message} The task stays marked WIP for ${agentId}: ${undo}`)
    })
    throw startError
  })
  return { started: true, sessionId: started.sessionId, workspaceId: started.workspaceId, check }
}
