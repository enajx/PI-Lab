import { readFile } from "node:fs/promises"
import { getSettingsOrDefaults, type PiLabDatabase, type Project, projects } from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import { and, eq, isNull } from "drizzle-orm"
import { z } from "zod"
import { publicProcedure, router } from "../../trpc"
import { readTaskActivity } from "./activity"
import { type AutonomousStart, startAutonomous } from "./autonomous"
import { readProjectImage } from "./image"
import {
  createIssueFromTask,
  importIssues,
  issueComments,
  issueSyncInfo,
  linkIssue,
  resolveIssueConflict,
  searchIssues,
  syncAllIssues,
} from "./issues"
import type { TaskFields } from "./markdown"
import type { TaskListing } from "./model"
import { readResearchQuestionIndex } from "./researchQuestions"
import {
  type ReviewChanges,
  reviewChanges,
  reviewImage,
  type TaskPullRequest,
  taskPullRequests,
} from "./review"
import { cachedCheck, checkTask, type TaskCheck } from "./specCheck"
import {
  addResource,
  addSubTask,
  attachFile,
  createTask,
  deleteTask,
  listProjectTasks,
  moveTask,
  readTaskMarkdown,
  updateTask,
  writeTaskMarkdown,
} from "./store"
import { taskUpdatedTimes } from "./updated"

const taskStatus = z.enum(["backlog", "planned", "wip", "review", "done"])
const tagValue = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[^\s#]+$/)
const nullableTag = tagValue.nullable()
const taskFields = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(1_000)
    .regex(/^[^\r\n]+$/),
  details: z.string().max(100_000),
  status: taskStatus,
  priority: nullableTag,
  labels: z.array(tagValue).max(100),
  owner: nullableTag,
  rq: nullableTag,
})
const selector = z.union([
  z.object({ id: z.string().min(1) }).strict(),
  z.object({ key: z.string().min(1) }).strict(),
  z.object({ sourceStart: z.number().int().nonnegative() }).strict(),
])
const mutationFile = z.object({
  projectId: z.string().min(1),
  relPath: z.string().min(1),
  expectedRevision: z.string().min(1),
})

function requireProject(db: PiLabDatabase, projectId: string): Project {
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: `No project ${projectId}` })
  return project
}

/**
 * The updated time of every listed task (see {@link taskUpdatedTimes}), keyed by
 * the JSON of `[projectId, task key]`. Tasks of a file that cannot be read get no entry.
 */
async function listUpdatedTimes(listing: TaskListing): Promise<Map<string, number | null>> {
  const result = new Map<string, number | null>()
  for (const source of listing.sources) {
    if (source.state !== "ready" || !source.path || !source.revision) continue
    const tasks = listing.tasks.filter(
      (task) => task.projectId === source.projectId && task.relPath === source.relPath,
    )
    if (tasks.length === 0) continue
    const content = await readFile(source.path, "utf8")
    const times = await taskUpdatedTimes(source.path, content, source.revision, tasks)
    for (const [key, time] of times) result.set(JSON.stringify([source.projectId, key]), time)
  }
  return result
}

/**
 * Markdown-backed task procedures. TODO Markdown remains the sole source of
 * truth; the local database remembers each project's selected Markdown file.
 */
export const tasksRouter = router({
  /**
   * Aggregate tasks and source health from every local project. Each task has
   * its kept spec check verdict for its current text (`check`), or null.
   */
  list: publicProcedure.query(async ({ ctx }) => {
    const projectRows = ctx.db.select().from(projects).all()
    const listing = await listProjectTasks(projectRows)
    for (const source of listing.sources) {
      const project = projectRows.find((row) => row.id === source.projectId)
      if (project && !project.taskRelPath && source.state === "ready" && source.relPath) {
        ctx.db
          .update(projects)
          .set({ taskRelPath: source.relPath, updatedAt: Date.now() })
          .where(and(eq(projects.id, project.id), isNull(projects.taskRelPath)))
          .run()
      }
    }
    const updated = await listUpdatedTimes(listing)
    return {
      ...listing,
      tasks: listing.tasks.map((task) => ({
        ...task,
        check: cachedCheck(ctx.db, task.projectId, task),
        updatedAt: updated.get(JSON.stringify([task.projectId, task.key])) ?? null,
        issueSync:
          task.issue === null ? null : issueSyncInfo(task.projectId, task.relPath, task.issue),
      })),
    }
  }),

  /** The project's whole TODO Markdown and its revision (Tasks' Markdown view). */
  readMarkdown: publicProcedure
    .input(z.object({ projectId: z.string().min(1), relPath: z.string().min(1) }))
    .query(({ ctx, input }) =>
      readTaskMarkdown(requireProject(ctx.db, input.projectId), input.relPath),
    ),

  /**
   * Replace the project's whole TODO Markdown (Tasks' Markdown view). A stale
   * `expectedRevision` is refused as a conflict, as for every task edit.
   */
  writeMarkdown: publicProcedure
    .input(mutationFile.extend({ content: z.string().max(10_000_000) }))
    .mutation(({ ctx, input }) =>
      writeTaskMarkdown({
        project: requireProject(ctx.db, input.projectId),
        relPath: input.relPath,
        expectedRevision: input.expectedRevision,
        content: input.content,
      }),
    ),

  /**
   * Check whether a TODO item's text is specified well enough to hand to an
   * autonomous agent (a one-shot run of the user's default agent). A kept
   * verdict for the same text is returned unless `force`.
   */
  checkSpec: publicProcedure
    .input(
      z.object({
        projectId: z.string().min(1),
        title: taskFields.shape.title,
        details: taskFields.shape.details,
        force: z.boolean(),
      }),
    )
    .mutation(
      ({ ctx, input }): Promise<TaskCheck> =>
        checkTask(
          ctx,
          requireProject(ctx.db, input.projectId),
          { title: input.title, details: input.details },
          input.force,
        ),
    ),

  /**
   * Start an agent on a task autonomously: after the spec check passes, in a
   * new git worktree in the background (see {@link startAutonomous}).
   */
  startAutonomous: publicProcedure
    .input(
      z.object({
        projectId: z.string().min(1),
        relPath: z.string().min(1),
        selector,
        /** The agent to start; null for the user's default agent (as the spec check uses). */
        agentId: z.string().min(1).nullable(),
        /** Model for the working agent's launch (not the spec check); null keeps its Settings model. */
        model: z.string().regex(/^\S+$/).max(200).nullable(),
        /** Reasoning effort for the working agent's launch; null keeps its Settings effort. */
        effort: z.string().min(1).nullable(),
      }),
    )
    .mutation(
      ({ ctx, input }): Promise<AutonomousStart> =>
        startAutonomous(ctx, requireProject(ctx.db, input.projectId), {
          relPath: input.relPath,
          selector: input.selector,
          agentId: input.agentId,
          model: input.model,
          effort: input.effort,
        }),
    ),

  create: publicProcedure
    .input(
      z.object({
        projectId: z.string().min(1),
        relPath: z.string().min(1),
        expectedRevision: z.string().min(1).nullable(),
        headingKey: z.string().min(1).optional(),
        ...taskFields.shape,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const project = requireProject(ctx.db, input.projectId)
      return createTask({
        project,
        relPath: input.relPath,
        expectedRevision: input.expectedRevision,
        headingKey: input.headingKey,
        fields: pickFields(input),
      })
    }),

  update: publicProcedure
    .input(
      mutationFile.extend({
        selector,
        title: taskFields.shape.title.optional(),
        details: taskFields.shape.details.optional(),
        status: taskStatus.optional(),
        priority: nullableTag.optional(),
        labels: taskFields.shape.labels.optional(),
        owner: nullableTag.optional(),
        rq: nullableTag.optional(),
        review: nullableTag.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const project = requireProject(ctx.db, input.projectId)
      const patch = {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.details === undefined ? {} : { details: input.details }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        ...(input.labels === undefined ? {} : { labels: input.labels }),
        ...(input.owner === undefined ? {} : { owner: input.owner }),
        ...(input.rq === undefined ? {} : { rq: input.rq }),
        ...(input.review === undefined ? {} : { review: input.review }),
      }
      return updateTask({
        project,
        relPath: input.relPath,
        expectedRevision: input.expectedRevision,
        selector: input.selector,
        patch,
      })
    }),

  /**
   * Sync every linked GitHub issue now (Tasks calls it when it opens): push
   * TODO changes, pull GitHub changes, record conflicts and failures per issue.
   */
  syncIssues: publicProcedure.mutation(({ ctx }) => syncAllIssues(ctx)),

  /** Issues of the project's GitHub repository whose title matches the query (`gh issue list`). */
  searchIssues: publicProcedure
    .input(z.object({ projectId: z.string().min(1), query: z.string().max(200) }))
    .query(({ ctx, input }) => searchIssues(requireProject(ctx.db, input.projectId), input.query)),

  /** The comments of a linked issue, read-only. */
  issueComments: publicProcedure
    .input(z.object({ projectId: z.string().min(1), issue: z.number().int().positive() }))
    .query(({ ctx, input }) => issueComments(requireProject(ctx.db, input.projectId), input.issue)),

  /** Link a task to an existing issue (`#issue/<number>`) and sync it. */
  linkIssue: publicProcedure
    .input(mutationFile.extend({ selector, issue: z.number().int().positive() }))
    .mutation(({ ctx, input }) =>
      linkIssue(ctx, {
        project: requireProject(ctx.db, input.projectId),
        relPath: input.relPath,
        expectedRevision: input.expectedRevision,
        selector: input.selector,
        issue: input.issue,
      }),
    ),

  /** Create an issue from a task's title and details, link it and sync it. */
  createIssue: publicProcedure.input(mutationFile.extend({ selector })).mutation(({ ctx, input }) =>
    createIssueFromTask(ctx, {
      project: requireProject(ctx.db, input.projectId),
      relPath: input.relPath,
      expectedRevision: input.expectedRevision,
      selector: input.selector,
    }),
  ),

  /** Add the repository's open issues that no task links yet as tasks of the project. */
  importIssues: publicProcedure
    .input(z.object({ projectId: z.string().min(1) }))
    .mutation(({ ctx, input }) => importIssues(requireProject(ctx.db, input.projectId))),

  /** Settle a linked issue's conflict by keeping the TODO values or GitHub's. */
  resolveIssueConflict: publicProcedure
    .input(
      z.object({
        projectId: z.string().min(1),
        relPath: z.string().min(1),
        issue: z.number().int().positive(),
        keep: z.enum(["todo", "github"]),
      }),
    )
    .mutation(({ ctx, input }) =>
      resolveIssueConflict(ctx, {
        project: requireProject(ctx.db, input.projectId),
        relPath: input.relPath,
        issue: input.issue,
        keep: input.keep,
      }),
    ),

  /** What a review shows of a task session's work (see {@link reviewChanges}). */
  reviewChanges: publicProcedure
    .input(z.object({ sessionId: z.string().min(1) }))
    .query(({ ctx, input }): Promise<ReviewChanges> => reviewChanges(ctx.db, input.sessionId)),

  /** The pull requests of the task sessions' branches (see {@link taskPullRequests}). */
  pullRequests: publicProcedure.query(
    ({ ctx }): Promise<TaskPullRequest[]> =>
      taskPullRequests(ctx.db, { warn: (message) => console.warn(message) }),
  ),

  /** An image of a task session's checkout (a review artefact) as a data URL, or null when missing. */
  reviewImage: publicProcedure
    .input(z.object({ sessionId: z.string().min(1), path: z.string().min(1) }))
    .query(({ ctx, input }) => reviewImage(ctx.db, input.sessionId, input.path)),

  /** Add a planned sub-task as the last indented checkbox under a task. */
  addSubTask: publicProcedure
    .input(mutationFile.extend({ selector, title: taskFields.shape.title }))
    .mutation(async ({ ctx, input }) => {
      const project = requireProject(ctx.db, input.projectId)
      return addSubTask({
        project,
        relPath: input.relPath,
        expectedRevision: input.expectedRevision,
        selector: input.selector,
        title: input.title,
      })
    }),

  delete: publicProcedure
    .input(mutationFile.extend({ selector }))
    .mutation(async ({ ctx, input }) => {
      const project = requireProject(ctx.db, input.projectId)
      return deleteTask({
        project,
        relPath: input.relPath,
        expectedRevision: input.expectedRevision,
        selector: input.selector,
      })
    }),

  /**
   * Copy a file into the project's attachments folder (editor setting
   * `taskAttachmentsFolder`) and link it at the end of the task's details.
   */
  attachFile: publicProcedure
    .input(mutationFile.extend({ selector, sourcePath: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const project = requireProject(ctx.db, input.projectId)
      return attachFile({
        project,
        relPath: input.relPath,
        expectedRevision: input.expectedRevision,
        selector: input.selector,
        sourcePath: input.sourcePath,
        folder: getSettingsOrDefaults(ctx.db).editor.taskAttachmentsFolder,
        style: getSettingsOrDefaults(ctx.db).editor.taskResourceStyle,
      })
    }),

  /**
   * Add a web link, document or file path (relative to the TODO file's folder,
   * or absolute) to a task's resources, in the style of the editor setting
   * `taskResourceStyle`.
   */
  addResource: publicProcedure
    .input(
      mutationFile.extend({
        selector,
        target: z
          .string()
          .trim()
          .min(1)
          .max(4_000)
          .regex(/^[^\r\n]+$/),
        label: z
          .string()
          .trim()
          .min(1)
          .max(1_000)
          .regex(/^[^\r\n]+$/),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const project = requireProject(ctx.db, input.projectId)
      return addResource({
        project,
        relPath: input.relPath,
        expectedRevision: input.expectedRevision,
        selector: input.selector,
        resource: { target: input.target, label: input.label },
        style: getSettingsOrDefaults(ctx.db).editor.taskResourceStyle,
      })
    }),

  /**
   * What happened to a task (by its `#id/`), from the git history of the TODO
   * file in the project's main checkout, newest first.
   */
  activity: publicProcedure
    .input(
      z.object({ projectId: z.string().min(1), relPath: z.string().min(1), id: z.string().min(1) }),
    )
    .query(async ({ ctx, input }) =>
      readTaskActivity(requireProject(ctx.db, input.projectId), input.relPath, input.id),
    ),

  /** The project's research questions (RESEARCH.md) and subquestions (EXPERIMENTS.md). */
  researchQuestions: publicProcedure
    .input(z.object({ projectId: z.string().min(1) }))
    .query(async ({ ctx, input }) =>
      readResearchQuestionIndex(requireProject(ctx.db, input.projectId)),
    ),

  /** An image inside the project as a data URL, or null when the file is missing. */
  image: publicProcedure
    .input(z.object({ projectId: z.string().min(1), relPath: z.string().min(1) }))
    .query(async ({ ctx, input }) =>
      readProjectImage(requireProject(ctx.db, input.projectId).repoPath, input.relPath),
    ),

  move: publicProcedure
    .input(
      mutationFile.extend({
        selector,
        destination: z.discriminatedUnion("mode", [
          z.object({ mode: z.literal("status"), status: taskStatus }),
          z.object({
            mode: z.literal("heading"),
            headingKey: z.string().min(1),
            status: taskStatus.optional(),
          }),
          z.object({
            mode: z.literal("place"),
            anchor: selector,
            position: z.enum(["before", "after", "child"]),
          }),
        ]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const project = requireProject(ctx.db, input.projectId)
      return moveTask({
        project,
        relPath: input.relPath,
        expectedRevision: input.expectedRevision,
        selector: input.selector,
        destination: input.destination,
      })
    }),
})

/** A new task's fields: the input's, with no review outcome yet. */
function pickFields(input: z.infer<typeof taskFields>): TaskFields {
  return {
    review: null,
    title: input.title,
    details: input.details,
    status: input.status,
    priority: input.priority,
    labels: input.labels,
    owner: input.owner,
    rq: input.rq,
    blocks: [],
    blockedBy: [],
    related: [],
    resourceTags: [],
    issue: null,
  }
}
