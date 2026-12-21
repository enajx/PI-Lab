import {
  attentionTriage,
  customSignals,
  projects,
  signalApprovals,
  signalRuns,
} from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import { and, eq, isNull, ne } from "drizzle-orm"
import { z } from "zod"
import type { AttentionItem } from "../../../shared/attention"
import { publicProcedure, router } from "../trpc"
import { collectAttention } from "./collect"
import {
  commandHash,
  projectSignals,
  signalDefinitionSchema,
  signalItems,
  startDueSignals,
} from "./signals"

const itemRef = z.object({
  key: z.string().min(1).max(2_000),
  projectId: z.string().min(1),
  fingerprint: z.string().max(10_000),
})

/**
 * Action needed: what waits on the user in this server's projects. Each server
 * lists its own projects; the app merges the lists of all its machines.
 */
export const attentionRouter = router({
  /**
   * The items of every non-archived project, each with its triage. An item
   * dismissed while it had the same fingerprint, or snoozed until a later time,
   * has `triage` set; the app hides those unless asked to show them.
   */
  list: publicProcedure
    .input(z.object({ experimentsRelPath: z.string().min(1).max(1_000) }))
    .query(async ({ ctx, input }): Promise<AttentionItem[]> => {
      const now = Date.now()
      const rows = ctx.db.select().from(projects).where(isNull(projects.archivedAt)).all()
      const items = [
        ...(await collectAttention(ctx.db, rows, ctx.agentCatalog, {
          experimentsRelPath: input.experimentsRelPath,
          now,
        })),
        ...(await signalItems(ctx.db, rows)),
      ]
      const triage = new Map(
        ctx.db
          .select()
          .from(attentionTriage)
          .all()
          .map((row) => [row.key, row]),
      )
      return items.map((item) => {
        const row = triage.get(item.key)
        const dismissed = row?.dismissedAt != null && row.fingerprint === item.fingerprint
        const snoozedUntil =
          row?.snoozedUntil != null && row.snoozedUntil > now ? row.snoozedUntil : null
        return {
          ...item,
          triage: dismissed || snoozedUntil !== null ? { dismissed, snoozedUntil } : null,
        }
      })
    }),

  /** Hide an item until its fingerprint changes. */
  dismiss: publicProcedure.input(itemRef).mutation(({ ctx, input }) => {
    const values = {
      fingerprint: input.fingerprint,
      dismissedAt: Date.now(),
      snoozedUntil: null,
      updatedAt: Date.now(),
    }
    ctx.db
      .insert(attentionTriage)
      .values({ key: input.key, projectId: input.projectId, ...values })
      .onConflictDoUpdate({ target: attentionTriage.key, set: values })
      .run()
  }),

  /** Hide an item until `until` (ms). */
  snooze: publicProcedure
    .input(itemRef.extend({ until: z.number().int().positive() }))
    .mutation(({ ctx, input }) => {
      const values = {
        fingerprint: input.fingerprint,
        dismissedAt: null,
        snoozedUntil: input.until,
        updatedAt: Date.now(),
      }
      ctx.db
        .insert(attentionTriage)
        .values({ key: input.key, projectId: input.projectId, ...values })
        .onConflictDoUpdate({ target: attentionTriage.key, set: values })
        .run()
    }),

  /** Show a dismissed or snoozed item again. */
  restore: publicProcedure
    .input(z.object({ key: itemRef.shape.key }))
    .mutation(({ ctx, input }) => {
      ctx.db.delete(attentionTriage).where(eq(attentionTriage.key, input.key)).run()
    }),

  /**
   * Custom signals: the user's scripts that print items as JSON lines. Global
   * ones are kept here (Action needed > Signals); repo ones are read from each
   * project's `.pi-lab/config.json` and run once approved.
   */
  signals: router({
    /** Global signals, every project's repo signals with their approval, and the projects to choose from. */
    list: publicProcedure.query(async ({ ctx }) => {
      const rows = ctx.db.select().from(projects).where(isNull(projects.archivedAt)).all()
      const globals = ctx.db.select().from(customSignals).all()
      const repo = []
      for (const project of rows) {
        const { signals } = await projectSignals(ctx.db, project, globals)
        for (const signal of signals) {
          if (signal.origin !== "repo") continue
          repo.push({
            projectId: project.id,
            projectName: project.name,
            name: signal.name,
            command: signal.command,
            intervalMinutes: signal.intervalMinutes,
            approved: signal.approved,
          })
        }
      }
      return {
        global: globals.sort((a, b) => a.name.localeCompare(b.name)),
        repo,
        projects: rows
          .map((project) => ({ id: project.id, name: project.name }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      }
    }),

    /** Add a global signal, or edit the one with `id`. `projectIds` null runs it in every project. */
    save: publicProcedure
      .input(
        signalDefinitionSchema.extend({
          id: z.string().min(1).optional(),
          projectIds: z.array(z.string().min(1)).max(1_000).nullable(),
        }),
      )
      .mutation(({ ctx, input }) => {
        const clash = ctx.db
          .select({ id: customSignals.id })
          .from(customSignals)
          .where(
            input.id === undefined
              ? eq(customSignals.name, input.name)
              : and(eq(customSignals.name, input.name), ne(customSignals.id, input.id)),
          )
          .get()
        if (clash) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `A signal named "${input.name}" already exists`,
          })
        }
        const values = {
          name: input.name,
          command: input.command,
          intervalMinutes: input.intervalMinutes,
          projectIds: input.projectIds,
          updatedAt: Date.now(),
        }
        if (input.id === undefined) ctx.db.insert(customSignals).values(values).run()
        else {
          const updated = ctx.db
            .update(customSignals)
            .set(values)
            .where(eq(customSignals.id, input.id))
            .run()
          if (updated.changes === 0) {
            throw new TRPCError({ code: "NOT_FOUND", message: "That signal no longer exists" })
          }
        }
        startDueSignals(ctx)
      }),

    /** Delete a global signal. */
    remove: publicProcedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(({ ctx, input }) => {
        const signal = ctx.db
          .select()
          .from(customSignals)
          .where(eq(customSignals.id, input.id))
          .get()
        if (!signal) return
        ctx.db.delete(customSignals).where(eq(customSignals.id, input.id)).run()
        ctx.db
          .delete(signalRuns)
          .where(and(eq(signalRuns.origin, "global"), eq(signalRuns.name, signal.name)))
          .run()
      }),

    /**
     * Approve a repo signal's command for one project. `command` is the text the
     * user saw; it must still be the repo's command, so a change made meanwhile
     * is not approved unseen.
     */
    approve: publicProcedure
      .input(
        z.object({
          projectId: z.string().min(1),
          name: z.string().min(1),
          command: z.string().min(1),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const project = ctx.db.select().from(projects).where(eq(projects.id, input.projectId)).get()
        if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" })
        const { signals } = await projectSignals(ctx.db, project, [])
        const signal = signals.find((s) => s.origin === "repo" && s.name === input.name)
        if (!signal || signal.command !== input.command) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "The signal's command changed in the repo; check it again before approving",
          })
        }
        ctx.db
          .insert(signalApprovals)
          .values({
            projectId: project.id,
            commandHash: commandHash(signal.command),
            approvedAt: Date.now(),
          })
          .onConflictDoNothing()
          .run()
        startDueSignals(ctx)
      }),
  }),
})
