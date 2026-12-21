import { attentionTriage, projects } from "@pi-lab/local-db"
import { eq, isNull } from "drizzle-orm"
import { z } from "zod"
import type { AttentionItem } from "../../../shared/attention"
import { publicProcedure, router } from "../trpc"
import { collectAttention } from "./collect"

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
      const items = await collectAttention(ctx.db, rows, ctx.agentCatalog, {
        experimentsRelPath: input.experimentsRelPath,
        now,
      })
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
})
