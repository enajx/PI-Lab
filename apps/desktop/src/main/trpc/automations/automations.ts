import {
  type Automation,
  type AutomationExecutionMode,
  type AutomationPromptVersion,
  type AutomationRun,
  automationPromptVersions,
  automationRuns,
  automations,
  type PiLabDatabase,
  projects,
} from "@pi-lab/local-db"
import { describeSchedule, isValidRrule, nextOccurrence, upcomingOccurrences } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { and, desc, eq, exists, or } from "drizzle-orm"
import { z } from "zod"
import {
  automationDetailSchema,
  automationListItemSchema,
  automationPromptVersionSchema,
  automationRunNowSchema,
  automationRunSchema,
  okSchema,
  schedulePreviewSchema,
} from "../../../shared/clientApi"
import { type Trigger, triggerSchema } from "../../../shared/triggers"
import {
  assertReviewed,
  configure,
  fireRoutine,
  initialize,
  readTrigger,
} from "../../automations/triggers"
import { publicProcedure, router } from "../trpc"
import { triggerProcedures } from "./triggerProcedures"

/**
 * Automations router: CRUD over the
 * `automations` table plus the prompt-version history, the run log, and the
 * manual `runNow` fire. The recurrence math (initial / advanced `nextRunAt`,
 * the human cadence summary, the create-form preview) is delegated wholesale to
 * the pure `@pi-lab/shared` recurrence engine; the scheduler timer owns the
 * actual firing (started in main boot).
 *
 * Convention: procedures stay thin — input validation + a call into the
 * plain functions below — so the logic is `createCaller`-testable and reusable.
 */

// ---------------------------------------------------------------------------
// DTOs — the renderer-facing shapes (derive the cadence summary server-side so
// the list/preview don't have to re-parse the RRULE).
// ---------------------------------------------------------------------------

export interface AutomationListItem {
  trigger?: Trigger | null
  id: string
  name: string
  agentId: string
  executionMode: AutomationExecutionMode
  projectId: string
  recurrenceRule: string
  scheduleSummary: string
  timezone: string
  enabled: boolean
  nextRunAt: number | null
  createdAt: number
  updatedAt: number
}

export interface AutomationDetail extends AutomationListItem {
  prompt: string
  startAt: number
}

function toListItem(db: PiLabDatabase, row: Automation): AutomationListItem {
  const trigger = readTrigger(db, row.id)
  return {
    trigger,
    id: row.id,
    name: row.name,
    agentId: row.agentId,
    executionMode: row.executionMode,
    projectId: row.projectId,
    recurrenceRule: row.recurrenceRule,
    scheduleSummary:
      trigger && trigger.source !== "time" ? trigger.source : describeSchedule(row.recurrenceRule),
    timezone: row.timezone,
    enabled: row.enabled,
    nextRunAt: row.nextRunAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function toDetail(db: PiLabDatabase, row: Automation): AutomationDetail {
  return { ...toListItem(db, row), prompt: row.prompt, startAt: row.startAt }
}

// ---------------------------------------------------------------------------
// Plain service functions (the testable core; the router is one-liners over these).
// ---------------------------------------------------------------------------

function readAutomation(db: PiLabDatabase, id: string): Automation {
  const row = db.select().from(automations).where(eq(automations.id, id)).get()
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: `No automation ${id}` })
  return row
}

/** Snapshot the current prompt into the version history (newest-first by createdAt). */
function snapshotPrompt(
  db: PiLabDatabase,
  automationId: string,
  prompt: string,
  origin: AutomationPromptVersion["origin"],
): void {
  db.insert(automationPromptVersions).values({ automationId, prompt, origin }).run()
}

/** Compute the first/next fire instant for a recurrence, or null when exhausted. */
function computeNextRunAt(
  rule: string,
  startAt: number,
  timezone: string,
  after: number,
): number | null {
  const next = nextOccurrence(rule, {
    after: new Date(after),
    timezone,
    startAt: new Date(startAt),
  })
  return next ? next.getTime() : null
}

// ---------------------------------------------------------------------------
// Inputs.
// ---------------------------------------------------------------------------

const idInput = z.object({ id: z.string().min(1) })

const createInput = z.object({
  trigger: triggerSchema.nullable().optional(),
  projectId: z.string().min(1),
  agentId: z.string().min(1),
  executionMode: z.enum(["interactive", "noninteractive"]).default("interactive"),
  name: z.string().min(1),
  prompt: z.string().default(""),
  recurrenceRule: z.string().min(1),
  /** Recurrence anchor (epoch ms); defaults to now at create time. */
  startAt: z.number().int().optional(),
  timezone: z.string().min(1),
  enabled: z.boolean().optional(),
})

const updateInput = z.object({
  trigger: triggerSchema.nullable().optional(),
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  executionMode: z.enum(["interactive", "noninteractive"]).optional(),
  projectId: z.string().min(1).optional(),
  prompt: z.string().optional(),
  recurrenceRule: z.string().min(1).optional(),
  startAt: z.number().int().optional(),
  timezone: z.string().min(1).optional(),
})

const previewInput = z.object({
  recurrenceRule: z.string().min(1),
  startAt: z.number().int().optional(),
  timezone: z.string().min(1),
})

export const automationsRouter = router({
  ...triggerProcedures,
  /** All routines, or the enabled and previously run routines of one project. */
  list: publicProcedure
    .input(z.object({ projectId: z.string().min(1) }).optional())
    .output(z.array(automationListItemSchema))
    .query(({ ctx, input }): AutomationListItem[] =>
      ctx.db
        .select()
        .from(automations)
        .where(
          input &&
            or(
              and(eq(automations.projectId, input.projectId), eq(automations.enabled, true)),
              exists(
                ctx.db
                  .select({ id: automationRuns.id })
                  .from(automationRuns)
                  .where(
                    and(
                      eq(automationRuns.automationId, automations.id),
                      eq(automationRuns.projectId, input.projectId),
                    ),
                  ),
              ),
            ),
        )
        .orderBy(desc(automations.createdAt))
        .all()
        .map((row) => toListItem(ctx.db, row)),
    ),

  /** One automation's full detail (incl. its current prompt + anchor). */
  get: publicProcedure
    .input(idInput)
    .output(automationDetailSchema)
    .query(
      ({ ctx, input }): AutomationDetail => toDetail(ctx.db, readAutomation(ctx.db, input.id)),
    ),

  /**
   * Create an automation: validate the RRULE, compute the initial `nextRunAt`
   * (when enabled), insert, and snapshot the prompt as the first version.
   */
  create: publicProcedure
    .input(createInput)
    .output(automationDetailSchema)
    .mutation(async ({ ctx, input }): Promise<AutomationDetail> => {
      if (!isValidRrule(input.recurrenceRule)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid recurrence rule" })
      }
      const project = ctx.db.select().from(projects).where(eq(projects.id, input.projectId)).get()
      if (!project) {
        throw new TRPCError({ code: "NOT_FOUND", message: `No project ${input.projectId}` })
      }

      const now = Date.now()
      const startAt = input.startAt ?? now
      const enabled = input.enabled ?? true
      const nextRunAt =
        enabled && (!input.trigger || input.trigger.source === "time")
          ? computeNextRunAt(input.recurrenceRule, startAt, input.timezone, now)
          : null

      const inserted = ctx.db
        .insert(automations)
        .values({
          projectId: input.projectId,
          agentId: input.agentId,
          executionMode: input.executionMode,
          name: input.name,
          prompt: input.prompt,
          recurrenceRule: input.recurrenceRule,
          startAt,
          timezone: input.timezone,
          enabled,
          nextRunAt,
        })
        .returning()
        .get()

      if (input.trigger) configure(ctx.db, inserted.id, input.trigger)
      snapshotPrompt(ctx.db, inserted.id, inserted.prompt, "edit")
      await initialize(ctx, inserted)
      return toDetail(ctx.db, inserted)
    }),

  /**
   * Update an automation. Re-snapshots the prompt when it changes; recomputes
   * `nextRunAt` from now when any recurrence field (rule / anchor / timezone)
   * changes and the automation is enabled.
   */
  update: publicProcedure
    .input(updateInput)
    .output(automationDetailSchema)
    .mutation(async ({ ctx, input }): Promise<AutomationDetail> => {
      const current = readAutomation(ctx.db, input.id)

      const recurrenceRule = input.recurrenceRule?.trim() ?? current.recurrenceRule
      if (input.recurrenceRule !== undefined && !isValidRrule(recurrenceRule)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid recurrence rule" })
      }
      const startAt = input.startAt ?? current.startAt
      const timezone = input.timezone ?? current.timezone

      const previous = readTrigger(ctx.db, input.id)
      const trigger = input.trigger === undefined ? previous : input.trigger
      if (previous) assertReviewed(ctx.db, input.id)
      const changed =
        JSON.stringify(previous) !== JSON.stringify(trigger) ||
        (input.projectId !== undefined && input.projectId !== current.projectId)
      const recurrenceChanged =
        changed ||
        recurrenceRule !== current.recurrenceRule ||
        startAt !== current.startAt ||
        timezone !== current.timezone

      const promptChanged = input.prompt !== undefined && input.prompt !== current.prompt

      const nextRunAt =
        trigger && trigger.source !== "time"
          ? null
          : recurrenceChanged && current.enabled
            ? computeNextRunAt(recurrenceRule, startAt, timezone, Date.now())
            : current.nextRunAt

      const updated = ctx.db
        .update(automations)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
          ...(input.executionMode !== undefined ? { executionMode: input.executionMode } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(promptChanged ? { prompt: input.prompt } : {}),
          recurrenceRule,
          startAt,
          timezone,
          ...(recurrenceChanged ? { nextRunAt } : {}),
          updatedAt: Date.now(),
        })
        .where(eq(automations.id, input.id))
        .returning()
        .get()

      if (changed) {
        configure(ctx.db, input.id, trigger)
        await initialize(ctx, updated)
      }
      if (promptChanged) snapshotPrompt(ctx.db, input.id, updated.prompt, "edit")
      return toDetail(ctx.db, updated)
    }),

  /**
   * Enable / disable. On enable, recompute `nextRunAt` from now so a paused
   * automation never fires a stale occurrence on resume; on disable, clear it.
   */
  setEnabled: publicProcedure
    .input(z.object({ id: z.string().min(1), enabled: z.boolean() }))
    .output(automationDetailSchema)
    .mutation(async ({ ctx, input }): Promise<AutomationDetail> => {
      const current = readAutomation(ctx.db, input.id)
      const trigger = readTrigger(ctx.db, input.id)
      const nextRunAt =
        input.enabled && (!trigger || trigger.source === "time")
          ? computeNextRunAt(current.recurrenceRule, current.startAt, current.timezone, Date.now())
          : null
      const updated = ctx.db
        .update(automations)
        .set({ enabled: input.enabled, nextRunAt, updatedAt: Date.now() })
        .where(eq(automations.id, input.id))
        .returning()
        .get()
      if (input.enabled && !current.enabled) await initialize(ctx, updated)
      return toDetail(ctx.db, updated)
    }),

  /** Delete an automation (runs + prompt versions cascade via the schema FK). */
  delete: publicProcedure
    .input(idInput)
    .output(okSchema)
    .mutation(({ ctx, input }): { ok: true } => {
      readAutomation(ctx.db, input.id)
      ctx.db.delete(automations).where(eq(automations.id, input.id)).run()
      return { ok: true }
    }),

  /**
   * Fire an automation immediately via the same dispatch path the scheduler
   * uses. Manual runs use `now` as `scheduledFor` and never advance the regular
   * `nextRunAt` — the cadence is unaffected.
   */
  runNow: publicProcedure
    .input(idInput)
    .output(automationRunNowSchema)
    .mutation(async ({ ctx, input }): Promise<{ runId: string | null }> => {
      const automation = readAutomation(ctx.db, input.id)
      const run = await fireRoutine(ctx, { automation, scheduledFor: Date.now() }, true)
      return { runId: run?.id ?? null }
    }),

  /** The run log for an automation, newest first. */
  listRuns: publicProcedure
    .input(
      z.object({
        automationId: z.string().min(1),
        limit: z.number().int().positive().max(100).default(20),
        targetRunId: z.string().min(1).optional(),
      }),
    )
    .output(z.array(automationRunSchema))
    .query(({ ctx, input }): AutomationRun[] => {
      const runs = ctx.db
        .select()
        .from(automationRuns)
        .where(eq(automationRuns.automationId, input.automationId))
        .orderBy(desc(automationRuns.createdAt))
        .limit(input.limit)
        .all()
      if (!input.targetRunId || runs.some((run) => run.id === input.targetRunId)) return runs

      const target = ctx.db
        .select()
        .from(automationRuns)
        .where(
          and(
            eq(automationRuns.id, input.targetRunId),
            eq(automationRuns.automationId, input.automationId),
          ),
        )
        .get()
      return target ? [...runs, target] : runs
    }),

  /** The prompt revision history for an automation, newest first. */
  listPromptVersions: publicProcedure
    .input(z.object({ automationId: z.string().min(1) }))
    .output(z.array(automationPromptVersionSchema))
    .query(({ ctx, input }): AutomationPromptVersion[] =>
      ctx.db
        .select()
        .from(automationPromptVersions)
        .where(eq(automationPromptVersions.automationId, input.automationId))
        .orderBy(desc(automationPromptVersions.createdAt))
        .all(),
    ),

  /**
   * Preview a recurrence for the create/edit form: its human cadence summary and
   * the next few occurrences (epoch ms), or empty when the rule is invalid. Pure
   * read — never touches the DB.
   */
  previewSchedule: publicProcedure
    .input(previewInput)
    .output(schedulePreviewSchema)
    .query(({ input }): { valid: boolean; summary: string; upcoming: number[] } => {
      if (!isValidRrule(input.recurrenceRule)) {
        return { valid: false, summary: "Custom", upcoming: [] }
      }
      const now = Date.now()
      const upcoming = upcomingOccurrences(input.recurrenceRule, {
        after: new Date(now),
        timezone: input.timezone,
        startAt: new Date(input.startAt ?? now),
        count: 5,
      }).map((d) => d.getTime())
      return {
        valid: true,
        summary: describeSchedule(input.recurrenceRule),
        upcoming,
      }
    }),
})
